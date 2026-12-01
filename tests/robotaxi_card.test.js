const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'robotaxi_card.js'), 'utf8');
const note = { fleet: { type: 'robotaxi_card' } };
const legacy = { active: 257, total: 297, checkedAt: Date.parse('2026-09-11T03:43Z'), delta: -1 };

function loadCard({ fetch, storage = new Map() } = {}) {
    const intervals = new Map();
    const content = { innerHTML: '' };
    const PostIt = {};
    vm.runInNewContext(source, {
        PostIt, window: { PostIt }, Intl, Date, AbortController, fetch, setTimeout, clearTimeout,
        console: { error() {}, warn() {} },
        document: { querySelectorAll: () => [content] },
        localStorage: {
            getItem: key => storage.get(key) ?? null,
            setItem: (key, value) => storage.set(key, value)
        },
        setInterval(callback, ms) {
            assert.equal(ms, 3600000);
            assert.equal(intervals.size, 0);
            intervals.set(1, callback);
            return 1;
        },
        clearInterval: id => intervals.delete(id)
    }, { filename: 'robotaxi_card.js' });
    return { card: PostIt.RobotaxiCard, intervals, content };
}

test('only polls boards with a card and never compares Austin with the old all-city cache', async () => {
    const storage = new Map([['postit.robotaxi.lastResult', JSON.stringify(legacy)]]);
    let requests = 0;
    let snapshot = { active: 3, total: 7, checkedAt: 1000 };
    const { card, intervals, content } = loadCard({
        storage,
        fetch: async () => {
            requests++;
            return { ok: true, json: async () => snapshot };
        }
    });
    card.onBoardUpdate({});
    assert.equal(requests, 0);
    assert.match(card.render(), /All cities/);
    card.onBoardUpdate(note);
    card.onBoardUpdate(note);
    await card.refresh(); // Joins the automatic request already in flight.
    assert.equal(requests, 1);
    assert.match(content.innerHTML, /Austin, TX/);
    assert.match(content.innerHTML, /等待下一次比較/);

    snapshot = { active: 4, total: 7, checkedAt: 2000 };
    const next = await intervals.get(1)();
    assert.equal(requests, 2);
    assert.equal(next.delta, 1);
    assert.equal((await card.refresh()).delta, 1); // A cached copy keeps its original delta.
    snapshot = {};
    await card.refresh();
    assert.match(content.innerHTML, /上次資料/);
    assert.equal(JSON.parse(storage.get('postit.robotaxi.austin.lastResult')).checkedAt, next.checkedAt);
    assert.equal(JSON.parse(storage.get('postit.robotaxi.lastResult')).active, legacy.active);
    card.onBoardUpdate({});
    assert.equal(intervals.size, 0);
    assert.equal(requests, 4);
    card.onBoardUpdate(note);
    await card.refresh();
    assert.equal(requests, 5);
    card.stop();
});

test('failed first refresh labels the original snapshot or shows an empty state', async () => {
    const fetch = async () => ({ ok: false, status: 503 });
    const old = loadCard({ fetch, storage: new Map([['postit.robotaxi.lastResult', JSON.stringify(legacy)]]) });
    await old.card.refresh();
    assert.match(old.content.innerHTML, /上次資料/);
    assert.match(old.content.innerHTML, /All cities/);
    assert.match(old.content.innerHTML, /2026\/09\/10/);
    const empty = loadCard({ fetch });
    await empty.card.refresh();
    assert.match(empty.content.innerHTML, /暫無資料/);
    assert.doesNotMatch(empty.content.innerHTML, /上次成功讀取/);
});
