// ============================================
// Post It Admin Dashboard — 管理後台邏輯
// ============================================
(function () {
    'use strict';

    let db = null;
    let auth = null;
    let loadGeneration = 0;
    let allUsersData = []; // [{uid, name, email, photo, notes:[], noteCount, imageCount, lastActive}]
    let sortField = 'notes';
    let sortDir = 'desc';
    let totalBoardCount = 0; // 追蹤白板總數

    // ======== 初始化 ========
    function init() {
        // Firebase 初始化
        if (!PostIt.Firebase.init()) {
            console.error('[Admin] Firebase 初始化失敗');
            return;
        }

        db = PostIt.Firebase.getDb();
        auth = PostIt.Firebase.getAuth();

        // 登入按鈕
        document.getElementById('btn-admin-login').addEventListener('click', doLogin);
        document.getElementById('btn-admin-logout').addEventListener('click', doLogout);
        document.getElementById('btn-refresh').addEventListener('click', loadAllData);
        document.getElementById('btn-close-modal').addEventListener('click', closeModal);
        document.getElementById('btn-export-csv').addEventListener('click', exportCSV);
        document.querySelector('.modal-backdrop').addEventListener('click', closeModal);

        document.getElementById('users-tbody').addEventListener('click', event => {
            const btn = event.target.closest('button[data-uid]');
            if (btn?.classList.contains('btn-view')) openUserModal(btn.dataset.uid);
            if (btn?.classList.contains('btn-danger')) deleteAllNotes(btn.dataset.uid);
        });

        // 搜尋
        document.getElementById('search-user').addEventListener('input', renderUsersTable);

        // 排序
        document.querySelectorAll('th.sortable').forEach(th => {
            th.addEventListener('click', () => {
                const field = th.dataset.sort;
                if (sortField === field) {
                    sortDir = sortDir === 'asc' ? 'desc' : 'asc';
                } else {
                    sortField = field;
                    sortDir = 'desc';
                }
                updateSortIcons();
                renderUsersTable();
            });
        });

        // 監聽登入狀態
        auth.onAuthStateChanged(async user => {
            if (user) {
                await PostIt.AdminAccess.loadAdminEmails(db);

                if (auth.currentUser?.uid !== user.uid) return;
                if (PostIt.AdminAccess.isAdmin(user.email)) {
                    showAdminApp();
                    loadAllData();
                } else {
                    showAuthError('此帳號無管理員權限');
                    auth.signOut();
                }
            } else {
                showAuthScreen();
            }
        });
    }

    // ======== 登入 / 登出 ========
    async function doLogin() {
        try {
            const provider = new firebase.auth.GoogleAuthProvider();
            await auth.signInWithPopup(provider);
        } catch (err) {
            showAuthError('登入失敗：' + err.message);
        }
    }

    function doLogout() {
        auth.signOut();
    }

    function showAdminApp() {
        document.getElementById('auth-screen').classList.add('hidden');
        document.getElementById('admin-app').classList.remove('hidden');
    }

    function showAuthScreen() {
        loadGeneration++;
        allUsersData = [];
        closeModal();
        document.getElementById('auth-screen').classList.remove('hidden');
        document.getElementById('admin-app').classList.add('hidden');
    }

    function showAuthError(msg) {
        const el = document.getElementById('auth-error');
        el.textContent = msg;
        el.classList.remove('hidden');
    }

    // ======== 載入所有資料（支援多白板） ========
    async function loadAllData() {
        const generation = ++loadGeneration;
        const loadedUsers = [];
        let boardCount = 0;
        const tbody = document.getElementById('users-tbody');
        if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="loading-cell"><i class="fa-solid fa-spinner fa-spin"></i> 正在讀取使用者資料...</td></tr>';

        try {
            const usersMap = Object.create(null);
            
            // 1. 建立使用者基底資料
            const [usersSnap, boardsSnap] = await Promise.all([db.collection('users').get(), db.collection('boards').get()]);
            usersSnap.forEach(doc => {
                const data = doc.data();
                usersMap[doc.id] = {
                    uid: doc.id,
                    name: data.displayName || data.name || doc.id.substring(0, 8),
                    email: data.email || '',
                    photo: data.photoURL || data.photo || '',
                    notes: [],
                    noteCount: 0,
                    imageCount: 0,
                    urlCount: 0,
                    boardCount: 0,
                    boardNames: [],
                    lastActive: null,
                    dealRadarAuthorized: data.dealRadarAuthorized === true
                };
            });

            // 2. 讀取 V3 根目錄的所有白板 (跨帳號協作版)
            boardCount = boardsSnap.size;
            for (let i = 0; i < boardsSnap.docs.length; i++) {
                if (generation !== loadGeneration) return;
                const boardDoc = boardsSnap.docs[i];
                const boardData = boardDoc.data();
                const ownerId = boardData.ownerId;

                // 更新進度
                if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="loading-cell"><i class="fa-solid fa-spinner fa-spin"></i> 正在讀取白板 ${i + 1}/${boardsSnap.size}...</td></tr>`;
                
                // 如果找不到 owner，或者 owner 已經被刪除，就先跳過歸屬
                if (!ownerId || !usersMap[ownerId]) {
                    if (ownerId) {
                        usersMap[ownerId] = { uid: ownerId, name: ownerId, email: '', photo: '', notes: [], noteCount: 0, imageCount: 0, urlCount: 0, boardCount: 0, boardNames: [], lastActive: null };
                    } else {
                        continue; 
                    }
                }

                const user = usersMap[ownerId];
                user.boardCount++;

                // V3 Yjs 同步系統會把最新的時間戳寫在 board 文件的 yjs_updatedAt
                const boardUpdatedAt = asDate(boardData.yjs_updatedAt);

                user.boardNames.push({ id: boardDoc.id, name: boardData.name || '白板', icon: boardData.icon || '📋', yjsUpdatedAt: boardUpdatedAt });
                if (boardUpdatedAt && (!user.lastActive || boardUpdatedAt > user.lastActive)) user.lastActive = boardUpdatedAt;

                let notes;
                if (boardData.yjs_state) {
                    const { readNotes } = await import('./board_snapshot.mjs');
                    notes = readNotes(boardData.yjs_state);
                } else {
                    const legacy = await boardDoc.ref.collection('notes').get();
                    notes = legacy.docs.map(doc => ({ ...doc.data(), id: doc.id }));
                }
                for (const note of notes) {
                    user.notes.push({ ...note, boardId: boardDoc.id, boardName: boardData.name || '白板', isV3: true });
                    if (note.type === 'image' || note.imageUrl) user.imageCount++;
                    if (note.type === 'url') user.urlCount++;
                    const updatedAt = asDate(note.updatedAt);
                    if (updatedAt && (!user.lastActive || updatedAt > user.lastActive)) user.lastActive = updatedAt;
                }
            }

            // 3. 處理還沒遷移的 V2/V1 舊筆記 (降級相容)
            for (const uid in usersMap) {
                const user = usersMap[uid];
                
                // 如果已經有 V3 白板，代表已經被系統遷移過，不重複讀取舊資料以免數量膨脹三倍
                if (user.boardCount === 0) {
                    const userRef = db.collection('users').doc(uid);
                    
                    // 嘗試讀取 V2 boards
                    const oldBoardsSnap = await userRef.collection('boards').get();
                    if (!oldBoardsSnap.empty) {
                        user.boardCount = oldBoardsSnap.size;
                        boardCount += oldBoardsSnap.size;
                        for (const boardDoc of oldBoardsSnap.docs) {
                            const boardData = boardDoc.data();
                            user.boardNames.push({ id: boardDoc.id, name: boardData.name || '舊版白板', icon: boardData.icon || '📋' });
                            
                            const oldBoardNotesSnap = await userRef.collection('boards').doc(boardDoc.id).collection('notes').get();
                            oldBoardNotesSnap.forEach(noteDoc => {
                                const data = noteDoc.data();
                                user.notes.push({ ...data, id: noteDoc.id, boardId: boardDoc.id, boardName: boardData.name || '舊版白板', isV2: true, isV3: false });
                                if (data.type === 'image') user.imageCount++;
                                if (data.type === 'url') user.urlCount++;
                                const updatedAt = asDate(data.updatedAt);
                                if (updatedAt && (!user.lastActive || updatedAt > user.lastActive)) user.lastActive = updatedAt;
                            });
                        }
                    } else {
                        // 嘗試讀取 V1 postit_notes
                        const oldNotesSnap = await userRef.collection('postit_notes').get();
                        oldNotesSnap.forEach(noteDoc => {
                            const data = noteDoc.data();
                            user.notes.push({ ...data, id: noteDoc.id, boardId: 'legacy', boardName: 'V1舊版', isV1: true, isV2: false, isV3: false });
                            if (data.type === 'image') user.imageCount++;
                            if (data.type === 'url') user.urlCount++;
                            const updatedAt = asDate(data.updatedAt);
                            if (updatedAt && (!user.lastActive || updatedAt > user.lastActive)) user.lastActive = updatedAt;
                        });
                    }
                }
                
                user.noteCount = user.notes.length;
                loadedUsers.push(user);
            }


            if (generation !== loadGeneration) return;
            allUsersData = loadedUsers;
            totalBoardCount = boardCount;
            renderStats();
            renderUsersTable();
            renderActivityFeed();

        } catch (error) {
            if (generation !== loadGeneration) return;
            console.error('[Admin] 載入資料失敗:', error);
            if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="loading-cell" style="color:red">載入失敗：${escapeHtml(error.message)}</td></tr>`;
        }
    }



    // ======== 渲染統計 ========
    function renderStats() {
        const totalUsers = allUsersData.length;
        const totalNotes = allUsersData.reduce((sum, u) => sum + u.noteCount, 0);
        const totalImages = allUsersData.reduce((sum, u) => sum + u.imageCount, 0);
        const totalDocs = totalUsers + totalNotes + totalBoardCount; // users + notes + boards

        document.getElementById('stat-users').textContent = totalUsers;
        document.getElementById('stat-notes').textContent = totalNotes;
        document.getElementById('stat-images').textContent = totalImages;
        document.getElementById('stat-storage').textContent = totalDocs;
    }

    // ======== 更新排序箭頭 ========
    function updateSortIcons() {
        document.querySelectorAll('th.sortable').forEach(th => {
            const icon = th.querySelector('i');
            if (th.dataset.sort === sortField) {
                icon.className = sortDir === 'asc' ? 'fa-solid fa-sort-up' : 'fa-solid fa-sort-down';
                th.classList.add('active-sort');
            } else {
                icon.className = 'fa-solid fa-sort';
                th.classList.remove('active-sort');
            }
        });
    }

    // ======== 渲染使用者表格 ========
    function renderUsersTable() {
        const searchTerm = document.getElementById('search-user').value.toLowerCase();

        let filtered = allUsersData.filter(u => {
            return u.name.toLowerCase().includes(searchTerm)
                || u.email.toLowerCase().includes(searchTerm)
                || u.uid.toLowerCase().includes(searchTerm);
        });

        // 排序
        filtered.sort((a, b) => {
            let va, vb;
            switch (sortField) {
                case 'name': va = a.name; vb = b.name; break;
                case 'email': va = a.email; vb = b.email; break;
                case 'notes': va = a.noteCount; vb = b.noteCount; break;
                case 'images': va = a.imageCount; vb = b.imageCount; break;
                case 'lastActive':
                    va = a.lastActive ? a.lastActive.getTime() : 0;
                    vb = b.lastActive ? b.lastActive.getTime() : 0;
                    break;
                default: va = a.noteCount; vb = b.noteCount;
            }
            if (typeof va === 'string') {
                return sortDir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
            }
            return sortDir === 'asc' ? va - vb : vb - va;
        });

        const tbody = document.getElementById('users-tbody');

        if (filtered.length === 0) {
            tbody.innerHTML = '<tr><td colspan="8" class="loading-cell">沒有找到使用者</td></tr>';
            return;
        }

        tbody.innerHTML = filtered.map(user => `
            <tr>
                <td>
                    ${user.photo
                        ? `<img src="${escapeHtml(user.photo)}" class="user-avatar-small" alt="">`
                        : '<i class="fa-solid fa-user-circle" style="font-size:36px;color:var(--admin-text-dim)"></i>'}
                </td>
                <td><strong>${escapeHtml(user.name)}</strong>${user.dealRadarAuthorized ? ' <span style="display:inline-block;font-size:11px;padding:1px 6px;border-radius:4px;background:rgba(0,184,148,0.15);color:#00b894;vertical-align:middle;margin-left:4px;">✓ 雷達</span>' : ''}</td>
                <td style="color:var(--admin-text-dim)">${escapeHtml(user.email || user.uid.substring(0, 12) + '...')}</td>
                <td><span class="badge badge-notes">${user.noteCount}</span></td>
                <td><span class="badge badge-images">${user.imageCount}</span></td>
                <td><span class="badge" style="background:rgba(155,89,182,0.15);color:#9b59b6">${user.boardCount || 0}</span></td>
                <td style="color:var(--admin-text-dim);font-size:13px">${user.lastActive ? formatTime(user.lastActive) : '—'}</td>
                <td>
                    <button class="btn-view" data-uid="${escapeHtml(user.uid)}">
                        <i class="fa-solid fa-eye"></i> 查看
                    </button>
                    <button class="btn-danger" data-uid="${escapeHtml(user.uid)}" title="刪除所有貼紙">
                        <i class="fa-solid fa-trash"></i>
                    </button>
                </td>
            </tr>
        `).join('');
    }

    // ======== 渲染活動動態 ========
    function renderActivityFeed() {
        const allActivities = [];

        allUsersData.forEach(user => {
            // Board 級別活動（V3 Yjs 同步，這才是真實的最近活動）
            if (user.boardNames) {
                user.boardNames.forEach(board => {
                    if (board.yjsUpdatedAt) {
                        allActivities.push({
                            type: 'board',
                            time: board.yjsUpdatedAt,
                            userName: user.name,
                            userPhoto: user.photo,
                            boardName: board.name,
                            boardIcon: board.icon
                        });
                    }
                });
            }

            // Note 級別活動（舊版 V1/V2 或遷移前的 V3）
            user.notes.forEach(note => {
                const t = asDate(note.updatedAt);
                if (t) {
                    allActivities.push({
                        type: 'note',
                        time: t,
                        userName: user.name,
                        userPhoto: user.photo,
                        noteType: note.type,
                        content: note.content
                    });
                }
            });
        });

        // 按時間排序（最新在前）
        allActivities.sort((a, b) => b.time.getTime() - a.time.getTime());

        const feed = document.getElementById('activity-feed');
        const recent = allActivities.slice(0, 20);

        if (recent.length === 0) {
            feed.innerHTML = '<div class="loading-cell">沒有活動紀錄</div>';
            return;
        }

        feed.innerHTML = recent.map(item => {
            let icon, actionText, preview;
            if (item.type === 'board') {
                icon = escapeHtml(item.boardIcon || '📋');
                actionText = `更新了白板「${escapeHtml(item.boardName)}」`;
                preview = '';
            } else {
                icon = item.noteType === 'image' ? '🖼️' : item.noteType === 'url' ? '🔗' : '📝';
                actionText = '更新了貼紙';
                preview = item.noteType === 'image' ? '[圖片]' : (item.content || '').substring(0, 60);
            }

            return `
                <div class="activity-item">
                    ${item.userPhoto
                        ? `<img src="${escapeHtml(item.userPhoto)}" class="activity-avatar" alt="">`
                        : '<i class="fa-solid fa-user-circle activity-avatar" style="font-size:32px;color:var(--admin-text-dim)"></i>'}
                    <div>
                        <div class="activity-text">
                            <strong>${escapeHtml(item.userName)}</strong>
                            <span class="activity-action"> ${icon} ${actionText}</span>
                        </div>
                        <div class="activity-time">${formatTime(item.time)}</div>
                        ${preview ? `<div class="activity-preview">${escapeHtml(preview)}</div>` : ''}
                    </div>
                </div>
            `;
        }).join('');
    }

    // ======== 使用者詳情 Modal ========
    function openUserModal(uid) {
        const user = allUsersData.find(u => u.uid === uid);
        if (!user) return;

        document.getElementById('modal-avatar').src = user.photo || '';
        document.getElementById('modal-name').textContent = user.name;
        document.getElementById('modal-email').textContent = user.email || user.uid;

        document.getElementById('modal-note-count').textContent = `📝 ${user.noteCount} 張貼紙`;
        document.getElementById('modal-note-count').style.cssText = 'background:rgba(0,184,148,0.15);color:#00b894';
        document.getElementById('modal-image-count').textContent = `🖼️ ${user.imageCount} 張圖片`;
        document.getElementById('modal-image-count').style.cssText = 'background:rgba(9,132,227,0.15);color:#0984e3';
        document.getElementById('modal-url-count').textContent = `🔗 ${user.urlCount} 個連結`;
        document.getElementById('modal-url-count').style.cssText = 'background:rgba(253,203,110,0.15);color:#f39c12';

        // 渲染貼紙
        const grid = document.getElementById('modal-notes');
        grid.innerHTML = user.notes.map((note, index) => {
            const time = asDate(note.createdAt);
            const typeBadge = note.type === 'image' ? '圖片' : note.type === 'url' ? '連結' : '文字';

            let contentHtml = '';
            if (note.imageUrl || (note.type === 'image' && note.content)) {
                contentHtml = `<img src="${escapeHtml(note.imageUrl || note.content)}" alt="圖片">`;
            } else if (note.type === 'url' && /^https?:\/\//i.test(note.content)) {
                contentHtml = `<a href="${escapeHtml(note.content)}" target="_blank">${escapeHtml(note.content)}</a>`;
            } else {
                contentHtml = escapeHtml(note.content || '').replace(/\n/g, '<br>');
            }

            return `
                <div class="mini-note" style="background:${CSS.supports('color', note.color) ? escapeHtml(note.color) : '#FFF176'}">
                    <button class="mini-note-delete" data-index="${index}" title="刪除">
                        <i class="fa-solid fa-trash"></i>
                    </button>
                    <span class="note-type-badge">${typeBadge}</span>
                    ${contentHtml}
                    <span class="note-time">${time ? formatTimeShort(time) : ''}</span>
                </div>
            `;
        }).join('');

        grid.onclick = event => {
            const btn = event.target.closest('.mini-note-delete');
            if (!btn) return;
            const note = user.notes[Number(btn.dataset.index)];
            if (note) deleteNote(uid, note.id, note.boardId, note.isV3, note.isV2);
        };

        if (user.notes.length === 0) {
            grid.innerHTML = '<p style="color:var(--admin-text-dim);text-align:center;padding:40px;">此使用者沒有貼紙</p>';
        }

        document.getElementById('user-modal').classList.remove('hidden');

        // 好物雷達授權 Toggle
        const radarAuthCheckbox = document.getElementById('modal-deal-radar-auth');
        const radarSlider = document.getElementById('modal-radar-slider');
        if (radarAuthCheckbox) {
            radarAuthCheckbox.checked = user.dealRadarAuthorized;
            updateRadarSliderStyle(radarSlider, user.dealRadarAuthorized);

            // 移除舊的事件監聽器，用新的取代
            const newCheckbox = radarAuthCheckbox.cloneNode(true);
            radarAuthCheckbox.parentNode.replaceChild(newCheckbox, radarAuthCheckbox);
            newCheckbox.addEventListener('change', async () => {
                const isChecked = newCheckbox.checked;
                try {
                    await db.collection('users').doc(uid).set({ dealRadarAuthorized: isChecked }, { merge: true });
                    user.dealRadarAuthorized = isChecked;
                    updateRadarSliderStyle(radarSlider, isChecked);
                    renderUsersTable();
                    const statusText = isChecked ? '✅ 已授權' : '❌ 已撤銷授權';
                    console.log(`[Admin] 好物雷達授權: ${user.name} → ${statusText}`);
                } catch (err) {
                    alert('授權變更失敗：' + err.message);
                    newCheckbox.checked = !isChecked; // 回復
                }
            });
        }
    }

    function closeModal() {
        document.getElementById('user-modal').classList.add('hidden');
    }

    // ======== Toggle 滑動開關視覺樣式 ========
    function updateRadarSliderStyle(slider, isOn) {
        if (!slider) return;
        slider.style.backgroundColor = isOn ? '#00b894' : '#ccc';
        // 圓點用 ::before 的替代方案（純 JS 動態控制）
        slider.innerHTML = `<span style="position:absolute;height:18px;width:18px;left:${isOn ? '22px' : '3px'};bottom:3px;background:white;transition:.3s;border-radius:50%;box-shadow:0 1px 3px rgba(0,0,0,0.2);"></span>`;
    }

    // ======== 刪除操作（支援多白板路徑） ========
    async function deleteBoardNotes(uid, boardId, ids) {
        const ref = db.collection('boards').doc(boardId);
        const { editNotes } = await import('./board_snapshot.mjs');
        await editNotes(db, ref, (tx, notes, board) => {
            if (board.ownerId !== uid) throw new Error('白板擁有者已變更，請重新整理');
            let changed = false;
            for (const id of ids) {
                if (notes.has(id)) { notes.delete(id); changed = true; }
                tx.delete(ref.collection('notes').doc(id));
            }
            return changed;
        });
    }

    async function deleteNote(uid, noteId, boardId, isV3 = false, isV2 = false) {
        if (!confirm('確定要刪除這張貼紙嗎？')) return;

        try {
            if (isV3) {
                await deleteBoardNotes(uid, boardId, [noteId]);
            } else if (isV2) {
                await db.collection('users').doc(uid).collection('boards').doc(boardId).collection('notes').doc(noteId).delete();
            } else {
                await db.collection('users').doc(uid).collection('postit_notes').doc(noteId).delete();
            }
            await loadAllData();
            openUserModal(uid);
        } catch (err) {
            alert('刪除失敗：' + err.message);
        }
    }

    async function deleteAllNotes(uid) {
        const user = allUsersData.find(u => u.uid === uid);
        if (!user) return;
        if (!confirm(`確定要刪除 ${user.name} 的所有 ${user.noteCount} 張貼紙嗎？此操作無法還原！`)) return;

        try {
            // Firestore batch 上限 500 筆，分批處理
            const BATCH_LIMIT = 450;
            const groups = new Map();
            const refs = [];
            const userRef = db.collection('users').doc(uid);
            for (const note of user.notes) {
                if (note.isV3) {
                    if (!groups.has(note.boardId)) groups.set(note.boardId, []);
                    groups.get(note.boardId).push(note.id);
                } else {
                    const collection = note.isV2 ? userRef.collection('boards').doc(note.boardId).collection('notes') : userRef.collection('postit_notes');
                    refs.push(collection.doc(note.id));
                }
            }
            for (const [boardId, ids] of groups) {
                for (let i = 0; i < ids.length; i += BATCH_LIMIT) {
                    await deleteBoardNotes(uid, boardId, ids.slice(i, i + BATCH_LIMIT));
                }
            }

            for (let i = 0; i < refs.length; i += BATCH_LIMIT) {
                const batch = db.batch();
                const chunk = refs.slice(i, i + BATCH_LIMIT);
                chunk.forEach(ref => batch.delete(ref));
                await batch.commit();
            }
            await loadAllData();
        } catch (err) {
            alert('刪除失敗：' + err.message);
        }
    }

    // ======== 匯出 CSV ========
    function exportCSV() {
        if (allUsersData.length === 0) return;

        const headers = ['名稱', 'Email', 'UID', '貼紙數', '圖片數', '連結數', '最近活動'];
        const rows = allUsersData.map(u => [
            u.name,
            u.email,
            u.uid,
            u.noteCount,
            u.imageCount,
            u.urlCount,
            u.lastActive ? u.lastActive.toISOString() : ''
        ]);

        const csvContent = '\uFEFF' + [headers, ...rows].map(row =>
            row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')
        ).join('\n');

        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `post-it-users-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    }

    // ======== 工具函式 ========
    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function asDate(value) {
        if (value == null) return null;
        const date = value.toDate ? value.toDate() : new Date(value.seconds != null ? value.seconds * 1000 : value);
        return Number.isFinite(date.getTime()) ? date : null;
    }

    function formatTime(date) {
        const now = new Date();
        const diff = now - date;
        const mins = Math.floor(diff / 60000);
        const hours = Math.floor(diff / 3600000);
        const days = Math.floor(diff / 86400000);
        const weeks = Math.floor(days / 7);
        const months = Math.floor(days / 30);

        if (mins < 1) return '剛剛';
        if (mins < 60) return `${mins} 分鐘前`;
        if (hours < 24) return `${hours} 小時前`;
        if (days < 7) return `${days} 天前`;
        if (days < 30) return `${weeks} 週前`;
        if (months < 12) return `${months} 個月前`;
        return date.toLocaleDateString('zh-TW');
    }

    function formatTimeShort(date) {
        const m = date.getMonth() + 1;
        const d = date.getDate();
        return `${m}/${d}`;
    }

    // ======== DOM Ready ========
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // 暴露到全域供 onclick 使用
    window.AdminApp = {
        openUserModal,
        deleteNote,
        deleteAllNotes
    };
})();
