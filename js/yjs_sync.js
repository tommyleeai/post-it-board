// ============================================
// Yjs 同步模組 (Yjs Sync Engine) - Phase 2 CRDT
// ============================================
window.PostIt = window.PostIt || {};

PostIt.YjsSync = (function () {
    'use strict';

    let Y = null;
    let IndexeddbPersistence = null;

    let generation = 0;
    let currentBoardId = null;
    let encodedState = null;
    let retryDelay = 1000;
    let currentDoc = null;
    let currentPersistence = null;
    let yNotesMap = null;
    let renderedNotes = Object.create(null);
    let backupTimeout = null;
    let unsubscribeFirestore = null;
    let _renderRAF = null;

    const FIRESTORE_LIMIT_BYTES = 1048576; // Firebase 單文件 1MB 上限
    const WARN_RATIO = 0.85;
    const CRITICAL_RATIO = 0.95;

    let storageStats = {
        sizeBytes: 0,
        limitBytes: FIRESTORE_LIMIT_BYTES,
        percent: 0,
        noteCount: 0,
        status: 'unknown', // ok | warn | critical | over | unknown
        lastBackupOk: null,
        lastBackupError: '',
        lastBackupAt: null,
        lastMeasuredAt: null
    };
    let statsListeners = new Set();
    let statsRefreshTimer = null;
    let lastNotifiedStatus = 'unknown';

    function formatBytes(bytes) {
        if (!bytes || bytes <= 0) return '0 B';
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    }

    function getStatusFromSize(sizeBytes) {
        if (sizeBytes >= FIRESTORE_LIMIT_BYTES) return 'over';
        if (sizeBytes >= FIRESTORE_LIMIT_BYTES * CRITICAL_RATIO) return 'critical';
        if (sizeBytes >= FIRESTORE_LIMIT_BYTES * WARN_RATIO) return 'warn';
        return 'ok';
    }

    function measureCurrentSize() {
        if (!currentDoc || !Y) return 0;
        try {
            return snapshotBytes().byteLength;
        } catch (e) {
            console.warn('[Yjs] 無法計算備份大小:', e);
            return 0;
        }
    }

    function notifyStatsListeners() {
        statsListeners.forEach(fn => {
            try { fn({ ...storageStats }); } catch (e) { console.warn('[Yjs] stats listener error', e); }
        });
    }

    function maybeNotifyUser(status) {
        if (status === lastNotifiedStatus) return;
        const prev = lastNotifiedStatus;
        lastNotifiedStatus = status;

        const showToast = window.PostIt && PostIt.Board && PostIt.Board.showToast;
        if (!showToast) return;

        const used = formatBytes(storageStats.sizeBytes);
        const limit = formatBytes(FIRESTORE_LIMIT_BYTES);

        if (status === 'warn' && prev !== 'critical' && prev !== 'over') {
            showToast(`⚠️ 同步總容量已使用 ${used} / ${limit}（${storageStats.percent}%），建議刪除或歸檔部分貼紙`, 'error', null, 8000);
        } else if (status === 'critical' && prev !== 'over') {
            showToast(`🚨 同步總容量接近上限！${used} / ${limit}（${storageStats.percent}%），請盡快整理貼紙`, 'error', null, 10000);
        } else if (status === 'over') {
            showToast(`❌ 同步總容量超過 ${limit}，無法同步到其他裝置！請刪除或歸檔貼紙後再試`, 'error', null, 12000);
        }
    }

    function refreshStorageStats(options = {}) {
        const { notify = false } = options;
        if (!currentDoc) {
            storageStats = {
                ...storageStats,
                sizeBytes: 0,
                percent: 0,
                noteCount: 0,
                status: 'unknown',
                lastMeasuredAt: Date.now()
            };
            notifyStatsListeners();
            return { ...storageStats };
        }

        const sizeBytes = measureCurrentSize();
        const noteCount = yNotesMap ? yNotesMap.size : 0;
        const percent = Math.min(999, Math.round((sizeBytes / FIRESTORE_LIMIT_BYTES) * 100));
        const status = getStatusFromSize(sizeBytes);

        storageStats = {
            ...storageStats,
            sizeBytes,
            limitBytes: FIRESTORE_LIMIT_BYTES,
            percent,
            noteCount,
            status,
            lastMeasuredAt: Date.now()
        };

        notifyStatsListeners();
        if (notify) maybeNotifyUser(status);
        return { ...storageStats };
    }

    function scheduleStorageStatsRefresh(notifyOnEscalation) {
        clearTimeout(statsRefreshTimer);
        statsRefreshTimer = setTimeout(() => {
            refreshStorageStats({ notify: notifyOnEscalation });
        }, 400);
    }

    function onStorageStatsChange(callback) {
        if (typeof callback === 'function') statsListeners.add(callback);
        return () => statsListeners.delete(callback);
    }

    function getStorageStats() {
        return { ...storageStats };
    }

    function getStorageSummaryText(stats) {
        const s = stats || storageStats;
        const used = formatBytes(s.sizeBytes);
        const limit = formatBytes(s.limitBytes);
        const statusLabels = {
            ok: '正常',
            warn: '偏高',
            critical: '接近上限',
            over: '已超限',
            unknown: '計算中'
        };
        return `${used} / ${limit}（${s.percent}%）· ${s.noteCount} 張貼紙 · ${statusLabels[s.status] || s.status}`;
    }

    async function loadModules() {
        if (Y) return;
        try {
            const runtime = await import('./vendor/sync-13.6.14-9.0.12.mjs');
            Y = runtime;
            IndexeddbPersistence = runtime.IndexeddbPersistence;
            console.log('[Yjs] 模組載入完成');
        } catch (e) {
            console.error('[Yjs] 載入模組失敗:', e);
            if (window.PostIt && PostIt.Board && PostIt.Board.showToast) {
                PostIt.Board.showToast('無法載入多人同步模組，請檢查網路連線', 'error');
            }
        }
    }

    function snapshotBytes() {
        if (!encodedState) encodedState = Y.encodeStateAsUpdate(currentDoc);
        return encodedState;
    }

    async function init(boardId, onUpdate) {
        cleanup();
        const session = generation;
        await loadModules();
        if (!Y || session !== generation) return false;
        currentBoardId = boardId;
        const changed = new Set();
        const doc = currentDoc = new Y.Doc();
        yNotesMap = doc.getMap('notes');
        const persistence = currentPersistence = new IndexeddbPersistence('postit_board_' + boardId, doc);
        const ref = PostIt.Firebase.getDb().collection('boards').doc(boardId);

        doc.on('update', (update, origin) => {
            encodedState = null;
            scheduleStorageStatsRefresh(origin !== 'remote');
            if (origin !== 'remote') scheduleBackup(boardId, 800);
        });

        persistence.whenSynced.then(() => {
            if (session !== generation) return;
            triggerUpdate(onUpdate);
            refreshStorageStats();
            let migrating = false;
            unsubscribeFirestore = ref.onSnapshot({ includeMetadataChanges: true }, async snap => {
                if (session !== generation || snap.metadata.hasPendingWrites || !snap.exists) return;
                try {
                    const data = snap.data();
                    if (data.yjs_state) Y.applyUpdate(doc, data.yjs_state.toUint8Array(), 'remote');
                    if (!snap.metadata.fromCache && !data.v3_deep_migrated_v8 && !migrating) {
                        migrating = true;
                        try { await migrateOldNotes(ref, session); }
                        finally { migrating = false; }
                    }
                } catch (error) {
                    if (session === generation) reportSyncError(error);
                }
            }, error => {
                if (session === generation) reportSyncError(error);
            });
        }).catch(error => {
            if (session === generation) reportSyncError(error);
        });

        // 監聽 Y.Map 變更以更新 UI（加入 rAF 防抖，同一幀內多次變更只觸發一次渲染）
        yNotesMap.observeDeep(events => {
            for (const event of events) {
                if (event.target === yNotesMap) {
                    for (const key of event.keysChanged) changed.add(key);
                } else if (event.path.length) {
                    changed.add(event.path[0]);
                }
            }
            if (_renderRAF) return;
            _renderRAF = requestAnimationFrame(() => {
                _renderRAF = null;
                const batch = new Set(changed);
                changed.clear();
                triggerUpdate(onUpdate, batch);
            });
        });
        
        return true;
    }

    function triggerUpdate(onUpdate, changed) {
        if (!onUpdate || !yNotesMap) return;
        const next = Object.assign(Object.create(null), changed ? renderedNotes : null);
        for (const id of changed || yNotesMap.keys()) {
            const note = yNotesMap.get(id);
            if (note?.toJSON) next[id] = { ...note.toJSON(), id };
            else delete next[id];
        }
        renderedNotes = next;
        onUpdate(next, changed);
    }

    function normalizeCoordinate(value, axis) {
        const pixels = typeof value === 'string' && value.endsWith('px');
        const number = pixels ? parseFloat(value) : value;
        if (!Number.isFinite(number)) return value;
        if (!pixels && Math.abs(number) <= 150) return number;
        return Math.max(0, Math.min(95, number / (axis === 'x' ? 1920 : 1080) * 100));
    }

    function normalizeLegacyNote(note) {
        if (!note.has('content') && note.has('text')) note.set('content', note.get('text'));
        for (const axis of ['x', 'y']) {
            const value = note.get(axis);
            const normalized = normalizeCoordinate(value, axis);
            if (normalized !== value) note.set(axis, normalized);
        }
    }

    async function migrateOldNotes(ref, session) {
        const legacy = await ref.collection('notes').get({ source: 'server' });
        if (session !== generation) return;
        const local = snapshotBytes();
        const db = PostIt.Firebase.getDb();
        await db.runTransaction(async tx => {
            const latest = await tx.get(ref);
            if (session !== generation || !latest.exists || latest.data().v3_deep_migrated_v8) return;
            const merged = new Y.Doc();
            try {
                const cloud = latest.data().yjs_state;
                if (cloud) Y.applyUpdate(merged, cloud.toUint8Array());
                Y.applyUpdate(merged, local);
                const notes = merged.getMap('notes');
                merged.transact(() => {
                    for (const note of notes.values()) normalizeLegacyNote(note);
                    legacy.forEach(row => {
                        if (notes.has(row.id)) return;
                        const data = row.data();
                        const note = new Y.Map();
                        for (const [key, value] of Object.entries(data)) {
                            if (key === 'layouts' && value) {
                                const layouts = new Y.Map();
                                for (const [mode, fields] of Object.entries(value)) {
                                    if (!fields || typeof fields !== 'object') continue;
                                    const layout = new Y.Map();
                                    for (const [field, val] of Object.entries(fields)) {
                                        layout.set(field, field === 'x' || field === 'y' ? normalizeCoordinate(val, field) : val);
                                    }
                                    layouts.set(mode, layout);
                                }
                                note.set(key, layouts);
                            } else if (value && typeof value.toDate === 'function') {
                                note.set(key, { seconds: value.seconds, nanoseconds: value.nanoseconds });
                            } else {
                                note.set(key, value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value);
                            }
                        }
                        notes.set(row.id, note);
                        normalizeLegacyNote(note);
                    });
                });
                tx.update(ref, { ...backupFields(Y.encodeStateAsUpdate(merged)), v3_deep_migrated_v8: true });
            } finally {
                merged.destroy();
            }
        });
    }

    function backupFields(bytes) {
        if (bytes.byteLength >= FIRESTORE_LIMIT_BYTES) throw new Error('白板備份超過 1 MB');
        return {
            yjs_state: firebase.firestore.Blob.fromUint8Array(bytes),
            yjs_updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        };
    }

    function reportSyncError(error) {
        console.error('[Yjs] 同步失敗', error);
        storageStats.lastBackupOk = false;
        storageStats.lastBackupError = error.message || '同步失敗';
        storageStats.lastBackupAt = Date.now();
        notifyStatsListeners();
        PostIt.Board.showToast('雲端同步失敗，請查看白板容量與網路連線', 'error');
    }

    function scheduleBackup(boardId, delay) {
        clearTimeout(backupTimeout);
        backupTimeout = setTimeout(() => {
            backupTimeout = null;
            backupToCloud(boardId);
        }, delay);
    }

    async function backupToCloud(boardId) {
        const session = generation;
        const db = PostIt.Firebase.getDb();
        const ref = db.collection('boards').doc(boardId);
        try {
            const local = snapshotBytes();
            await db.runTransaction(async tx => {
                const latest = await tx.get(ref);
                if (!latest.exists) throw new Error('白板已移除');
                const previous = latest.data().yjs_state?.toUint8Array();
                let bytes = previous ? Y.mergeUpdates([local, previous]) : local;
                // Merged updates can carry payloads already deleted on the other client.
                if (previous && bytes.length > local.length) {
                    const compact = new Y.Doc();
                    try {
                        Y.applyUpdate(compact, bytes);
                        bytes = Y.encodeStateAsUpdate(compact);
                    } finally { compact.destroy(); }
                }
                if (previous && previous.length === bytes.length && previous.every((v, i) => v === bytes[i])) return;
                tx.update(ref, backupFields(bytes));
            });
            if (session !== generation) return;
            retryDelay = 1000;
            storageStats.lastBackupOk = true;
            storageStats.lastBackupError = '';
            storageStats.lastBackupAt = Date.now();
            notifyStatsListeners();
        } catch (error) {
            if (session !== generation) return;
            reportSyncError(error);
            if (['aborted', 'unavailable', 'deadline-exceeded'].includes(error.code) && !backupTimeout) {
                scheduleBackup(boardId, retryDelay);
                retryDelay = Math.min(60000, retryDelay * 2);
            }
        }
    }

    function cleanup() {
        if (backupTimeout && currentDoc) {
            clearTimeout(backupTimeout);
            backupTimeout = null;
            backupToCloud(currentBoardId);
        }
        generation++;
        retryDelay = 1000;
        encodedState = null;
        currentBoardId = null;
        renderedNotes = Object.create(null);
        storageStats = { ...storageStats, sizeBytes: 0, noteCount: 0, percent: 0, status: 'unknown',
            lastBackupOk: null, lastBackupError: '', lastBackupAt: null, lastMeasuredAt: null };
        notifyStatsListeners();
        if (unsubscribeFirestore) {
            unsubscribeFirestore();
            unsubscribeFirestore = null;
        }
        if (currentPersistence) {
            if (typeof currentPersistence.destroy === 'function') {
                currentPersistence.destroy();
            }
            currentPersistence = null;
        }
        if (currentDoc) currentDoc.destroy();
        currentDoc = null;
        yNotesMap = null;
        clearTimeout(backupTimeout);
        clearTimeout(statsRefreshTimer);
        lastNotifiedStatus = 'unknown';
        if (_renderRAF) {
            cancelAnimationFrame(_renderRAF);
            _renderRAF = null;
        }
    }

    function getNotesMap() { return yNotesMap; }
    function getY() { return Y; }

    return {
        init, cleanup, getNotesMap, getY,
        getStorageStats, refreshStorageStats, onStorageStatsChange,
        formatBytes, getStorageSummaryText,
        FIRESTORE_LIMIT_BYTES
    };
})();
