const assert = require('node:assert/strict');
const { test } = require('node:test');

test('creating a burst of cards obeys the cap before rendering and a drag emits one update', async () => {
    const Y = await import('../js/vendor/sync-13.6.14-9.0.12.mjs');
    const doc = new Y.Doc();
    const notes = doc.getMap('notes');
    global.window = global;
    global.PostIt = {
        YjsSync: { getNotesMap: () => notes, getY: () => Y },
        Drag: { getMaxZIndex: () => 10, setMaxZIndex() {} },
        Board: { showToast() {} }
    };
    require('../js/note.js');
    try {
        const ids = await Promise.all(Array.from({ length: 51 }, () => PostIt.Note.create('x', 'text', 'blue')));
        assert.equal(ids.filter(Boolean).length, 50);
        assert.equal(PostIt.Note.getCount(), 50);
        let updates = 0;
        doc.on('update', () => updates++);
        await PostIt.Note.updatePosition(ids[0], 0, 25, 37);
        assert.equal(updates, 1);
        const saved = notes.get(ids[0]).toJSON();
        assert.equal(saved.x, 0);
        assert.equal(saved.layouts.desktop.y, 25);
        assert.equal(saved.zIndex, 37);
        // A legacy alarm can coexist with a new one and must stay removed after both are deleted.
        const first = notes.get(ids[0]);
        first.set('stockAlert', { symbol: 'AAA', status: 'watching' });
        PostIt.Note.addStockAlert(ids[0], { symbol: 'BBB' });
        const alerts = PostIt.Note.stockAlertsFor(first);
        assert.equal(alerts[0].id, 'legacy');
        PostIt.Note.removeStockAlert(ids[0], 'legacy');
        assert.equal(PostIt.Note.stockAlertsFor(first)[0].symbol, 'BBB');
        PostIt.Note.removeStockAlert(ids[0], alerts[1].id);
        assert.deepEqual(PostIt.Note.stockAlertsFor(first), []);
    } finally { doc.destroy(); }
});

test('pin rendering becomes idle after the last connection disappears', () => {
    let frames = [];
    let scans = 0;
    let receive;
    const el = {
        addEventListener() {}, querySelectorAll: () => [], classList: { remove() {} }, style: {},
        getBoundingClientRect: () => { scans++; return {}; }
    };
    global.document = { getElementById: () => el, addEventListener() {}, querySelectorAll: () => [], body: el };
    global.requestAnimationFrame = fn => { frames.push(fn); return frames.length; };
    PostIt.Auth = { getUid: () => 'fixture' };
    PostIt.BoardModel = { getActiveMetaRef: () => ({ doc: () => ({
        onSnapshot: fn => { receive = fn; return () => {}; }
    }) }) };
    require('../js/connect.js');
    PostIt.Connect.init();
    assert.equal(frames.length, 0);
    PostIt.Connect.start();
    receive({ exists: true, data: () => ({ pairs: [] }) });
    assert.equal(frames.length, 1);
    frames.shift()();
    assert.equal(scans, 1);
    assert.equal(frames.length, 0);
});
