const { test } = require('node:test');
const assert = require('node:assert/strict');

test('restore only member boards, fall back after removal and reject stale account snapshots', () => {
    let uid = 'one';
    let listener;
    let cancelled = 0;
    const switched = [];
    const store = new Map([['postit_active_board', 'shared']]);
    global.localStorage = { getItem: key => store.get(key), setItem: (k, v) => store.set(k, v) };
    global.PostIt = {
        Auth: { getUid: () => uid },
        Firebase: { getDb: () => ({ collection: () => ({
            where: () => ({ onSnapshot: fn => { listener = fn; return () => cancelled++; } })
        }) }) }
    };
    require('../js/board.model.js');
    const boards = PostIt.BoardModel;
    const rows = (...ids) => ids.map(id => ({ id, data: () => ({ members: [uid] }) }));
    boards.onSwitch(id => switched.push(id));
    boards.subscribe(() => {});
    listener(rows('default_one', 'shared'));
    listener(rows('default_one', 'shared'));
    assert.deepEqual(switched, ['shared']);
    listener(rows('default_one'));
    assert.equal(boards.getActive(), 'default_one');
    const stale = listener;
    boards.cleanup();
    uid = 'two';
    boards.subscribe(() => {});
    stale(rows('shared'));
    assert.equal(boards.getActive(), null);
    listener(rows('default_two'));
    assert.equal(boards.getActive(), 'default_two');
    assert.equal(cancelled, 1);
    assert.equal(store.get('postit_active_board_two'), 'default_two');
});

test('a transient read failure never recreates an existing default board', async () => {
    const err = Object.assign(new Error('offline'), { code: 'unavailable' });
    let writes = 0;
    PostIt.Firebase.getDb = () => ({ collection: () => ({ doc: () => ({
        get: async () => { throw err; }, set: async () => { writes++; }
    }) }) });
    await assert.rejects(PostIt.BoardModel.ensureDefault(), err);
    assert.equal(writes, 0);
});
