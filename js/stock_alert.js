// ============================================
// 股價監控引擎 (Stock Alert Module)
// 從 Yjs 記憶體偵測有 stockAlert 的卡片，
// 透過好物報報 API 代理查詢即時報價，達標時觸發通知。
// ============================================
PostIt.StockAlert = (function () {
    'use strict';

    // --- 設定 ---
    const API_BASE = 'https://smart.tdeals.cc';
    const quoteFramePage = 'stock-quote.html' + (document.currentScript?.src ? new URL(document.currentScript.src).search : '');
    const STORAGE_KEY_FREQ_MARKET = 'stockAlert_freq_market';   // 開盤輪詢頻率
    const STORAGE_KEY_FREQ_AFTER = 'stockAlert_freq_after';     // 盤後輪詢頻率
    const STORAGE_KEY_TOKEN = 'stockAlert_apiToken';            // API Token

    // 輪詢頻率選項（毫秒）
    const FREQ_OPTIONS = {
        'none': 0,
        '1min': 60 * 1000,
        '5min': 5 * 60 * 1000,
        '1hour': 60 * 60 * 1000
    };

    let pollTimer = null;
    let isRunning = false;
    let pollGeneration = 0;
    let rejectedToken = null;

    // A cached/shared price does not establish this browser's access to the feed.
    const availableQuotes = new Set();

    function syncQuoteView(front, ticker) {
        if (!front) return;
        const symbol = normalizeSymbol(ticker);
        const container = front.querySelector('.stock-public-quote');
        const trade = PostIt.StockTrades?.latest(symbol);
        front.classList.toggle('uses-trade-quote', Boolean(trade));
        if (trade) {
            front.querySelector('.stock-trade-price').textContent = '$' + trade.p.toLocaleString('en-US', {
                minimumFractionDigits: 2, maximumFractionDigits: 4
            });
            front.querySelector('.stock-trade-time').textContent =
                'Finnhub · 成交於 ' + new Date(trade.t).toLocaleTimeString('zh-TW', { hour12: false });
        }
        const showPublic = !trade && !availableQuotes.has(symbol);
        front.classList.toggle('uses-public-quote', showPublic);
        if (!showPublic) {
            if (container.firstChild) container.replaceChildren();
            return;
        }
        if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(symbol)) {
            container.textContent = '無效的股票代碼';
            return;
        }
        const existing = container.querySelector('iframe');
        if (existing?.dataset.symbol === symbol) return;
        const frame = document.createElement('iframe');
        frame.title = symbol + ' 美股行情';
        frame.setAttribute('sandbox', 'allow-scripts allow-popups allow-popups-to-escape-sandbox');
        frame.referrerPolicy = 'no-referrer';
        frame.dataset.symbol = symbol;
        frame.src = quoteFramePage + '#' + encodeURIComponent(symbol);
        container.replaceChildren(frame);
    }

    // --- 設定讀寫 ---
    function getMarketFreq() {
        return localStorage.getItem(STORAGE_KEY_FREQ_MARKET) || '1min';
    }
    function getAfterHoursFreq() {
        return localStorage.getItem(STORAGE_KEY_FREQ_AFTER) || '5min';
    }
    function getApiToken() {
        const token = localStorage.getItem(STORAGE_KEY_TOKEN);
        return token ? token.trim() : '';
    }
    function setMarketFreq(freq) {
        localStorage.setItem(STORAGE_KEY_FREQ_MARKET, freq);
        refreshFrequency();
    }
    function setAfterHoursFreq(freq) {
        localStorage.setItem(STORAGE_KEY_FREQ_AFTER, freq);
        refreshFrequency();
    }
    function clearNativeViews() {
        if (availableQuotes.size) {
            availableQuotes.clear();
            for (const front of document.querySelectorAll('.stock-card-front')) syncQuoteView(front, front.dataset.symbol);
        }
    }
    function refreshFrequency() {
        clearNativeViews();
        restartPolling();
    }
    function getAccessStatus(token = getApiToken()) {
        if (!token) return 'no_token';
        return token === rejectedToken ? 'auth' : null;
    }
    function setApiToken(token, verified = false) {
        const trimmed = (token || '').trim();
        if (trimmed === getApiToken() && !(verified && trimmed === rejectedToken)) return;
        rejectedToken = null;
        if (!trimmed) {
            localStorage.removeItem(STORAGE_KEY_TOKEN);
        } else {
            localStorage.setItem(STORAGE_KEY_TOKEN, trimmed);
        }
        cleanup();
        onBoardUpdate();
    }

    // --- 取得美東時間（自動處理 DST）---
    function getEasternTime() {
        const etStr = new Date().toLocaleString('en-US', { timeZone: 'America/New_York' });
        return new Date(etStr);
    }

    // --- 美股國定假日（NYSE 休市日）---
    // 包含 2025-2027 年，每年需更新
    const US_MARKET_HOLIDAYS = [
        // 2025
        '2025-01-01', '2025-01-20', '2025-02-17', '2025-04-18', '2025-05-26',
        '2025-06-19', '2025-07-04', '2025-09-01', '2025-11-27', '2025-12-25',
        // 2026
        '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25',
        '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
        // 2027
        '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31',
        '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24'
    ];

    function pad2(n) { return String(n).padStart(2, '0'); }

    // --- 市場階段判斷 ---
    // 回傳 'pre_market' | 'market' | 'after_hours' | 'closed'
    function getMarketPhase() {
        const etTime = getEasternTime();
        const hour = etTime.getHours();
        const minute = etTime.getMinutes();
        const day = etTime.getDay(); // 0=Sun, 6=Sat
        const dateStr = `${etTime.getFullYear()}-${pad2(etTime.getMonth() + 1)}-${pad2(etTime.getDate())}`;

        // 週末 / 假日 → closed
        if (day === 0 || day === 6 || US_MARKET_HOLIDAYS.includes(dateStr)) return 'closed';

        // 時段判斷（美東時間）
        const totalMin = hour * 60 + minute;
        if (totalMin < 240) return 'closed';          // 00:00-03:59 → closed
        if (totalMin < 570) return 'pre_market';      // 04:00-09:29 → 盤前
        if (totalMin < 960) return 'market';           // 09:30-15:59 → 開盤
        if (totalMin < 1200) return 'after_hours';     // 16:00-19:59 → 盤後
        return 'closed';                               // 20:00-23:59 → closed
    }

    // --- 美股開盤判斷（向後相容）---
    function isMarketOpen() {
        return getMarketPhase() === 'market';
    }

    // --- 取得當前應使用的輪詢間隔 ---
    function getCurrentInterval(phase) {
        if (phase === 'closed' && !localStorage.getItem(STORAGE_KEY_FREQ_AFTER)) return 0;
        const freq = phase === 'market' ? getMarketFreq() : getAfterHoursFreq();
        return FREQ_OPTIONS[freq] || 0;
    }

    // --- 收集需要監控的 stockAlert ---
    function normalizeSymbol(value) {
        return String(value || '').trim().replace(/^\$/, '').toUpperCase();
    }

    function cardSymbol(note) {
        return note?.type === 'stock_card' ? normalizeSymbol(note.content || note.stockCardData?.symbol) : '';
    }

    function getActiveAlerts() {
        const alerts = [];
        for (const [id, note] of Object.entries(PostIt.Note?.getCache() || {})) {
            const symbol = cardSymbol(note);
            if (symbol) alerts.push({ noteId: id, symbol, alertId: 'quote_only' });
            for (const alert of PostIt.Note.stockAlertsFor(note)) {
                if (alert.status === 'watching' && alert.symbol) {
                    alerts.push({ ...alert, noteId: id, alertId: alert.id || 'legacy', symbol: normalizeSymbol(alert.symbol) });
                }
            }
        }
        return alerts;
    }

    // --- 批次查詢報價 ---
    let _lastErrorToast = 0; // 防止每分鐘重複彈錯誤 Toast
    const ERROR_TOAST_COOLDOWN = 300000; // 5 分鐘只彈一次

    function showErrorOnce(msg) {
        const now = Date.now();
        if (now - _lastErrorToast > ERROR_TOAST_COOLDOWN) {
            _lastErrorToast = now;
            if (typeof PostIt.Board !== 'undefined') {
                PostIt.Board.showToast(msg, 'error', null, 8000);
            }
        }
    }

    const quoteErrors = {
        no_token: '請在白板帳號設定填入好物報報 API Token。',
        auth: '到價警報服務未接受這組好物報報 Token。請從好物報報「我的帳號 → 我的 Token」複製目前的 Key，再回白板驗證。',
        rate_limit: '報價服務已達查詢上限，請稍後再試。',
        server: '報價服務暫時無法供應行情，請稍後再試。',
        http_error: '報價服務回應異常，請稍後再試。',
        no_quote: '報價服務目前沒有傳回可用價格，請稍後再試。',
        network: '暫時連不上報價服務，請稍後再試。'
    };

    function stockRequest(endpoint, params, token, timeout) {
        // Older deployments require the query field. Keep the integration's credential header too.
        const query = new URLSearchParams({ ...params, token });
        return fetch(API_BASE + '/api/stock/' + endpoint + '?' + query, {
            headers: { 'X-API-Token': token }, cache: 'no-store', signal: AbortSignal.timeout(timeout)
        });
    }

    async function fetchQuotes(symbols, token) {
        if (!token) return { data: {}, error: 'no_token' };
        try {
            const response = await stockRequest('batch', { symbols: symbols.join(',') }, token, 30000);
            if (!response.ok) {
                const errors = { 401: 'auth', 429: 'rate_limit', 503: 'server' };
                return { data: {}, error: errors[response.status] || 'http_error' };
            }
            const body = await response.json();
            return { data: body.quotes || {}, error: body.quotes ? null : 'no_quote' };
        } catch {
            return { data: {}, error: 'network' };
        }
    }

    function showAuthError() {
        PostIt.Board?.showToast(quoteErrors.auth, 'error', {
            label: '設定警報授權',
            onClick() {
                if (!document.getElementById('account-modal')?.classList.contains('visible')) {
                    document.getElementById('btn-account-settings')?.click();
                }
                document.getElementById('account-external-api-token')?.focus();
            }
        }, 12000);
    }

    // Slow or unavailable charts must never hold up a valid price.
    const detailRequests = new Map();
    let detailQueue = Promise.resolve();
    let seenCards = new Map();

    async function fetchDetails(kind, symbol, token) {
        try {
            const response = await stockRequest(kind, { symbol }, token, 20000);
            const data = response.ok && await response.json();
            return data?.success ? data : null;
        } catch {
            return null;
        }
    }

    async function loadCardDetails(noteId, symbol, force = false) {
        const board = PostIt.YjsSync.getNotesMap();
        const token = getApiToken();
        if (getAccessStatus(token) || !board) return;
        let request = detailRequests.get(symbol);
        if (force || !request || request.expires <= Date.now()) {
            const data = detailQueue.then(() => {
                if (token !== getApiToken() || getAccessStatus(token) || detailRequests.get(symbol) !== request) return [];
                return Promise.all([fetchDetails('profile', symbol, token), fetchDetails('chart', symbol, token)]);
            });
            detailQueue = data.catch(() => {});
            request = { data, expires: Date.now() + 3600000 };
            detailRequests.set(symbol, request);
        }
        const [profile, chart] = await request.data;
        const note = board.get(noteId)?.toJSON();
        if (board !== PostIt.YjsSync.getNotesMap() || token !== getApiToken() || cardSymbol(note) !== symbol) return;
        if (!profile && !chart) {
            request.expires = 0;
            return;
        }
        const details = { ...note.stockCardData, symbol, detailsUpdatedAt: Date.now() };
        if (profile) {
            for (const key of ['name', 'logo', 'marketCap', 'peRatio', 'high52', 'low52', 'recommendation']) {
                if (profile[key] != null) details[key] = profile[key];
            }
        }
        if (Array.isArray(chart?.prices) && chart.prices.length) details.prices = chart.prices;
        PostIt.Note.updateNote(noteId, { stockCardData: details });
    }

    function fetchCardData(noteId, symbol, forceFullRefresh = false) {
        symbol = normalizeSymbol(symbol);
        if (!symbol) return Promise.resolve(false);
        void loadCardDetails(noteId, symbol, forceFullRefresh);
        return poll([{ noteId, symbol, alertId: 'quote_only' }]);
    }

    async function manualRefresh(noteId, symbol, iconEl) {
        const board = PostIt.YjsSync.getNotesMap();
        iconEl?.classList.add('refreshing');
        if (iconEl) iconEl.style.pointerEvents = 'none';
        try {
            updateStockCardDOM(noteId, null, undefined, undefined, undefined, 'fetching');
            const updated = await fetchCardData(noteId, symbol);
            if (board !== PostIt.YjsSync.getNotesMap()) return;
            if (!updated && getAccessStatus() === 'auth') { showAuthError(); return; }
            const reason = getApiToken() ? '未取得新報價' : quoteErrors.no_token;
            PostIt.Board.showToast(updated ? symbol + ' 報價已更新' : reason, updated ? 'success' : 'error');
        } finally {
            iconEl?.classList.remove('refreshing');
            if (iconEl) iconEl.style.pointerEvents = '';
        }
    }

    // --- 條件檢查 ---
    function checkCondition(alert, currentPrice) {
        switch (alert.condition) {
            case '>=': return currentPrice >= alert.targetPrice;
            case '<=': return currentPrice <= alert.targetPrice;
            default: return false;
        }
    }

    // --- 觸發通知 ---
    const _triggeredCooldown = new Set(); // 觸發冷卻期，防止 Yjs 非同步延遲導致重複觸發

    function triggerStockNotification(noteId, alert, currentPrice) {
        if (!alert || alert.alertId === 'quote_only') return;

        // 冷卻期檢查：60 秒內同一條警報不重複觸發
        const cooldownKey = `${noteId}:${alert.alertId}`;
        if (_triggeredCooldown.has(cooldownKey)) return;
        _triggeredCooldown.add(cooldownKey);
        setTimeout(() => _triggeredCooldown.delete(cooldownKey), 60000);

        const direction = alert.condition === '>=' ? '漲到' : '跌到';
        const msg = `📈 ${alert.symbol} 已${direction} $${currentPrice.toFixed(2)}！（目標: $${alert.targetPrice}）`;

        // 更新狀態為 triggered
        if (PostIt.Note && PostIt.Note.updateStockAlertStatus) {
            PostIt.Note.updateStockAlertStatus(noteId, alert.alertId, 'triggered', {
                triggeredAt: new Date().toISOString(),
                lastPrice: currentPrice
            });
        }

        // 視覺提示：Toast
        if (typeof PostIt.Board !== 'undefined' && alert.options?.toast !== false) {
            PostIt.Board.showToast(msg, 'info', null, 0); // 常駐
        }

        // 聲音提示：整合進真正的 Alarm 系統
        if ((alert.options?.sound !== false) && typeof PostIt.Alarm !== 'undefined' && PostIt.Alarm.triggerAlarm) {
            const sourceBoard = PostIt.YjsSync.getNotesMap();
            PostIt.Alarm.triggerAlarm(noteId);
            
            // 5 分鐘 (300,000 ms) 後自動解除，避免永無止境響
            setTimeout(() => {
                if (sourceBoard === PostIt.YjsSync.getNotesMap()) {
                    PostIt.Alarm.dismissAlarm(noteId);
                }
            }, 300000);
        }

        // TTS 語音播報
        if (alert.options?.tts !== false) {
            try {
                const utterance = new SpeechSynthesisUtterance(`注意！${alert.symbol} 已達到目標價格 ${currentPrice.toFixed(0)} 美元！`);
                utterance.lang = 'zh-TW';
                utterance.rate = 1.1;
                speechSynthesis.speak(utterance);
            } catch (e) { /* 無語音合成也不影響 */ }
        }

        console.log(`[StockAlert] 🎯 觸發: ${msg}`);
    }

    // --- 主輪詢邏輯 ---
    async function poll(alerts = getActiveAlerts()) {
        const generation = pollGeneration;
        const hasAlerts = alerts.some(a => a.alertId !== 'quote_only');
        const board = PostIt.YjsSync.getNotesMap();
        const token = getApiToken();
        const symbols = [...new Set(alerts.map(a => a.symbol))];
        let updated = false;
        for (let i = 0; i < symbols.length; i += 10) {
            // The provider accepts at most ten distinct symbols in one request.
            const batch = symbols.slice(i, i + 10);
            const access = getAccessStatus(token);
            const result = access ? { data: {}, error: access } : await fetchQuotes(batch, token);
            if (generation !== pollGeneration || token !== getApiToken() || board !== PostIt.YjsSync.getNotesMap()) return false;
            if (result.error === 'auth' && rejectedToken !== token) {
                rejectedToken = token;
                if (hasAlerts) showAuthError();
            } else if (hasAlerts && result.error && result.error !== 'auth' && result.error !== 'no_token') {
                showErrorOnce(quoteErrors[result.error]);
            }
            for (const alert of alerts) {
                if (!batch.includes(alert.symbol)) continue;
                const note = board?.get(alert.noteId)?.toJSON();
                if (!note) continue;
                const quote = result.data[alert.symbol];
                const price = Number(quote?.price);
                if (alert.alertId === 'quote_only') {
                    if (cardSymbol(note) !== alert.symbol) continue;
                    if (!Number.isFinite(price) || price <= 0) {
                        availableQuotes.delete(alert.symbol);
                        const status = getAccessStatus(token) || (result.error === 'rate_limit' ? 'rate_limit' : 'error');
                        updateStockCardDOM(alert.noteId, null, undefined, undefined, undefined, status);
                        continue;
                    }
                    const existing = note.stockCardData || {};
                    const quoteTime = Number(quote.timestamp) * 1000 || 0;
                    if (quoteTime && quoteTime < (existing.quoteTime || 0)) {
                        availableQuotes.delete(alert.symbol);
                        updateStockCardDOM(alert.noteId, null, undefined, undefined, undefined, 'stale');
                        continue;
                    }
                    const phase = getMarketPhase();
                    const age = Date.now() - quoteTime;
                    const fresh = quoteTime > 0 && age >= -60000 && age <= 300000;
                    if (fresh && getCurrentInterval(phase) === 60000) availableQuotes.add(alert.symbol);
                    else availableQuotes.delete(alert.symbol);
                    const status = phase === 'market' ? (fresh ? 'live' : 'stale') : phase;
                    const now = Date.now();
                    updateStockCardDOM(alert.noteId, price, quote.change, quote.changePercent, now, status, quoteTime);
                    if (price !== existing.currentPrice || quote.change !== existing.priceChange ||
                        quote.changePercent !== existing.priceChangePercent || status !== existing.marketStatus ||
                        now - (existing.lastUpdated || 0) >= 300000) {
                        PostIt.Note.updateNote(alert.noteId, { stockCardData: {
                            ...existing, symbol: alert.symbol, currentPrice: price, priceChange: quote.change,
                            priceChangePercent: quote.changePercent, quoteTime, lastUpdated: now, marketStatus: status
                        } });
                    }
                    updated = true;
                } else if (Number.isFinite(price) && price > 0) {
                    const active = PostIt.Note.stockAlertsFor(note).find(a => (a.id || 'legacy') === alert.alertId);
                    if (active?.status !== 'watching' || normalizeSymbol(active.symbol) !== alert.symbol) continue;
                    if (note.type !== 'stock_card') updatePriceBadge(alert.noteId, active, price);
                    const age = Date.now() - Number(quote.timestamp) * 1000;
                    if (age >= -60000 && age <= 300000 && checkCondition(active, price)) triggerStockNotification(alert.noteId, { ...active, alertId: alert.alertId }, price);
                }
            }
        }
        return updated;
    }

    const statusLabels = {
        'live': '連線中 (盤中)',
        'pre_market': '連線中 (盤前)',
        'after_hours': '連線中 (盤後)',
        'closed': '休市中',
        'fetching': '抓取資料中...',
        'rate_limit': 'API 請求頻繁被限制',
        'error': '連線錯誤',
        'stale': '報價尚未更新',
        'paused': '暫停監控',
        'no_token': '請在設定填入好物報報 API Token',
        'auth': '報價授權失敗，請在帳號設定驗證 Token',
        'invalid': '無效的股票代碼'
    };
    function statusLabel(status) { return statusLabels[status] || '未知狀態'; }

    function quoteTimes(quoteTime, checked) {
        const format = t => new Date(t).toLocaleString('zh-TW', { hour12: false });
        return '行情時間：' + (quoteTime ? format(quoteTime) : '來源未提供') +
            '　查詢時間：' + (checked ? format(checked) : '尚未查詢');
    }

    // --- 股票卡片純 DOM 即時報價更新 (不經過 Yjs 同步) ---
    function updateStockCardDOM(noteId, currentPrice, priceChange, priceChangePercent, lastUpdated, marketStatus, quoteTime) {
        const noteEl = document.querySelector(`.sticky-note[data-note-id="${noteId}"]`);
        if (!noteEl) return;
        const front = noteEl.querySelector('.stock-card-front');
        if (front) syncQuoteView(front, front.dataset.symbol);

        const priceTextEl = noteEl.querySelector('.stock-card-current-price .price-text');
        if (priceTextEl && currentPrice != null) {
            priceTextEl.textContent = `$${currentPrice.toFixed(2)}`;
        } else if (!priceTextEl) {
            // Fallback for older DOM structure without .price-text
            const priceEl = noteEl.querySelector('.stock-card-current-price');
            if (priceEl && currentPrice != null) {
                // Safely update just the first child text node to avoid destroying inner icons if they somehow exist
                if (priceEl.firstChild && priceEl.firstChild.nodeType === Node.TEXT_NODE) {
                    priceEl.firstChild.textContent = `$${currentPrice.toFixed(2)}`;
                } else {
                    priceEl.textContent = `$${currentPrice.toFixed(2)}`;
                }
            }
        }

        const changeEl = noteEl.querySelector('.stock-card-price-change');
        if (changeEl && Number.isFinite(priceChange) && Number.isFinite(priceChangePercent)) {
            changeEl.hidden = false;
            const isUp = priceChange >= 0;
            const sign = priceChange > 0 ? '+' : '';
            changeEl.className = `stock-card-price-change ${isUp ? 'up' : 'down'}`;
            changeEl.innerHTML = `<i class="fa-solid fa-arrow-trend-${isUp ? 'up' : 'down'}"></i> ${sign}$${priceChange.toFixed(2)} (${sign}${priceChangePercent.toFixed(2)}%)`;
        }

        if (marketStatus !== undefined) {
            const indicatorEl = noteEl.querySelector('.market-status-indicator');
            if (indicatorEl) {
                indicatorEl.className = `market-status-indicator ${marketStatus}`;
            }
            
            const tooltipEl = noteEl.querySelector('.market-status-tooltip');
            if (tooltipEl) {
                tooltipEl.textContent = statusLabel(marketStatus);
            }
        }
        
        if (lastUpdated !== undefined) {
            const tsTooltipEl = noteEl.querySelector('.stock-card-timestamp-tooltip');
            if (tsTooltipEl) {
                tsTooltipEl.textContent = quoteTimes(quoteTime, lastUpdated);
            }
        }
    }

    // --- 卡片報價 badge ---
    function updatePriceBadge(noteId, alert, currentPrice) {
        const noteEl = document.querySelector(`.sticky-note[data-note-id="${noteId}"]`);
        if (!noteEl) return;

        let badge = noteEl.querySelector('.stock-price-badge');
        if (!badge) {
            badge = document.createElement('div');
            badge.className = 'stock-price-badge';
            noteEl.appendChild(badge);
        }

        const diff = currentPrice - (alert.targetPrice || 0);
        const isUp = diff >= 0;
        const arrow = isUp ? '▲' : '▼';
        const colorClass = isUp ? 'stock-up' : 'stock-down';

        badge.className = `stock-price-badge ${colorClass}`;
        badge.innerHTML = `<span class="stock-symbol">${escapeHtml(alert.symbol)}</span> <span class="stock-price">$${currentPrice.toFixed(2)}</span> <span class="stock-arrow">${arrow}</span>`;
        badge.title = `目標: $${alert.targetPrice} | 條件: ${alert.condition}`;
    }

    // --- 啟動/停止 ---
    let targetsKey = '';
    let lastAttempt = 0;
    let polling = false;

    function startPolling() {
        if (isRunning || getAccessStatus() || !getActiveAlerts().length) return;
        isRunning = true;
        const generation = pollGeneration;
        let lastPhase;
        let due = 0;
        async function tick() {
            if (generation !== pollGeneration) return;
            const phase = getMarketPhase();
            const interval = getCurrentInterval(phase);
            const phaseChanged = phase !== lastPhase;
            lastPhase = phase;
            if (phaseChanged && interval !== 60000) clearNativeViews();
            try {
                const readClose = phase === 'closed' && phaseChanged && getAfterHoursFreq() !== 'none';
                if ((interval && (phaseChanged || Date.now() >= due)) || readClose) {
                    lastAttempt = Date.now();
                    polling = true;
                    const targets = getActiveAlerts();
                    await poll(interval ? targets : targets.filter(a => a.alertId === 'quote_only'));
                    due = Date.now() + interval;
                }
            } catch (error) {
                console.warn('[StockAlert] 報價更新失敗，將自動重試', error);
                due = Date.now() + (interval || 60000);
            } finally {
                if (generation === pollGeneration) {
                    polling = false;
                    // Check for a session change even when recurring quotes are paused.
                    const delay = interval ? Math.min(60000, Math.max(1, due - Date.now())) : 60000;
                    pollTimer = setTimeout(tick, delay);
                }
            }
        }
        pollTimer = setTimeout(tick, 0);
    }

    function stopPolling() {
        pollGeneration++;
        clearTimeout(pollTimer);
        pollTimer = null;
        isRunning = false;
        polling = false;
    }

    function restartPolling() {
        stopPolling();
        startPolling();
    }

    function onBoardUpdate() {
        const targets = getActiveAlerts();
        const key = JSON.stringify(targets.map(a => [a.noteId, a.symbol, a.alertId]));
        if (key === targetsKey) return;
        targetsKey = key;
        PostIt.StockTrades?.setSymbols(targets.filter(t => t.alertId === 'quote_only').map(t => t.symbol));
        const cards = new Map();
        for (const target of targets) {
            if (target.alertId !== 'quote_only') continue;
            cards.set(target.noteId, target.symbol);
            const element = document.querySelector('.sticky-note[data-note-id="' + target.noteId + '"]');
            syncQuoteView(element?.querySelector('.stock-card-front'), target.symbol);
            if (seenCards.get(target.noteId) === target.symbol) continue;
            const data = PostIt.Note.getNote(target.noteId)?.stockCardData;
            if (!data?.name || !data.prices?.length) void loadCardDetails(target.noteId, target.symbol);
        }
        seenCards = cards;
        restartPolling();
    }

    function init() {
        window.addEventListener('message', event => {
            if (event.origin !== 'null' || event.data?.type !== 'stock-quote-height') return;
            const height = event.data.height;
            if (!Number.isInteger(height) || height <= 0) return;
            for (const frame of document.querySelectorAll('.stock-public-quote iframe')) {
                if (frame.contentWindow !== event.source) continue;
                frame.style.height = Math.min(340, Math.max(90, height)) + 'px';
                break;
            }
        });
        function resume() {
            if (isRunning && !polling && Date.now() - lastAttempt >= 60000) restartPolling();
        }
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') resume();
        });
        window.addEventListener('online', resume);
    }

    // --- 除錯 ---
    function debug() {
        const alerts = getActiveAlerts();
        console.log(`[StockAlert] 監控中: ${alerts.length} 支股票`);
        if (alerts.length > 0) {
            console.table(alerts.map(a => ({
                '卡片ID': a.noteId.substring(0, 8) + '...',
                '代碼': a.symbol,
                '目標': `${a.condition} $${a.targetPrice}`,
                '最新報價': a.lastPrice ? `$${a.lastPrice}` : '未查詢',
                '上次查詢': a.lastChecked || '未查詢'
            })));
        }
        console.log(`[StockAlert] 輪詢狀態: ${isRunning ? '運行中' : '停止'}`);
        console.log(`[StockAlert] 開盤頻率: ${getMarketFreq()}, 盤後頻率: ${getAfterHoursFreq()}`);
        console.log(`[StockAlert] 當前市場: ${isMarketOpen() ? '開盤中' : '已收盤'}`);
        return { alerts, isRunning, marketOpen: isMarketOpen() };
    }

    function cleanup() {
        targetsKey = '';
        PostIt.StockTrades?.setSymbols([]);
        availableQuotes.clear();
        seenCards.clear();
        detailRequests.clear();
        detailQueue = Promise.resolve();
        stopPolling();
    }

    // --- 監控面板 (Dashboard) UI 邏輯 ---
    let dashboardEl = null;

    function initDashboardEvents() {
        dashboardEl = document.getElementById('stock-alert-dashboard');
        const btnClose = document.getElementById('btn-close-dashboard');
        const overlay = document.getElementById('settings-overlay');

        if (btnClose) {
            btnClose.addEventListener('click', hideDashboard);
        }
        if (overlay) {
            // 注意：設定面板也用這個 overlay，我們只在點擊 overlay 時嘗試關閉本 dashboard
            overlay.addEventListener('click', () => {
                if (dashboardEl && !dashboardEl.classList.contains('hidden')) {
                    hideDashboard();
                }
            });
        }
    }

    function showDashboard() {
        if (!dashboardEl) initDashboardEvents();
        if (!dashboardEl) return;
        
        renderAlertDashboard();
        dashboardEl.classList.remove('hidden');
        
        const overlay = document.getElementById('settings-overlay');
        if (overlay) overlay.classList.remove('hidden');
    }

    function hideDashboard() {
        if (!dashboardEl) return;
        dashboardEl.classList.add('hidden');
        
        const overlay = document.getElementById('settings-overlay');
        if (overlay) overlay.classList.add('hidden');
    }

    function escapeHtml(value) {
        return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function renderAlertDashboard() {
        if (!dashboardEl) return;
        
        const listEl = document.getElementById('alert-dashboard-list');
        const countEl = document.getElementById('alert-dashboard-count');
        if (!listEl || !countEl) return;

        // 取得所有帶有警報的股票
        const allNotes = typeof PostIt.Note !== 'undefined' ? PostIt.Note.getCache() : {};
        const activeAlerts = [];
        
        for (const [id, note] of Object.entries(allNotes)) {
            // 兼容舊格式與新格式
            const noteAlerts = PostIt.Note.stockAlertsFor(note);
            
            noteAlerts.forEach(a => {
                if (a.status === 'watching' && a.symbol) {
                    activeAlerts.push({
                        noteId: id,
                        alertId: a.id || 'legacy',
                        symbol: a.symbol,
                        targetPrice: a.targetPrice,
                        condition: a.condition,
                        options: a.options || { toast: true, sound: true, tts: true }
                    });
                }
            });
        }

        countEl.textContent = activeAlerts.length;

        if (activeAlerts.length === 0) {
            listEl.innerHTML = '<div style="text-align:center; padding: 20px; color: #9ca3af;">目前沒有設定任何監控喔！<br><span style="font-size:12px;opacity:0.7;">點擊白板右下角「＋」新增股票卡片來設定。</span></div>';
            return;
        }

        let html = '';
        activeAlerts.forEach(alert => {
            const upClass = alert.condition === '>=' ? 'up' : 'down';
            const condStr = alert.condition === '>=' ? '📈 漲破' : '📉 跌破';
            
            const optToast = alert.options.toast !== false ? '<i class="fa-solid fa-message active" title="啟用彈出通知"></i>' : '<i class="fa-solid fa-message" title="停用彈出通知"></i>';
            const optSound = alert.options.sound !== false ? '<i class="fa-solid fa-volume-high active" title="啟用鈴聲"></i>' : '<i class="fa-solid fa-volume-xmark" title="停用鈴聲"></i>';
            const optTts = alert.options.tts !== false ? '<i class="fa-solid fa-microphone active" title="啟用語音"></i>' : '<i class="fa-solid fa-microphone-slash" title="停用語音"></i>';

            html += `
                <div class="alert-item">
                    <div class="alert-item-header">
                        <span class="alert-item-symbol">${escapeHtml(alert.symbol)}</span>
                        <span class="alert-item-target ${upClass}">${condStr} $${escapeHtml(alert.targetPrice)}</span>
                    </div>
                    <div style="display:flex; justify-content: space-between; align-items: center;">
                        <div class="alert-item-options">
                            ${optToast}
                            ${optSound}
                            ${optTts}
                        </div>
                        <div class="alert-item-actions">
                            <button class="btn-alert-locate" data-note="${escapeHtml(alert.noteId)}" onclick="PostIt.StockAlert.locateAlert(this.dataset.note)"><i class="fa-solid fa-location-crosshairs"></i> 定位</button>
                            <button class="btn-alert-remove" data-note="${escapeHtml(alert.noteId)}" data-alert="${escapeHtml(alert.alertId)}" onclick="PostIt.StockAlert.removeAlertFromDashboard(this.dataset.note, this.dataset.alert)"><i class="fa-solid fa-trash"></i> 移除</button>
                        </div>
                    </div>
                </div>
            `;
        });

        listEl.innerHTML = html;
    }

    function locateAlert(noteId) {
        hideDashboard();
        
        // 取得貼紙元素
        const noteEl = document.querySelector(`.sticky-note[data-note-id="${noteId}"]`);
        if (noteEl) {
            // 原先的 scrollIntoView 在無捲軸的 fixed 畫布中無效，改為純視覺特效與層級提升

            // 加上 Highlight 特效
            noteEl.classList.add('highlight-glow');
            setTimeout(() => {
                noteEl.classList.remove('highlight-glow');
            }, 3000);
            
            // 將它推到最上層
            if (window.PostIt && PostIt.Drag && typeof PostIt.Drag.getMaxZIndex === 'function') {
                const maxZ = PostIt.Drag.getMaxZIndex() + 1;
                noteEl.style.zIndex = maxZ;
                PostIt.Drag.setMaxZIndex(maxZ);
                
                // 同步至資料庫，確保其他使用者也能看到層級變更
                if (PostIt.Note && typeof PostIt.Note.updatePosition === 'function') {
                    const boardEl = document.getElementById('whiteboard');
                    if (boardEl) {
                        const boardRect = boardEl.getBoundingClientRect();
                        const x = parseFloat(noteEl.style.left);
                        const y = parseFloat(noteEl.style.top);
                        if (!isNaN(x) && !isNaN(y) && boardRect.width > 0 && boardRect.height > 0) {
                            const xPercent = (x / boardRect.width) * 100;
                            const yPercent = (y / boardRect.height) * 100;
                            PostIt.Note.updatePosition(noteId, xPercent, yPercent, maxZ);
                        }
                    }
                }
            }
        }
    }

    function removeAlertFromDashboard(noteId, alertId) {
        if (!window.PostIt || !window.PostIt.Note) return;
        
        // 呼叫更新將特定警報移除
        PostIt.Note.removeStockAlert(noteId, alertId);

        if (window.PostIt.Board) {
            PostIt.Board.showToast('🗑️ 警報已移除', 'info');
        }
        
        requestAnimationFrame(renderAlertDashboard);
    }

    async function testApiToken(token) {
        const candidate = (token || '').trim();
        const result = await fetchQuotes(['AAPL'], candidate);
        const price = result.data.AAPL?.price;
        if (!result.error && Number.isFinite(price) && price > 0) {
            return { success: true, msg: '已通過股票報價驗證。' };
        }
        const error = result.error || 'no_quote';
        return { success: false, error, msg: quoteErrors[error] };
    }

    return {
        init, cleanup, onBoardUpdate, debug, poll, syncQuoteView, quoteTimes,
        startPolling, stopPolling,
        setMarketFreq, setAfterHoursFreq, setApiToken,
        getMarketFreq, getAfterHoursFreq, getApiToken, getAccessStatus,
        getActiveAlerts, isMarketOpen, getMarketPhase, fetchCardData, statusLabel,
        showDashboard, locateAlert, removeAlertFromDashboard,
        FREQ_OPTIONS, manualRefresh, testApiToken
    };
})();
