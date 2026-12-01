// Optional personal Finnhub feed. One connection per board, with quotes kept in this tab.
PostIt.StockTrades = (() => {
    'use strict';
    const storageKey = 'stockQuote_finnhubKey';
    const lifespan = 90000;
    const trades = new Map();
    let desired = new Set();
    let socket = null;
    let retry, watchdog, repaint;
    let backoff = 1000;
    let lastMessage = 0;
    let denied = false;

    function key() { return (localStorage.getItem(storageKey) || '').trim(); }
    function latest(symbol) {
        const trade = trades.get(symbol);
        return trade && Date.now() - trade.t <= lifespan ? trade : null;
    }
    function redraw() {
        if (repaint) return;
        repaint = setTimeout(() => {
            repaint = null;
            for (const front of document.querySelectorAll('.stock-card-front')) {
                PostIt.StockAlert.syncQuoteView(front, front.dataset.symbol);
            }
        }, 200);
    }
    function status(text) {
        document.getElementById('finnhub-status').textContent = text;
    }
    function stop() {
        clearTimeout(retry);
        clearInterval(watchdog);
        retry = null;
        if (socket) {
            const old = socket;
            socket = null;
            old.onopen = old.onclose = old.onmessage = null;
            old.close();
        }
        if (trades.size) { trades.clear(); redraw(); }
    }
    function subscribe(ws, type, symbol) {
        ws.send(JSON.stringify({ type, symbol }));
    }
    function connect() {
        if (socket || retry || denied || !desired.size || !key()) return;
        status('正在連接 Finnhub…');
        const ws = new WebSocket('wss://ws.finnhub.io?token=' + encodeURIComponent(key()));
        socket = ws;
        lastMessage = Date.now();
        watchdog = setInterval(() => {
            if (Date.now() - lastMessage > lifespan) { ws.close(); return; }
            for (const symbol of trades.keys()) {
                if (!latest(symbol)) { trades.delete(symbol); redraw(); }
            }
        }, 15000);
        ws.onopen = () => {
            status('已連線，等待成交');
            for (const symbol of desired) subscribe(ws, 'subscribe', symbol);
        };
        ws.onmessage = event => {
            let message;
            try { message = JSON.parse(event.data); } catch { return; }
            lastMessage = Date.now();
            if (message.type === 'error') {
                status('Finnhub 未接受請求，請檢查金鑰與行情權限');
                return;
            }
            backoff = 1000;
            if (message.type !== 'trade' || !Array.isArray(message.data)) return;
            for (const tick of message.data) {
                if (!tick || !desired.has(tick.s) || !Number.isFinite(tick.p) || tick.p <= 0 ||
                    !Number.isFinite(tick.t) || tick.t < lastMessage - lifespan || tick.t > lastMessage + 10000 ||
                    tick.t < (trades.get(tick.s)?.t || 0)) continue;
                if (!trades.size) status('正在接收逐筆成交');
                trades.set(tick.s, { p: tick.p, t: tick.t });
                redraw();
            }
        };
        ws.onclose = event => {
            socket = null;
            stop();
            denied = event.code === 1008 || event.code === 4001 || event.code === 4003;
            if (denied) {
                status('Finnhub 拒絕連線，請檢查金鑰與行情權限');
                return;
            }
            status('逐筆連線中斷，將自動重試');
            retry = setTimeout(() => { retry = null; connect(); }, backoff);
            backoff = Math.min(backoff * 2, 60000);
        };
    }
    function setSymbols(symbols) {
        const next = new Set(symbols);
        const old = desired;
        desired = next;
        if (!next.size) {
            stop();
            status(key() ? '有股票卡時連接 Finnhub' : '');
            return;
        }
        if (socket && socket.readyState === WebSocket.OPEN) {
            for (const s of old) {
                if (!next.has(s)) { subscribe(socket, 'unsubscribe', s); trades.delete(s); }
            }
            for (const s of next) if (!old.has(s)) subscribe(socket, 'subscribe', s);
        } else connect();
    }
    function setKey(value) {
        const candidate = value.trim();
        if (candidate === key() && !denied) return;
        stop();
        denied = false;
        backoff = 1000;
        if (candidate) localStorage.setItem(storageKey, candidate);
        else localStorage.removeItem(storageKey);
        status(candidate ? '有股票卡時連接 Finnhub' : '');
        connect();
    }
    return { key, setKey, setSymbols, latest };
})();
