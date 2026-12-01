// ============================================
// 股價監控引擎 (Stock Alert Module)
// 從 Yjs 記憶體偵測有 stockAlert 的卡片，
// 透過好物報報 API 代理查詢即時報價，達標時觸發通知。
// ============================================
PostIt.StockAlert = (function () {
    'use strict';

    // --- 設定 ---
    const API_BASE = 'https://smart.tdeals.cc';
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

    // --- 設定讀寫 ---
    function getMarketFreq() {
        return localStorage.getItem(STORAGE_KEY_FREQ_MARKET) || '1min';
    }
    function getAfterHoursFreq() {
        return localStorage.getItem(STORAGE_KEY_FREQ_AFTER) || 'none';
    }
    function getApiToken() {
        const token = localStorage.getItem(STORAGE_KEY_TOKEN);
        return token ? token.trim() : '';
    }
    function setMarketFreq(freq) {
        localStorage.setItem(STORAGE_KEY_FREQ_MARKET, freq);
        restartPolling();
    }
    function setAfterHoursFreq(freq) {
        localStorage.setItem(STORAGE_KEY_FREQ_AFTER, freq);
        restartPolling();
    }
    function setApiToken(token) {
        const trimmed = (token || '').trim();
        if (!trimmed) {
            localStorage.removeItem(STORAGE_KEY_TOKEN);
        } else {
            localStorage.setItem(STORAGE_KEY_TOKEN, trimmed);
        }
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
    function getCurrentInterval() {
        const freq = isMarketOpen() ? getMarketFreq() : getAfterHoursFreq();
        return FREQ_OPTIONS[freq] || 0;
    }

    // --- 收集需要監控的 stockAlert ---
    function getActiveAlerts() {
        if (!PostIt.Note || typeof PostIt.Note.getCache !== 'function') return [];
        const cache = PostIt.Note.getCache();
        const alerts = [];
        for (const [id, note] of Object.entries(cache)) {
            const noteAlerts = PostIt.Note.stockAlertsFor(note);
            
            let hasAnyRealAlert = false;
            noteAlerts.forEach(a => {
                if (a.status === 'watching' && a.symbol) {
                    alerts.push({
                        noteId: id,
                        alertId: a.id || 'legacy',
                        ...a
                    });
                    hasAnyRealAlert = true;
                }
            });

            // 讓沒有設定警報的純股票卡牌也能持續更新報價
            const pureSymbol = (note.stockCardData && note.stockCardData.symbol) || (note.type === 'stock_card' ? String(note.content).trim().toUpperCase() : null);
            if (!hasAnyRealAlert && note.type === 'stock_card' && pureSymbol) {
                alerts.push({ 
                    noteId: id, 
                    alertId: 'quote_only',
                    symbol: pureSymbol
                    // 無 condition，所以純粹抓報價
                });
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

    async function fetchQuotes(symbols) {
        const token = getApiToken();
        if (!token) {
            console.warn('[StockAlert] 未設定 API Token，無法查詢報價');
            showErrorOnce('📈 股價監控失敗：未設定 API Token。請到設定頁面填入好物報報 API Token。');
            return { success: false, data: {}, error: 'no_token' };
        }

        try {
            const url = `${API_BASE}/api/stock/batch?symbols=${symbols.join(',')}&token=${encodeURIComponent(token)}`;
            const resp = await fetch(url, {
                headers: { 'X-API-Token': token }
            });
            if (!resp.ok) {
                console.error('[StockAlert] API 回應錯誤:', resp.status);
                if (resp.status === 429) {
                    showErrorOnce('📈 股價監控：API 請求次數已達上限，請稍後再試。');
                    return { success: false, data: {}, error: 'rate_limit' };
                } else if (resp.status === 401) {
                    showErrorOnce('📈 股價監控失敗：API Token 無效，請確認 Token 是否正確。');
                    return { success: false, data: {}, error: 'auth' };
                } else if (resp.status === 503) {
                    showErrorOnce('📈 股價監控失敗：伺服器尚未設定 Finnhub API Key。');
                    return { success: false, data: {}, error: 'server' };
                } else {
                    showErrorOnce(`📈 股價監控暫時無法使用（HTTP ${resp.status}），將自動重試。`);
                    return { success: false, data: {}, error: 'http_error' };
                }
            }
            const data = await resp.json();
            return { success: true, data: data.quotes || {}, error: null };
        } catch (e) {
            console.error('[StockAlert] 查詢報價失敗:', e);
            showErrorOnce('📈 股價監控：無法連線到報價伺服器，請確認網路連線。');
            return { success: false, data: {}, error: 'network' };
        }
    }

    // --- 卡片完整資料快取時間戳 ---
    const _profileChartCache = {}; // { symbol: lastFetchTime } 避免頻繁拉 profile/chart
    const PROFILE_CHART_CACHE_TTL = 3600000; // profile/chart 快取 1 小時

    async function fetchCardData(noteId, symbol, forceFullRefresh = false) {
        const token = getApiToken();
        if (!token) {
            if (typeof PostIt.Note !== 'undefined') {
                const existingData = PostIt.Note.getNote(noteId)?.stockCardData || {};
                PostIt.Note.updateNote(noteId, { stockCardData: { ...existingData, marketStatus: 'paused', lastUpdated: Date.now() } });
            }
            return;
        }

        // 根據市場階段設定狀態（pre_market / market=live / after_hours / closed）
        const phase = getMarketPhase();
        let marketStatus = phase === 'market' ? 'live' : phase; // market 對應 live，其餘直接用 phase
        const cacheKey = symbol.toUpperCase();
        const lastFullFetch = _profileChartCache[cacheKey] || 0;
        const board = PostIt.YjsSync.getNotesMap();
        const needFullRefresh = forceFullRefresh || !PostIt.Note.getNote(noteId)?.stockCardData?.prices?.length || (Date.now() - lastFullFetch > PROFILE_CHART_CACHE_TTL);

        try {
            let profile = null;
            let chart = null;
            const quotesResult = await fetchQuotes([symbol]);
            if (board !== PostIt.YjsSync.getNotesMap()) return;

            if (!quotesResult.success) {
                marketStatus = quotesResult.error === 'rate_limit' ? 'rate_limit' : 'error';
                if (typeof PostIt.Note !== 'undefined') {
                    const existingData = PostIt.Note.getNote(noteId)?.stockCardData || {};
                    PostIt.Note.updateNote(noteId, { stockCardData: { ...existingData, marketStatus, lastUpdated: Date.now() } });
                }
                return;
            }

            // 只有需要完整刷新時才拉 profile 和 chart（減少 API 用量）
            if (needFullRefresh) {
                const [profileResp, chartResp] = await Promise.all([
                    fetch(`${API_BASE}/api/stock/profile?symbol=${symbol}&token=${encodeURIComponent(token)}`, { headers: { 'X-API-Token': token } }),
                    fetch(`${API_BASE}/api/stock/chart?symbol=${symbol}&token=${encodeURIComponent(token)}`, { headers: { 'X-API-Token': token } })
                ]);

                if (board !== PostIt.YjsSync.getNotesMap()) return;
                if (profileResp.status === 429 || chartResp.status === 429) {
                    marketStatus = 'rate_limit';
                    if (typeof PostIt.Note !== 'undefined') {
                        const existingData = PostIt.Note.getNote(noteId)?.stockCardData || {};
                        PostIt.Note.updateNote(noteId, { stockCardData: { ...existingData, marketStatus, lastUpdated: Date.now() } });
                    }
                    return;
                }

                if (profileResp.ok) {
                    profile = await profileResp.json();
                    if (!profile.success) {
                        if (typeof PostIt.Note !== 'undefined') {
                            const existingData = PostIt.Note.getNote(noteId)?.stockCardData || {};
                            PostIt.Note.updateNote(noteId, { stockCardData: { ...existingData, marketStatus: 'invalid', lastUpdated: Date.now() } });
                        }
                        return;
                    }
                }

                chart = chartResp.ok ? await chartResp.json() : null;
                _profileChartCache[cacheKey] = Date.now();
            }

            if (board !== PostIt.YjsSync.getNotesMap()) return;
            const quote = quotesResult.data[symbol.toUpperCase()] || null;
            const existingData = PostIt.Note?.getNote(noteId)?.stockCardData || {};

            const cardData = {
                // profile 資料：有新的就用新的，沒有就沿用舊的
                symbol: profile?.symbol || existingData.symbol || symbol,
                name: profile?.name || existingData.name || 'Loading...',
                logo: profile?.logo || existingData.logo || null,
                marketCap: profile?.marketCap ?? existingData.marketCap ?? null,        // 單位：百萬美元（來自 Finnhub API）
                peRatio: profile?.peRatio ?? existingData.peRatio ?? null,
                high52: profile?.high52 ?? existingData.high52 ?? null,
                low52: profile?.low52 ?? existingData.low52 ?? null,
                recommendation: profile?.recommendation || existingData.recommendation || null,
                prices: chart?.success ? chart.prices : (existingData.prices || []),
                currentPrice: quote ? quote.price : existingData.currentPrice,
                priceChange: quote ? quote.change : existingData.priceChange,
                priceChangePercent: quote ? quote.changePercent : existingData.priceChangePercent,
                lastUpdated: Date.now(),
                marketStatus: marketStatus
            };
            
            if (typeof PostIt.Note !== 'undefined') {
                PostIt.Note.updateNote(noteId, { stockCardData: cardData });
            }
        } catch (e) {
            if (board !== PostIt.YjsSync.getNotesMap()) return;
            console.error('[StockAlert] 獲取股票卡片資料失敗:', e);
            if (typeof PostIt.Note !== 'undefined') {
                const existingData = PostIt.Note.getNote(noteId)?.stockCardData || {};
                PostIt.Note.updateNote(noteId, { stockCardData: { ...existingData, marketStatus: 'error', lastUpdated: Date.now() } });
            }
        }
    }

    async function manualRefresh(noteId, symbol, iconEl) {
        if (iconEl) {
            iconEl.classList.add('refreshing');
            iconEl.style.pointerEvents = 'none';
            iconEl.style.opacity = '0.5';
        }
        
        updateStockCardDOM(noteId, null, undefined, undefined, undefined, 'fetching');
        
        // 手動刷新預設只拉報價（快速），profile/chart 遵循快取週期
        await fetchCardData(noteId, symbol, false);
        
        if (iconEl) {
            iconEl.classList.remove('refreshing');
            iconEl.style.pointerEvents = 'auto';
            iconEl.style.opacity = '1';
        }
        
        if (typeof PostIt !== 'undefined' && PostIt.Board) {
            PostIt.Board.showToast(`✅ ${symbol} 股價已手動更新`, 'success', null, 2000);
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
    async function poll() {
        const token = getApiToken();
        const alerts = getActiveAlerts();
        if (alerts.length === 0) return;

        if (!token) {
            for (const alert of alerts) {
                if (PostIt.Note) {
                    const note = PostIt.Note.getNote(alert.noteId);
                    if (note && note.type === 'stock_card') {
                        updateStockCardDOM(alert.noteId, null, undefined, undefined, Date.now(), 'paused');
                    }
                }
            }
            return;
        }

        // 收集不重複的 symbol
        const symbols = [...new Set(alerts.map(a => a.symbol))];
        const board = PostIt.YjsSync.getNotesMap();
        const generation = pollGeneration;
        const quotesResult = await fetchQuotes(symbols);
        if (board !== PostIt.YjsSync.getNotesMap() || generation !== pollGeneration) return;

        if (!quotesResult.success) {
            const errorStatus = quotesResult.error === 'rate_limit' ? 'rate_limit' : 'error';
            for (const alert of alerts) {
                if (PostIt.Note) {
                    const note = PostIt.Note.getNote(alert.noteId);
                    if (note && note.type === 'stock_card') {
                        updateStockCardDOM(alert.noteId, null, undefined, undefined, Date.now(), errorStatus);
                    }
                }
            }
            return;
        }

        const quotes = quotesResult.data;
        for (const alert of alerts) {
            const quote = quotes[alert.symbol];
            if (!quote || quote.price == null) {
                if (PostIt.Note) {
                    const note = PostIt.Note.getNote(alert.noteId);
                    if (note && note.type === 'stock_card') {
                        updateStockCardDOM(alert.noteId, null, undefined, undefined, Date.now(), 'invalid');
                    }
                }
                continue;
            }

            const currentPrice = Number(quote.price);
            if (!Number.isFinite(currentPrice)) continue;

            // 如果有 stockCardData，僅更新本地 DOM，不寫入 Yjs
            if (PostIt.Note) {
                const note = PostIt.Note.getNote(alert.noteId);
                if (note && note.type === 'stock_card') {
                    const pollPhase = getMarketPhase();
                    const pollMarketStatus = pollPhase === 'market' ? 'live' : pollPhase;
                    updateStockCardDOM(alert.noteId, currentPrice, quote.change, quote.changePercent, Date.now(), pollMarketStatus);

                    // 節流回寫 Yjs：每 5 分鐘把最新報價存入快取，避免 reload 時顯示太舊的價格
                    const existingData = note.stockCardData || {};
                    const lastYjsWrite = existingData._lastYjsSync || 0;
                    if (Date.now() - lastYjsWrite > 300000) { // 5 分鐘
                        PostIt.Note.updateNote(alert.noteId, {
                            stockCardData: {
                                ...existingData,
                                currentPrice: currentPrice,
                                priceChange: quote.change,
                                priceChangePercent: quote.changePercent,
                                marketStatus: pollMarketStatus,
                                lastUpdated: Date.now(),
                                _lastYjsSync: Date.now()
                            }
                        });
                    }
                }
            }

            // 更新卡片上的即時報價 badge (文字便利貼才會加)
            if (alert.alertId !== 'quote_only') {
                updatePriceBadge(alert.noteId, alert, currentPrice);
            }

            // 原有的股價達標檢查 (只有設定了 alert 的才有 condition)
            if (alert.condition && alert.alertId !== 'quote_only') {
                // 檢查是否達標（只在狀態變更 triggered 時才寫入 Yjs，避免每分鐘不必要的同步流量）
                if (checkCondition(alert, currentPrice)) {
                    triggerStockNotification(alert.noteId, alert, currentPrice);
                }
            }
        }
    }

    // --- 股票卡片純 DOM 即時報價更新 (不經過 Yjs 同步) ---
    function updateStockCardDOM(noteId, currentPrice, priceChange, priceChangePercent, lastUpdated, marketStatus) {
        const noteEl = document.querySelector(`.sticky-note[data-note-id="${noteId}"]`);
        if (!noteEl) return;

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
                const statusMap = {
                    'live': '連線中 (盤中)',
                    'pre_market': '連線中 (盤前)',
                    'after_hours': '連線中 (盤後)',
                    'closed': '休市中',
                    'fetching': '抓取資料中...',
                    'rate_limit': 'API 請求頻繁被限制',
                    'error': '連線錯誤',
                    'paused': '暫停監控',
                    'invalid': '無效的股票代碼'
                };
                tooltipEl.textContent = statusMap[marketStatus] || '未知狀態';
            }
        }
        
        if (lastUpdated !== undefined) {
            const tsTooltipEl = noteEl.querySelector('.stock-card-timestamp-tooltip');
            if (tsTooltipEl) {
                const dt = new Date(lastUpdated);
                const pad = n => String(n).padStart(2, '0');
                const timeStr = `${dt.getFullYear()}-${pad(dt.getMonth()+1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
                tsTooltipEl.textContent = `最後抓取時間：${timeStr}`;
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
    function startPolling() {
        stopPolling();
        if (getCurrentInterval() <= 0) return;
        isRunning = true;
        const generation = pollGeneration;
        poll().finally(() => scheduleNextPoll(generation));

        const freqLabel = isMarketOpen() ? getMarketFreq() : getAfterHoursFreq();
        const interval = getCurrentInterval();
        console.log(`[StockAlert] 輪詢啟動，頻率: ${freqLabel}，間隔: ${interval / 1000}s`);
    }

    function scheduleNextPoll(generation) {
        if (!isRunning || generation !== pollGeneration) return;
        const interval = getCurrentInterval();
        if (interval <= 0) {
            console.log('[StockAlert] 輪詢已關閉 (freq=none)');
            isRunning = false;
            return;
        }
        pollTimer = setTimeout(async () => {
            if (!isRunning) return;
            await poll();
            scheduleNextPoll(generation); // 遞迴：每次 poll 完成後重新計算間隔
        }, interval);
    }

    function stopPolling() {
        pollGeneration++;
        if (pollTimer) {
            clearTimeout(pollTimer);
            pollTimer = null;
        }
        isRunning = false;
    }

    function restartPolling() {
        if (getActiveAlerts().length > 0) {
            startPolling();
        } else {
            stopPolling();
        }
    }

    // --- 初始化（由 board_v2.js 呼叫）---
    let _lastMarketState = null; // 追蹤盤中⇆盤後狀態切換

    function init() {
        console.log('[StockAlert] 初始化股價監控引擎');
        // 每 30 秒檢查：新增/移除 alert、市場狀態切換
        setInterval(() => {
            const currentMarketState = isMarketOpen();

            // 偵測盤中⇆盤後切換，自動重啟 polling 以套用新頻率
            if (_lastMarketState !== null && _lastMarketState !== currentMarketState) {
                console.log(`[StockAlert] 市場狀態切換: ${_lastMarketState ? '盤中→盤後' : '盤後→盤中'}，重啟輪詢`);
                if (isRunning) {
                    restartPolling();
                }
            }
            _lastMarketState = currentMarketState;

            // 原有邏輯：有 alert 但沒在跑就啟動，沒 alert 但在跑就停止
            const alerts = getActiveAlerts();
            if (alerts.length > 0 && !isRunning) {
                startPolling();
            } else if (alerts.length === 0 && isRunning) {
                stopPolling();
            }
        }, 30000);

        // 初始啟動
        _lastMarketState = isMarketOpen();
        if (getActiveAlerts().length > 0) {
            startPolling();
        }

        // 開機自動刷新所有股票卡片 (不管有無設定監控)，確保每次開啟網頁都是最新資料
        setTimeout(() => {
            if (typeof PostIt.Note !== 'undefined') {
                const notes = PostIt.Note.getCache();
                let delay = 0; // 錯開請求時間，避免瞬間打爆 API Rate Limit 導致卡片讀不出資料
                Object.values(notes).forEach(n => {
                    if (n.type === 'stock_card') {
                        const symbol = (n.stockCardData && n.stockCardData.symbol) || String(n.content).trim().toUpperCase();
                        if (symbol) {
                            // 只有在資料嚴重缺漏時，才去重新拉 profile 與 chart API，不然一般只需靠 poll() 更新股價即可
                            if (!n.stockCardData || !n.stockCardData.prices || n.stockCardData.prices.length === 0) {
                                setTimeout(() => fetchCardData(n.id, symbol), delay);
                                delay += 800; // 每張卡片錯開 0.8 秒
                            }
                        }
                    }
                });
            }
        }, 3000); // 延遲 3 秒等待 Yjs 初始化完畢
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
        const trimmed = (token || '').trim();
        if (!trimmed) {
            return { success: false, msg: '請先填寫好物報報 API Token' };
        }

        try {
            const resp = await fetch(`${API_BASE}/api/external/ping`, {
                headers: { 'X-API-Token': trimmed }
            });
            if (resp.ok) {
                const data = await resp.json();
                const name = data.user?.display_name || data.user?.username || '使用者';
                return { success: true, msg: `連線成功！已驗證為：${name}` };
            }
            if (resp.status === 401) {
                return { success: false, msg: 'Token 無效，請到好物報報重新產生 Key' };
            }
            return { success: false, msg: `伺服器回應 HTTP ${resp.status}` };
        } catch (e) {
            return { success: false, msg: '無法連線到 smart.tdeals.cc，請確認網路' };
        }
    }

    return {
        init, cleanup, debug, poll,
        startPolling, stopPolling,
        setMarketFreq, setAfterHoursFreq, setApiToken,
        getMarketFreq, getAfterHoursFreq, getApiToken,
        getActiveAlerts, isMarketOpen, getMarketPhase, fetchCardData,
        showDashboard, locateAlert, removeAlertFromDashboard,
        FREQ_OPTIONS, manualRefresh, testApiToken
    };
})();
