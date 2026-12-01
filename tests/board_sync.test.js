const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
require('fake-indexeddb/auto');

async function until(predicate) {
    for (let i = 0; i < 200; i++) {
        if (predicate()) return;
        await delay(10);
    }
    assert.fail('Timed out waiting for the board');
}

test('board switches isolate listeners, flush edits, merge a concurrent snapshot and recover IndexedDB', async () => {
    const Y = await import('../js/vendor/sync-13.6.14-9.0.12.mjs');
    const blob = bytes => ({ toUint8Array: () => bytes });
    const rows = new Map();
    const listeners = new Map();
    const snapshot = ref => ({ exists: true, metadata: {}, data: () => rows.get(ref.id) });
    const db = {
        collection: () => ({
            doc: id => ({
                id,
                onSnapshot(options, callback) {
                    listeners.set(id, callback);
                    callback(snapshot({ id }));
                    return () => listeners.delete(id);
                },
                collection: () => ({ get: async () => [{ id: 'legacy', data: () => ({ text: '舊卡', x: '96px' }) }] })
            })
        }),
        async runTransaction(fn) {
            await fn({
                get: async ref => snapshot(ref),
                update(ref, fields) {
                    Object.assign(rows.get(ref.id), fields);
                    listeners.get(ref.id)?.(snapshot(ref));
                }
            });
        }
    };
    for (const id of ['a', 'b']) rows.set(id, { v3_deep_migrated_v8: id === 'a' });
    global.window = global;
    global.PostIt = { Firebase: { getDb: () => db }, Board: { showToast() {} } };
    global.firebase = { firestore: { Blob: { fromUint8Array: blob }, FieldValue: { serverTimestamp: Date.now } } };
    global.requestAnimationFrame = fn => setTimeout(fn, 0);
    global.cancelAnimationFrame = clearTimeout;
    require('../js/yjs_sync.js');
    const sync = PostIt.YjsSync;
    let rendered;
    const open = id => sync.init(id, notes => { rendered = notes; });
    const remote = new Y.Doc();
    try {
        const aborted = open('a');
        await open('b');
        assert.equal(await aborted, false);
        await until(() => rows.get('b').v3_deep_migrated_v8 && sync.getNotesMap().has('legacy'));
        assert.equal(sync.getNotesMap().get('legacy').get('x'), 5);
        assert.equal(sync.getNotesMap().get('legacy').get('content'), '舊卡');

        await open('a');
        await until(() => listeners.has('a'));
        const stale = listeners.get('a');
        remote.getMap('notes').set('remote', new Y.Map());
        rows.get('a').yjs_state = blob(Y.encodeStateAsUpdate(remote));
        sync.getNotesMap().set('mine', new Y.Map());
        await open('b');
        await until(() => listeners.has('b'));
        stale(snapshot({ id: 'a' }));
        assert.deepEqual([...sync.getNotesMap().keys()], ['legacy']);

        const cloud = new Y.Doc();
        Y.applyUpdate(cloud, rows.get('a').yjs_state.toUint8Array());
        assert.deepEqual([...cloud.getMap('notes').keys()].sort(), ['mine', 'remote']);
        cloud.destroy();
        const legacyNote = rendered.legacy;
        const second = new Y.Map();
        sync.getNotesMap().set('second', second);
        await until(() => rendered.second);
        assert.equal(rendered.legacy, legacyNote);
        second.set('content', 'nested change');
        await until(() => rendered.second.content === 'nested change');
        sync.getNotesMap().delete('second');
        await until(() => !rendered.second);
        // Simulate a lost cloud acknowledgement. The original board still has a local copy.
        delete rows.get('a').yjs_state;
        await open('a');
        await until(() => listeners.has('a'));
        assert.ok(sync.getNotesMap().has('mine'));
        await until(() => rows.get('a').yjs_state);
        sync.getNotesMap().get('mine').set('content', 'x'.repeat(200000));
        await until(() => rows.get('a').yjs_state.toUint8Array().length > 200000);
        sync.getNotesMap().get('mine').delete('content');
        await until(() => rows.get('a').yjs_state.toUint8Array().length < 1000);
    } finally {
        sync.cleanup();
        remote.destroy();
    }
});
