const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('the direct feed uses its own key, multiplexes cards, expires old ticks and recovers on disconnect', () => {
    const storage = new Map([['stockAlert_apiToken', 'radar-only']]);
    const sockets = [];
    const timers = new Map();
    let id = 0;
    let now = Date.now();
    const label = {};
    class Socket {
        static OPEN = 1;
        constructor(url) { this.url = url; this.messages = []; sockets.push(this); }
        send(data) { this.messages.push(JSON.parse(data)); }
        open() { this.readyState = 1; this.onopen(); }
        close(code = 1000) { this.readyState = 3; this.onclose?.({ code }); }
        trade(s, p, t = now) { this.onmessage({ data: JSON.stringify({ type: 'trade', data: [{ s, p, t }] }) }); }
    }
    const schedule = (fn, ms) => { timers.set(++id, { fn, ms }); return id; };
    const context = {
        PostIt: {}, Date: class extends Date { static now() { return now; } }, WebSocket: Socket,
        localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
        setTimeout: schedule, setInterval: schedule, clearTimeout: k => timers.delete(k), clearInterval: k => timers.delete(k),
        document: { getElementById: () => label, querySelectorAll: () => [] }
    };
    vm.runInNewContext(fs.readFileSync(require.resolve('../js/stock_trades.js'), 'utf8'), context);
    const feed = context.PostIt.StockTrades;
    feed.setSymbols(['AAPL', 'AAPL']);
    assert.equal(sockets.length, 0);
    feed.setKey(' direct+key ');
    const first = sockets[0];
    assert.equal(first.url, 'wss://ws.finnhub.io?token=direct%2Bkey');
    first.open();
    feed.setSymbols(['AAPL', 'TSLA']);
    assert.deepEqual(first.messages, [{ type: 'subscribe', symbol: 'AAPL' }, { type: 'subscribe', symbol: 'TSLA' }]);
    first.trade('AAPL', 42);
    first.trade('AAPL', 20, now - 1000);
    first.trade('AAPL', -5);
    first.trade('AAPL', 99, now + 60000);
    assert.equal(feed.latest('AAPL').p, 42);
    now += 90001;
    assert.equal(feed.latest('AAPL'), null);
    first.trade('TSLA', 120);
    feed.setSymbols(['TSLA']);
    assert.deepEqual(first.messages.at(-1), { type: 'unsubscribe', symbol: 'AAPL' });
    first.close(1006);
    assert.equal(feed.latest('TSLA'), null);
    [...timers.values()].find(t => t.ms === 1000).fn();
    assert.equal(sockets.length, 2);
    sockets[1].open();
    assert.deepEqual(sockets[1].messages, [{ type: 'subscribe', symbol: 'TSLA' }]);
    sockets[1].close(1008);
    feed.setSymbols(['TSLA', 'AAPL']);
    assert.equal(sockets.length, 2);
    feed.setKey('replacement');
    assert.equal(sockets.length, 3);
    feed.setSymbols([]);
    assert.equal(sockets[2].readyState, 3);
    feed.setKey('');
    assert.equal(storage.has('stockQuote_finnhubKey'), false);
    assert.equal(storage.get('stockAlert_apiToken'), 'radar-only');
});
