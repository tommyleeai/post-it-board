import * as Y from './vendor/sync-13.6.14-9.0.12.mjs';

export function readNotes(blob) {
    const doc = new Y.Doc();
    try {
        Y.applyUpdate(doc, blob.toUint8Array());
        return Array.from(doc.getMap('notes'), ([id, note]) => ({ ...note.toJSON(), id }));
    } finally { doc.destroy(); }
}

// Firestore retries this callback on conflicts. Each attempt starts from the latest board.
export async function editNotes(db, ref, edit, localDoc = null) {
    const local = localDoc && Y.encodeStateAsUpdate(localDoc);
    const result = await db.runTransaction(async tx => {
        const board = await tx.get(ref);
        if (!board.exists) throw new Error('找不到白板');
        const doc = new Y.Doc();
        try {
            const cloud = board.data().yjs_state;
            if (cloud) Y.applyUpdate(doc, cloud.toUint8Array());
            if (local) Y.applyUpdate(doc, local);
            const value = await edit(tx, doc.getMap('notes'), board.data());
            if (!value) return null;
            const bytes = Y.encodeStateAsUpdate(doc);
            if (bytes.byteLength >= 1048576) throw new Error('白板備份超過 1 MB');
            tx.update(ref, {
                yjs_state: firebase.firestore.Blob.fromUint8Array(bytes),
                yjs_updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            return { bytes, value };
        } finally { doc.destroy(); }
    });
    if (result && localDoc && localDoc === PostIt.YjsSync.getNotesMap()?.doc) Y.applyUpdate(localDoc, result.bytes, 'remote');
    return result?.value;
}
