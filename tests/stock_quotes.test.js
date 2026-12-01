const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture(count = 1) {
    const notes = {};
    const board = new Map();
    const prices = new Map();
    const nodes = new Map();
    const calls = [];
    const storage = new Map([['stockAlert_apiToken', 'fixture']]);
    const listeners = {};
    const timers = new Map();
    let timerId = 0;
    let now = Date.parse('2026-12-01T15:00:00Z');
    class Clock extends Date {
        constructor(...args) { super(...(args.length ? args : [now])); }
        static now() { return now; }
    }
    function add(id, symbol) {
        const data = { id, type: 'stock_card', content: symbol, stockCardData: { symbol, name: symbol, prices: [1, 2], currentPrice: 42 } };
        notes[id] = data;
        board.set(id, { get: key => data[key], toJSON: () => data });
        nodes.set(id, { textContent: '$42.00' });
        prices.set(symbol, 100);
    }
    for (let i = 0; i < count; i++) add('n' + i, 'SYM' + i);
    const PostIt = {
        Note: {
            getCache: () => notes, getNote: id => notes[id],
            stockAlertsFor: note => note.stockAlerts || [],
            updateNote: (id, updates) => Object.assign(notes[id], updates)
        },
        YjsSync: { getNotesMap: () => board }, Board: { showToast() {} }
    };
    const document = {
        body: { classList: { toggle(name, on) { this[name] = on; } } },
        currentScript: { src: 'https://board.example/js/stock_alert.js?v=test' },
        visibilityState: 'visible', addEventListener: (key, fn) => { listeners[key] = fn; },
        querySelector(selector) {
            const node = nodes.get(selector.match(/data-note-id="([^"]+)"/)?.[1]);
            return node && { querySelector: sel => sel.endsWith('.price-text') ? node : null };
        }
    };
    const fetch = async url => {
        const symbols = new URL(url).searchParams.get('symbols').split(',');
        calls.push(symbols);
        const quotes = Object.fromEntries(symbols.map(symbol => [symbol, {
            price: prices.get(symbol), change: 1, changePercent: 1, timestamp: Math.floor(now / 1000)
        }]));
        return { ok: symbols.length <= 10, status: symbols.length <= 10 ? 200 : 400, json: async () => ({ quotes }) };
    };
    const context = { PostIt, document, Date: Clock, fetch, URL, URLSearchParams, AbortSignal,
        window: { PostIt, addEventListener: document.addEventListener },
        console: { log() {}, warn() {}, error() {} },
        localStorage: { getItem: key => storage.get(key), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
        setTimeout: (fn, ms) => { timers.set(++timerId, { fn, due: now + ms }); return timerId; },
        clearTimeout: id => timers.delete(id), setInterval: () => ++timerId
    };
    vm.runInNewContext(fs.readFileSync(require.resolve('../js/stock_alert.js'), 'utf8'), context);
    async function advance(ms) {
        const end = now + ms;
        await new Promise(setImmediate);
        while (true) {
            const next = [...timers].sort((a, b) => a[1].due - b[1].due)[0];
            if (!next || next[1].due > end) break;
            const [id, task] = next;
            now = task.due; timers.delete(id); await task.fn(); await new Promise(setImmediate);
        }
        now = end;
    }
    return { stock: PostIt.StockAlert, notes, prices, nodes, calls, storage, board, context, listeners,
        add, advance, setTime: t => { now = Date.parse(t); } };
}

test('polls every ticker in bounded batches and keeps the displayed price on the next board render', async () => {
    const f = fixture(12);
    f.notes.n0.stockAlerts = [{ id: 'other', symbol: 'OTHER', status: 'watching', condition: '>=', targetPrice: 999 }];
    f.prices.set('OTHER', 12);
    await f.stock.poll();
    assert.ok(f.calls.every(batch => batch.length <= 10));
    assert.equal(new Set(f.calls.flat()).size, 13);
    assert.equal(f.nodes.get('n0').textContent, '$100.00');
    await f.advance(60000);
    f.prices.set('SYM0', 109);
    await f.stock.poll();
    assert.equal(f.nodes.get('n0').textContent, '$109.00');
    assert.equal(f.notes.n0.stockCardData.currentPrice, 109);
});

test('a late board starts a single quote loop in premarket and resumes on returning to the tab', async () => {
    const f = fixture(0);
    f.setTime('2026-12-01T12:00:00Z');
    f.stock.init();
    await f.advance(9000);
    f.add('n0', 'SYM0');
    f.stock.onBoardUpdate();
    await f.advance(0);
    assert.equal(f.nodes.get('n0').textContent, '$100.00');
    f.prices.set('SYM0', 105);
    f.stock.onBoardUpdate();
    await f.advance(300000);
    assert.equal(f.nodes.get('n0').textContent, '$105.00');
    assert.equal(f.calls.length, 2);
    f.prices.set('SYM0', 108);
    await f.advance(65000);
    f.listeners.visibilitychange();
    await f.advance(0);
    assert.equal(f.nodes.get('n0').textContent, '$108.00');
    f.stock.cleanup();
    await f.advance(600000);
    assert.equal(f.calls.length, 3);
});

test('recovers the close once, observes explicit pause, and picks up a newly saved token', async () => {
    const f = fixture();
    f.setTime('2026-12-05T15:00:00Z');
    f.stock.onBoardUpdate();
    await f.advance(300000);
    assert.equal(f.calls.length, 1);
    f.stock.setAfterHoursFreq('none');
    f.stock.onBoardUpdate();
    await f.advance(600000);
    assert.equal(f.calls.length, 1);
    f.stock.cleanup();
    f.setTime('2026-12-07T15:00:00Z');
    f.storage.delete('stockAlert_apiToken');
    f.stock.onBoardUpdate();
    await f.advance(0);
    assert.equal(f.calls.length, 1);
    f.prices.set('SYM0', 111);
    f.stock.setApiToken('fixture');
    await f.advance(0);
    assert.equal(f.nodes.get('n0').textContent, '$111.00');
});

test('a quote reaches the card while its profile is pending without requesting a second price chart', async () => {
    const f = fixture();
    const fetchQuote = f.context.fetch;
    let releaseProfile;
    const requestedPaths = [];
    f.context.fetch = async url => {
        requestedPaths.push(new URL(url).pathname);
        if (url.includes('/profile?')) return new Promise(resolve => { releaseProfile = resolve; });
        return fetchQuote(url);
    };
    assert.equal(await f.stock.fetchCardData('n0', 'SYM0'), true);
    assert.equal(f.nodes.get('n0').textContent, '$100.00');
    assert.ok(!requestedPaths.includes('/api/stock/chart'));
    releaseProfile({ ok: true, json: async () => ({ success: true, name: 'New name' }) });
    await new Promise(setImmediate);
    assert.equal(f.notes.n0.stockCardData.name, 'New name');
    assert.equal(f.notes.n0.stockCardData.currentPrice, 100);
    f.context.fetch = async () => ({ ok: false, status: 503 });
    const previousTime = f.notes.n0.stockCardData.lastUpdated;
    const messages = [];
    f.context.PostIt.Board.showToast = (msg, kind) => messages.push(kind);
    await f.advance(60000);
    await f.stock.manualRefresh('n0', 'SYM0');
    assert.equal(messages.at(-1), 'error');
    assert.equal(f.notes.n0.stockCardData.lastUpdated, previousTime);
});

test('an old quote response cannot change a switched board', async () => {
    const f = fixture();
    let reply;
    f.context.fetch = () => new Promise(resolve => { reply = resolve; });
    const pending = f.stock.poll();
    f.stock.cleanup();
    reply({ ok: true, json: async () => ({ quotes: { SYM0: { price: 777 } } }) });
    assert.equal(await pending, false);
    assert.equal(f.notes.n0.stockCardData.currentPrice, 42);
});

test('settings checks the quote endpoint with the candidate credential and requires a real quote', async () => {
    const f = fixture();
    const requests = [];
    f.context.fetch = async (url, options) => {
        const u = new URL(url);
        requests.push(u.pathname);
        assert.equal(u.searchParams.get('token'), 'candidate');
        assert.equal(options.headers['X-API-Token'], 'candidate');
        return { ok: true, json: async () => ({ quotes: { AAPL: { price: 125 } } }) };
    };
    assert.equal((await f.stock.testApiToken('  candidate  ')).success, true);
    assert.deepEqual(requests, ['/api/stock/batch']);
    assert.equal(f.stock.getApiToken(), 'fixture');
    f.context.fetch = async () => ({ ok: true, json: async () => ({ quotes: {}, errors: { AAPL: 'HTTP 429' } }) });
    assert.equal((await f.stock.testApiToken('candidate')).success, false);
    f.context.fetch = async () => ({ ok: false, status: 503 });
    assert.equal((await f.stock.testApiToken('candidate')).error, 'server');
    f.context.fetch = async () => { throw Error('offline'); };
    assert.equal((await f.stock.testApiToken('candidate')).error, 'network');
    assert.equal((await f.stock.testApiToken(' ')).error, 'no_token');
});

test('a rejected alert credential pauses monitoring locally without interrupting the board', async () => {
    const f = fixture(12);
    f.notes.n0.stockAlerts = [{ id: 'watch', symbol: 'SYM0', status: 'watching', targetPrice: 999, condition: '>=' }];
    let requests = 0;
    const toasts = [];
    f.context.PostIt.Board.showToast = (...args) => toasts.push(args);
    const normalFetch = f.context.fetch;
    f.context.fetch = async (url, options) => {
        requests++;
        if (options.headers['X-API-Token'] === 'fixture') return { ok: false, status: 401 };
        return normalFetch(url, options);
    };
    await f.stock.poll();
    assert.equal(f.stock.getAccessStatus(), 'auth');
    assert.equal(toasts.length, 0);
    assert.equal(f.context.document.body.classList['stock-alert-needs-auth'], true);
    await f.stock.poll();
    assert.equal(requests, 1);
    assert.equal(f.notes.n0.stockCardData.currentPrice, 42);
    assert.equal(f.notes.n0.stockCardData.lastUpdated, undefined);
    f.stock.setApiToken('replacement');
    await f.advance(0);
    assert.equal(f.stock.getAccessStatus(), null);
    assert.equal(f.context.document.body.classList['stock-alert-needs-auth'], false);
    assert.equal(f.notes.n0.stockCardData.currentPrice, 100);
    f.stock.setApiToken('');
    await f.advance(0);
    assert.equal(f.stock.getAccessStatus(), 'no_token');
    assert.equal(f.context.document.body.classList['stock-alert-needs-auth'], true);
    assert.equal(requests, 3);
});

test('manual price refresh uses the public quote without an alert authorization toast', async () => {
    const f = fixture();
    const messages = [];
    f.context.PostIt.Board.showToast = (...args) => messages.push(args);
    f.context.fetch = async () => ({ ok: false, status: 401 });
    await f.stock.manualRefresh('n0', 'SYM0');
    assert.equal(f.stock.getAccessStatus(), 'auth');
    f.stock.setApiToken('');
    await f.stock.manualRefresh('n0', 'SYM0');
    assert.equal(messages.length, 0);
});

test('a late rejection from an old credential cannot pause the new one or show a misleading toast', async () => {
    const f = fixture();
    let answer;
    const messages = [];
    f.context.PostIt.Board.showToast = (...args) => messages.push(args);
    f.context.fetch = () => new Promise(resolve => { answer = resolve; });
    const old = f.stock.poll();
    f.stock.setApiToken('replacement');
    answer({ ok: false, status: 401 });
    await old;
    assert.equal(f.stock.getAccessStatus(), null);
    assert.equal(messages.length, 0);
});

test('public price cards keep one isolated widget across renders and require no credential', async () => {
    const f = fixture();
    const classes = new Map();
    let child;
    const container = { replaceChildren: frame => { child = frame; }, querySelector: () => child };
    const front = { querySelector: () => container, classList: { toggle: (k, v) => classes.set(k, v) } };
    f.context.document.createElement = () => ({ dataset: {}, setAttribute(k, v) { this[k] = v; } });
    f.storage.delete('stockAlert_apiToken');
    f.stock.onBoardUpdate();
    await f.advance(360000);
    assert.equal(f.calls.length, 0);
    f.stock.syncQuoteView(front, 'aapl');
    const original = child;
    assert.equal(child.src, 'stock-quote.html?v=test#AAPL');
    assert.ok(!child.sandbox.includes('allow-same-origin'));
    f.stock.syncQuoteView(front, 'AAPL');
    assert.equal(child, original);
    f.stock.syncQuoteView(front, 'TSLA');
    assert.notEqual(child, original);
    assert.equal(child.src, 'stock-quote.html?v=test#TSLA');
    let messages = 0;
    f.stock.setApiToken('rejected');
    f.context.PostIt.Board.showToast = () => { messages++; };
    f.context.fetch = async () => ({ ok: false, status: 401 });
    await f.advance(0);
    assert.equal(messages, 0);
    f.stock.syncQuoteView(front, 'TSLA');
    assert.equal(classes.get('uses-public-quote'), true);
});

test('old market data is labelled stale and cannot trigger a new price alert', async () => {
    const f = fixture();
    f.notes.n0.stockAlerts = [{ id: 'a', symbol: 'SYM0', status: 'watching', targetPrice: 90, condition: '>=' }];
    let triggered = false;
    f.context.PostIt.Note.updateStockAlertStatus = () => { triggered = true; };
    f.context.fetch = async () => ({ ok: true, json: async () => ({
        quotes: { SYM0: { price: 100, timestamp: Date.parse('2026-11-30T15:00Z') / 1000 } }
    }) });
    await f.stock.poll();
    assert.equal(f.notes.n0.stockCardData.marketStatus, 'stale');
    assert.equal(triggered, false);
});
