const { test } = require('node:test');
const assert = require('node:assert/strict');

test('archive and restore move one card atomically, keep metadata, reject retries and survive failed commits', async () => {
    const Y = await import('../js/vendor/sync-13.6.14-9.0.12.mjs');
    const local = new Y.Doc();
    const notes = local.getMap('notes');
    const card = new Y.Map();
    card.set('content', '保留原文');
    card.set('x', 0);
    notes.set('n', card);
    const rows = new Map([['board', {}]]);
    let fail = false;
    const board = { path: 'board', collection: name => ({
        parent: board, doc: (id = 'allocated') => ({ id, path: name + '/' + id })
    }) };
    const db = { async runTransaction(fn) {
        const staged = new Map(rows);
        const result = await fn({
            get: async ref => ({ exists: staged.has(ref.path), data: () => staged.get(ref.path) }),
            set: (ref, data) => staged.set(ref.path, data),
            update: (ref, data) => staged.set(ref.path, { ...staged.get(ref.path), ...data }),
            delete: ref => staged.delete(ref.path)
        });
        if (fail) throw new Error('offline fixture');
        rows.clear();
        for (const [key, val] of staged) rows.set(key, val);
        return result;
    } };
    global.window = global;
    global.firebase = { firestore: {
        Blob: { fromUint8Array: bytes => ({ toUint8Array: () => bytes }) },
        FieldValue: { serverTimestamp: () => 42 }
    } };
    global.PostIt = {
        Firebase: { getDb: () => db }, Auth: { getUid: () => 'u' }, Board: { showToast() {} },
        BoardModel: { getActiveNotesRef: () => board.collection('notes') },
        YjsSync: { getY: () => Y, getNotesMap: () => notes }
    };
    require('../js/note.js');
    try {
        fail = true;
        assert.equal(await PostIt.Note.archive('n'), null);
        assert.equal(notes.size, 1);
        assert.equal(rows.size, 1);
        fail = false;
        const id = await PostIt.Note.archive('n');
        assert.equal(id, 'allocated');
        assert.equal(notes.size, 0);
        assert.equal(rows.get('archived/' + id).archivedFrom, 'n');
        assert.equal(await PostIt.Note.unarchive(id), true);
        assert.equal(notes.get('n').get('x'), 0);
        assert.equal(notes.get('n').get('content'), '保留原文');
        assert.equal(rows.has('archived/' + id), false);
        assert.ok(!await PostIt.Note.unarchive(id));
        assert.equal(notes.size, 1);
    } finally { local.destroy(); }
});
