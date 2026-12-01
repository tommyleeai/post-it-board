// ============================================
// 白板主控制器 — 整合所有模組
// ============================================
PostIt.Board = (function () {
    'use strict';

    let pendingAutoFocusId = null; // 雙擊新增後，等卡片渲染完自動聚焦用

    let boardEl = null;
    let toastTimer = null;
    let unsubscribeStorageStats = null;

    // ======== 初始化 ========
    function init() {
        if (window.updateLoader) window.updateLoader(30, '驗證登入狀態...');
        // 初始化 Firebase
        if (!PostIt.Firebase.init()) {
            window.updateLoader?.(100, '系統初始化失敗');
            showToast('系統初始化失敗，請重新整理後再試', 'error');
            return;
        }

        boardEl = document.getElementById('whiteboard');

        // 初始化拖曳引擎
        PostIt.Drag.init();

        // 初始化印章系統
        if (typeof PostIt.Stamp !== 'undefined') PostIt.Stamp.init();

        // 初始化圖釘連線系統
        if (typeof PostIt.Connect !== 'undefined') PostIt.Connect.init();

        // 初始化群組系統
        if (typeof PostIt.Group !== 'undefined') PostIt.Group.init();

        // 初始化股價監控引擎
        if (typeof PostIt.StockAlert !== 'undefined') PostIt.StockAlert.init();

        // 初始化登入模組
        PostIt.Auth.init(onAuthStateChanged);

        // 綁定 UI 事件
        bindUIEvents();
    }

    // ======== 登入狀態變化 ========
    async function onAuthStateChanged(user) {
        if (window.updateLoader) window.updateLoader(50, '讀取使用者設定...');
        const loginScreen = document.getElementById('login-screen');
        const app = document.getElementById('app');

        if (user) {
            // 已登入 → 顯示白板
            loginScreen.classList.add('hidden');
            app.classList.remove('hidden');

            // 更新使用者資訊
            document.getElementById('user-avatar').src = user.photoURL || '';
            document.getElementById('user-name').textContent = user.displayName || user.email;

            // 載入帳號設定
            await PostIt.Settings.load();
            if (PostIt.Auth.getUser() !== user) return;

            // 套用白板背景
            const bgUrl = PostIt.Settings.getAccountSettings().boardBgImage;
            console.log('[Board] ⏱ Settings loaded, boardBgImage =', bgUrl ? bgUrl.substring(0, 80) + '...' : '(空/無)');
            applyBoardBgImage(bgUrl);

            // 初始化多白板系統
            if (typeof PostIt.BoardModel !== 'undefined') {
                await PostIt.BoardModel.ensureDefault();
                if (PostIt.Auth.getUser() !== user) return;
                PostIt.BoardModel.onSwitch(onBoardSwitch);
                PostIt.BoardModel.subscribe(renderSidebar);

                // 處理邀請連結
                const urlParams = new URLSearchParams(window.location.search);
                const joinBoardId = urlParams.get('join_board');
                if (joinBoardId) {
                    const success = await PostIt.BoardModel.joinBoard(joinBoardId);
                    if (success) {
                        const newUrl = window.location.protocol + "//" + window.location.host + window.location.pathname;
                        window.history.replaceState({path: newUrl}, '', newUrl);
                    }
                }
            }

            // 訂閱筆記
            if (window.updateLoader) window.updateLoader(70, '連接即時協作引擎...');
            if (PostIt.Auth.getUser() !== user) return;
            PostIt.DealNotifier?.start();
            initCloudStorageIndicator();




            console.log('[Board] 使用者已登入:', user.displayName);
        } else {
            // 已登出 → 顯示登入畫面
            if (window.updateLoader) window.updateLoader(100, '請先登入系統');
            loginScreen.classList.remove('hidden');
            app.classList.add('hidden');

            // 清除白板與全域鬧鐘
            if(typeof PostIt.Alarm !== 'undefined') PostIt.Alarm.cleanup();
            PostIt.BoardModel.cleanup();
            PostIt.Connect.stop();
            PostIt.DealNotifier?.stop();
            PostIt.RobotaxiCard?.stop();
            PostIt.StockAlert?.cleanup();
            cleanupCloudStorageIndicator();
            PostIt.Note.cleanup();
            clearBoard();

            console.log('[Board] 使用者已登出');
        }
    }

    // ======== 綁定 UI 事件 ========
    function bindUIEvents() {
        // 全域攔截右鍵選單，避免干擾自訂選單（例外：可編輯元素仍保留原生右鍵功能，方便複製貼上）
        document.addEventListener('contextmenu', (e) => {
            if (e.target.closest('input, textarea, [contenteditable="true"]')) {
                return;
            }
            e.preventDefault();
        });

        // FAB 新增貼紙
        const fabAdd = document.getElementById('fab-add');
        fabAdd.addEventListener('click', async () => {
            if (PostIt.Note.getCount() >= 50) {
                showToast('已達 50 張貼紙上限！', 'error');
                return;
            }
            await PostIt.Note.create();
        });

        const robotaxiButton = document.getElementById('btn-robotaxi-card');
        if (robotaxiButton) {
            robotaxiButton.addEventListener('click', () => {
                if (typeof PostIt.RobotaxiCard !== 'undefined') PostIt.RobotaxiCard.createCard();
            });
        }

        // 設定面板關閉
        document.getElementById('btn-close-settings').addEventListener('click', closeSettings);
        document.getElementById('settings-overlay').addEventListener('click', closeSettings);

        // 顏色選擇
        document.querySelectorAll('#color-picker .color-swatch').forEach((swatch) => {
            swatch.addEventListener('click', () => {
                const color = swatch.dataset.color;
                const noteId = PostIt.Note.getActiveNoteId();
                if (noteId) {
                    PostIt.Note.updateColor(noteId, color);
                    // 更新 UI active 狀態
                    document.querySelectorAll('#color-picker .color-swatch').forEach(s => s.classList.remove('active'));
                    swatch.classList.add('active');
                }
            });
        });

        // 圖片上傳
        const btnUpload = document.getElementById('btn-upload-image');
        const fileInput = document.getElementById('file-input');

        btnUpload.addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', async (e) => {
            const file = e.target.files[0];
            if (!file) return;
            const noteId = PostIt.Note.getActiveNoteId();
            if (noteId) {
                await PostIt.Note.uploadImage(noteId, file);
                closeSettings();
            }
            fileInput.value = '';
        });

        // 蓋章完成歸檔
        document.getElementById('btn-stamp-complete').addEventListener('click', async () => {
            const noteId = PostIt.Note.getActiveNoteId();
            if (!noteId) return;

            const noteEl = document.querySelector(`[data-note-id="${noteId}"]`);
            if (!noteEl) return;

            closeSettings();

            // 建立印章 DOM
            const overlay = document.createElement('div');
            overlay.className = 'note-stamp-overlay';
            const stamp = document.createElement('div');
            stamp.className = 'note-stamp';
            stamp.textContent = '已完成';
            overlay.appendChild(stamp);
            noteEl.appendChild(overlay);

            // 觸發蓋章動畫
            requestAnimationFrame(() => {
                stamp.classList.add('stamping');
            });

            // 等動畫完成再漸灰
            await new Promise(r => setTimeout(r, 600));
            noteEl.classList.add('stamped-archiving');

            // 等灰階效果完成再歸檔
            await new Promise(r => setTimeout(r, 1800));
            if (!noteEl.isConnected) return;
            const archiveId = await PostIt.Note.archive(noteId);
            
            if (archiveId) {
                showToast('已完成！貼紙已歸檔 ✅', 'success', {
                    label: '復原',
                    onClick: async () => {
                        if (await PostIt.Note.unarchive(archiveId)) showToast('已復原歸檔貼紙', 'info');
                    }
                });
            } else {
                overlay.remove();
                noteEl.classList.remove('stamped-archiving');
            }
        });

        // 彩色流光效果開關
        document.getElementById('btn-rainbow').addEventListener('click', () => {
            const noteId = PostIt.Note.getActiveNoteId();
            if (!noteId) return;
            const note = PostIt.Note.getNote(noteId);
            const newVal = !(note && note.rainbow);
            PostIt.Note.updateStyle(noteId, { rainbow: newVal });
            // 即時更新按鈕狀態
            document.getElementById('btn-rainbow').classList.toggle('active', newVal);
        });

        // 刪除貼紙
        document.getElementById('btn-delete-note').addEventListener('click', async () => {

            const noteId = PostIt.Note.getActiveNoteId();
            if (noteId) {
                // 播放離開動畫
                const noteEl = document.querySelector(`[data-note-id="${noteId}"]`);
                if (noteEl) {
                    noteEl.classList.add('leaving');
                    await new Promise(r => setTimeout(r, 300));
                }
                await PostIt.Note.remove(noteId);
                closeSettings();
            }
        });

        // 白板雙擊 — 快速新增貼紙
        boardEl.addEventListener('dblclick', async (e) => {
            // 如果點擊的是貼紙本身，不處理（由貼紙的雙擊編輯處理）
            if (e.target.closest('.sticky-note')) return;

            if (PostIt.Note.getCount() >= 50) {
                showToast('已達 50 張貼紙上限！', 'error');
                return;
            }

            const boardRect = boardEl.getBoundingClientRect();
            const xPercent = ((e.clientX - boardRect.left) / boardRect.width) * 100;
            const yPercent = ((e.clientY - boardRect.top) / boardRect.height) * 100;

            // 直接在點擊位置建立新貼紙（覆寫隨機位置）
            const noteId = await PostIt.Note.create();
            if (noteId) {
                // 立即更新位置到點擊位置
                PostIt.Note.updatePosition(noteId, xPercent - 5, yPercent - 5, PostIt.Drag.getMaxZIndex() + 1);
                // 等 DOM 渲染完成後，直接抓元素並自動進入編輯模式
                // 不依賴 renderNotes 的 snapshot 時序，避免 race condition
                setTimeout(() => {
                    const newEl = document.querySelector(`.sticky-note[data-note-id="${noteId}"]`);
                    if (newEl) startEditing(newEl, noteId);
                }, 350);
            }
        });

        // ===== 全域 Ctrl+V 貼上圖片 =====
        document.addEventListener('paste', async (e) => {
            // 未登入或隱藏中不處理
            if (!PostIt.Auth.getUid()) return;

            // 從剪貼簿中抓圖片
            const items = e.clipboardData && e.clipboardData.items;
            if (!items) return;

            let imageFile = null;
            for (let i = 0; i < items.length; i++) {
                if (items[i].type.startsWith('image/')) {
                    imageFile = items[i].getAsFile();
                    break;
                }
            }

            // 沒有圖片，不攔截（讓文字正常貼上）
            if (!imageFile) return;

            e.preventDefault();

            // 判斷是否正在編輯某張貼紙
            const editingContent = document.querySelector('.note-content[contenteditable="true"]');
            if (editingContent) {
                // 情況 2：正在編輯中 → 圖片貼到該貼紙
                const noteEl = editingContent.closest('.sticky-note');
                const noteId = noteEl ? noteEl.dataset.noteId : null;
                if (noteId) {
                    // 結束編輯模式
                    editingContent.blur();
                    await PostIt.Note.uploadImage(noteId, imageFile);
                }
            } else {
                // 情況 1：不在任何貼紙中 → 自動建立新貼紙
                if (PostIt.Note.getCount() >= 50) {
                    showToast('已達 50 張貼紙上限！', 'error');
                    return;
                }
                const noteId = await PostIt.Note.create('', 'text');
                if (noteId) {
                    await PostIt.Note.uploadImage(noteId, imageFile);
                }
            }
        });

        // ===== 拖曳事件支援 (Drag & Drop) =====
        boardEl.addEventListener('dragover', (e) => {
            e.preventDefault();
            boardEl.classList.add('drag-over');
        });

        boardEl.addEventListener('dragleave', (e) => {
            e.preventDefault();
            boardEl.classList.remove('drag-over');
        });

        boardEl.addEventListener('drop', async (e) => {
            e.preventDefault();
            const sourceBoard = PostIt.YjsSync.getNotesMap();
            if (!sourceBoard) return;
            boardEl.classList.remove('drag-over');

            if (PostIt.Note.getCount() >= 50) {
                showToast('已達 50 張貼紙上限！', 'error');
                return;
            }

            const boardRect = boardEl.getBoundingClientRect();
            let xPercent = ((e.clientX - boardRect.left) / boardRect.width) * 100;
            let yPercent = ((e.clientY - boardRect.top) / boardRect.height) * 100;
            xPercent = Math.max(0, Math.min(xPercent, 95));
            yPercent = Math.max(0, Math.min(yPercent, 95));

            // 1. 優先處理圖片檔案拖曳 (從電腦資料夾拖拉進來)
            if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                let hasHandledFile = false;
                for (let i = 0; i < e.dataTransfer.files.length; i++) {
                    if (sourceBoard !== PostIt.YjsSync.getNotesMap()) return;
                    const file = e.dataTransfer.files[i];
                    if (file.type.startsWith('image/')) {
                        // 若有多張，稍微偏移以免完全重疊
                        const offsetX = Math.min(xPercent + (i * 2), 95);
                        const offsetY = Math.min(yPercent + (i * 2), 95);
                        const noteId = await PostIt.Note.create('', 'text', null, 'user', { x: offsetX, y: offsetY });
                        if (noteId) {
                            await PostIt.Note.uploadImage(noteId, file);
                        }
                        hasHandledFile = true;
                    }
                }
                if (hasHandledFile) return;
            }

            // 2. 處理網址或文字拖曳 (從其他分頁拖拉連結)
            const droppedUrl = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
            if (droppedUrl) {
                const text = droppedUrl.trim();
                if (text) {
                    const noteId = await PostIt.Note.create(text, PostIt.Note.detectType(text), null, 'user', { x: xPercent, y: yPercent });
                    if (noteId) {
                        // 智慧連結檢測，自動抓取 Microlink 預覽 (與 onBlur 邏輯一致)
                        const ytRegexForPreview = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})[^\s]*/i;
                        const generalUrlRegex = /(?:https?:\/\/)?(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}(?:\/[^\s]*)?/i;
                        const urlMatch = text.match(generalUrlRegex);
                        const isImageUrl = urlMatch ? urlMatch[0].match(/\.(?:jpg|jpeg|png|gif|webp|svg|bmp)(?:\?[^\s]*)?$/i) : false;

                        if (urlMatch && !ytRegexForPreview.test(urlMatch[0]) && !isImageUrl) {
                            let targetUrl = urlMatch[0];
                            if (!/^https?:\/\//i.test(targetUrl)) {
                                targetUrl = 'https://' + targetUrl;
                            }
                            if (window.PostIt.LinkPreview) {
                                window.PostIt.LinkPreview.fetchMetadata(targetUrl).then(meta => {
                                    if (sourceBoard !== PostIt.YjsSync.getNotesMap() || sourceBoard.get(noteId)?.get('content') !== text) return;
                                    if (meta) {
                                        meta.originalMatch = urlMatch[0];
                                        PostIt.Note.updateNote(noteId, { linkPreviewData: meta });
                                    } else {
                                        PostIt.Note.updateNote(noteId, { linkPreviewData: null });
                                    }
                                });
                            }
                        }
                    }
                }
            }
        });

        // ===== 自動排列按鈕 =====
        document.getElementById('btn-auto-sort').addEventListener('click', autoSort);

        // ===== 還原位置按鈕 =====
        document.getElementById('btn-restore-pos').addEventListener('click', restorePositions);

        // ===== 帳號控制台 =====
        bindAccountSettingsEvents();
        
        // ===== 歷史歸檔區 =====
        bindArchiveModalEvents();

        // ===== 單卡樣式設定 =====
        bindCardStyleEvents();

        // ===== 手機版側邊欄 =====
        const mobileToggle = document.getElementById('mobile-sidebar-toggle');
        const mobileOverlay = document.getElementById('mobile-sidebar-overlay');
        const boardSidebar = document.getElementById('board-sidebar');
        
        if (mobileToggle && mobileOverlay && boardSidebar) {
            mobileToggle.addEventListener('click', () => {
                boardSidebar.classList.toggle('mobile-open');
                mobileOverlay.classList.toggle('active');
            });
            mobileOverlay.addEventListener('click', () => {
                boardSidebar.classList.remove('mobile-open');
                mobileOverlay.classList.remove('active');
            });
        }
        
        // ===== 行動端 Tab 切換過濾 =====
        const mobileTabs = document.querySelectorAll('.mobile-tab-btn');
        mobileTabs.forEach(tab => {
            tab.addEventListener('click', () => {
                // 更新 active 狀態
                mobileTabs.forEach(t => t.classList.remove('active'));
                tab.classList.add('active');
                
                const filter = tab.dataset.tab; // 'all', 'text', 'image'
                const notes = document.querySelectorAll('.sticky-note');
                
                notes.forEach(noteEl => {
                    const hasImage = !!noteEl.querySelector('.note-content img');
                    const isSystem = noteEl.classList.contains('ai-system-note');
                    
                    if (filter === 'all' || isSystem) {
                        noteEl.style.display = 'block';
                    } else if (filter === 'image') {
                        noteEl.style.display = hasImage ? 'block' : 'none';
                    } else if (filter === 'text') {
                        noteEl.style.display = !hasImage ? 'block' : 'none';
                    }
                });
            });
        });

        // ===== 行動端 FAB 觸控防護 =====
        const stampWrapper = document.querySelector('.stamp-wrapper');
        const fabStamp = document.getElementById('fab-stamp');
        if (fabStamp && stampWrapper) {
            fabStamp.addEventListener('click', (e) => {
                if (window.innerWidth <= 768) {
                    e.stopPropagation(); // 阻止冒泡以免立刻觸發 document 的 click 事件而關閉
                    stampWrapper.classList.toggle('mobile-open');
                }
            });
            // 點擊畫面其他地方自動收起印章選單
            document.addEventListener('click', (e) => {
                if (window.innerWidth <= 768 && !stampWrapper.contains(e.target)) {
                    stampWrapper.classList.remove('mobile-open');
                }
            });
        }
        
        // ===== 燈箱 Lightbox =====
        const lightbox = document.getElementById('lightbox-overlay');
        const btnCloseLightbox = document.getElementById('btn-close-lightbox');
        const lightboxImg = document.getElementById('lightbox-image');
        const contextMenu = document.getElementById('lightbox-context-menu');
        const btnCopyImg = document.getElementById('btn-copy-lightbox-image');

        if (lightbox && btnCloseLightbox && lightboxImg && contextMenu) {
            btnCloseLightbox.addEventListener('click', closeLightbox);
            
            // 點擊燈箱任意處或圖片本身時關閉（但要排除右鍵選單的點擊）
            lightbox.addEventListener('click', (e) => {
                if (!e.target.closest('#lightbox-context-menu')) {
                    closeLightbox();
                }
            });

            // 確保每次顯示前先隱藏選單
            // 右鍵直接複製圖片（不再顯示選單）
            lightboxImg.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const position = { x: e.clientX, y: e.clientY };
                copyImageToClipboard(lightboxImg.src, position);
            });
        }
    }

    // ======== 自動排列 ========
    let savedPositions = null; // 儲存排列前的原始位置

    function autoSort() {
        const notes = PostIt.Note.getCache();
        const allIds = Object.keys(notes);
        if (allIds.length === 0) {
            showToast('白板上沒有貼紙', 'error');
            return;
        }

        // 1. 過濾出真正需要排列的卡片：獨立卡片或群組的首張卡片 (沒有 groupId)
        const topLevelIds = allIds.filter(id => !notes[id].groupId);
        if (topLevelIds.length === 0) {
            showToast('沒有獨立的貼紙可供排列', 'info');
            return;
        }

        // 記住原始位置（只在第一次排列時儲存，避免重複排列覆蓋原始位置）
        if (!savedPositions) {
            savedPositions = {};
            topLevelIds.forEach(id => {
                const note = notes[id];
                savedPositions[id] = { x: note.x, y: note.y, zIndex: note.zIndex, rotation: note.rotation };
            });
        }

        const boardRect = boardEl.getBoundingClientRect();

        // 2. 瀑布流網格參數
        const padding = 40; // 邊緣保留空間
        const gap = 20;     // 卡片間距 px
        const noteW = 340;  // 基準貼紙寬度 px

        const availW = boardRect.width - padding * 2;
        const cols = Math.max(1, Math.floor((availW + gap) / (noteW + gap)));
        
        // 計算置中偏移量 (讓整個網格在畫面中居中)
        const gridTotalWidth = cols * noteW + (cols - 1) * gap;
        const offsetX = Math.max(padding, (boardRect.width - gridTotalWidth) / 2);

        // 準備追蹤每一行當前的高度的陣列，初始高度為 padding (Y座標起點)
        const colHeights = new Array(cols).fill(padding);

        // 3. 按建立時間排序
        const sortedIds = topLevelIds.sort((a, b) => {
            const ta = notes[a].createdAt ? (notes[a].createdAt.seconds || 0) : 0;
            const tb = notes[b].createdAt ? (notes[b].createdAt.seconds || 0) : 0;
            return ta - tb;
        });

        // 4. 計算並套用瀑布流位置
        sortedIds.forEach((id, i) => {
            const noteEl = document.querySelector(`[data-note-id="${id}"]`);
            if (!noteEl) return;

            // 尋找目前最短的那一行
            let minCol = 0;
            let minHeight = colHeights[0];
            for (let c = 1; c < cols; c++) {
                if (colHeights[c] < minHeight) {
                    minHeight = colHeights[c];
                    minCol = c;
                }
            }

            // 精確測量這張卡片的真實高度 (如果剛好 display:none 測不到就給個預設 300)
            const actualH = noteEl.offsetHeight || 300;

            const xPx = offsetX + minCol * (noteW + gap);
            const yPx = colHeights[minCol];

            // 更新該行的高度
            colHeights[minCol] += actualH + gap;

            const xPercent = (xPx / boardRect.width) * 100;
            const yPercent = (yPx / boardRect.height) * 100;

            // 更新 Firestore（rotation 歸零讓排列更整齊）
            PostIt.Note.updatePosition(id, xPercent, yPercent, i + 1);

            // 動畫移動 DOM
            noteEl.style.transition = 'left 0.5s cubic-bezier(0.4, 0, 0.2, 1), top 0.5s cubic-bezier(0.4, 0, 0.2, 1), transform 0.5s ease';
            noteEl.style.left = xPx + 'px';
            noteEl.style.top = yPx + 'px';
            noteEl.style.transform = 'rotate(0deg)';
            noteEl.style.zIndex = i + 1;

            // 動畫結束後移除 transition
            setTimeout(() => {
                noteEl.style.transition = '';
            }, 550);
        });

        // 顯示還原按鈕
        document.getElementById('btn-restore-pos').classList.remove('hidden');
        showToast('已自動排列 ✨');
    }

    // ======== 還原位置 ========
    function restorePositions() {
        if (!savedPositions) {
            showToast('沒有可還原的位置', 'error');
            return;
        }

        const boardRect = boardEl.getBoundingClientRect();

        Object.entries(savedPositions).forEach(([id, pos]) => {
            // 更新 Firestore
            PostIt.Note.updatePosition(id, pos.x, pos.y, pos.zIndex || 1);

            // 動畫移動 DOM
            const noteEl = document.querySelector(`[data-note-id="${id}"]`);
            if (noteEl) {
                const xPx = (pos.x / 100) * boardRect.width;
                const yPx = (pos.y / 100) * boardRect.height;
                const rotation = pos.rotation || 0;

                noteEl.style.transition = 'left 0.5s cubic-bezier(0.4, 0, 0.2, 1), top 0.5s cubic-bezier(0.4, 0, 0.2, 1), transform 0.5s ease';
                noteEl.style.left = xPx + 'px';
                noteEl.style.top = yPx + 'px';
                noteEl.style.transform = `rotate(${rotation}deg)`;
                noteEl.style.zIndex = pos.zIndex || 1;

                setTimeout(() => {
                    noteEl.style.transition = '';
                }, 550);
            }
        });

        // 清除儲存 & 隱藏還原按鈕
        savedPositions = null;
        document.getElementById('btn-restore-pos').classList.add('hidden');
        showToast('已還原位置 ↩️');
    }

    // ======== 渲染在線使用者 ========
    function renderOnlineUsers(users) {
        const container = document.getElementById('online-users-container');
        if (!container) return;
        
        container.innerHTML = '';
        
        // 渲染大頭貼
        users.forEach(user => {
            const img = document.createElement('img');
            img.className = 'online-avatar';
            img.src = user.photoURL || 'https://ui-avatars.com/api/?name=User';
            img.title = user.name || '使用者';
            container.appendChild(img);
        });

        // 更新側邊欄目前白板的在線狀態燈號 (如果有多人，就亮起目前白板的綠燈)
        const activeBoardId = PostIt.BoardModel.getActive();
        const activeItem = document.querySelector(`.sidebar-board-item[data-board-id="${activeBoardId}"]`);
        if (activeItem) {
            const indicator = activeItem.querySelector('.online-indicator');
            if (indicator) {
                indicator.style.display = users.length > 1 ? 'block' : 'none';
            }
        }
    }

    // ======== 跨裝置座標降級策略 ========
    // 優先讀取當前裝置模式的座標，若不存在則嘗試其他模式，最後降級到 root note
    // 解決：Tab A (desktop) 寫入座標後，Tab B (mobile/DevTools模擬) 讀不到而跳 (0,0)
    function _getLayoutData(note, currentMode) {
        if (note.layouts) {
            // 1. 優先：當前模式
            if (note.layouts[currentMode] && !isNaN(parseFloat(note.layouts[currentMode].x))) {
                return note.layouts[currentMode];
            }
            // 2. 降級：任何有 x 座標的模式
            for (const mode of ['desktop', 'mobile', 'tablet']) {
                if (mode !== currentMode && note.layouts[mode] && !isNaN(parseFloat(note.layouts[mode].x))) {
                    return note.layouts[mode];
                }
            }
        }
        // 3. 最終降級：root note（舊版相容）
        return note;
    }

    // ======== 渲染貼紙 ========
    let _isFirstRender = true;
    let lastRenderedBoard = null;
    const pendingRemovals = new WeakMap();
    function renderNotes(notes, changed) {
        const board = PostIt.YjsSync.getNotesMap();
        if (lastRenderedBoard !== board) {
            lastRenderedBoard = board;
            PostIt.Changelog?.init();
        }
        PostIt.RobotaxiCard?.onBoardUpdate(notes);
        if (_isFirstRender) {
            _isFirstRender = false;
            if (window.updateLoader) window.updateLoader(100, '畫面繪製中...');
        }
        const remaining = new Map(Array.from(boardEl.querySelectorAll('.sticky-note'), el => [el.dataset.noteId, el]));
        const fragment = document.createDocumentFragment();
        const newElements = [];

        // 更新或新增
        Object.values(notes).forEach((note) => {
            let noteEl = remaining.get(note.id);
            remaining.delete(note.id);

            if (!noteEl) {
                // 新增 DOM 元素
                noteEl = createNoteElement(note);
                fragment.appendChild(noteEl);
                newElements.push(noteEl);
            } else {
                // 更新已存在的元素
                if (pendingRemovals.has(noteEl)) {
                    clearTimeout(pendingRemovals.get(noteEl));
                    pendingRemovals.delete(noteEl);
                    noteEl.classList.remove('leaving');
                }
                if (!changed || changed.has(note.id)) updateNoteElement(noteEl, note);
            }
        });

        // 批次插入 DOM 以減少 Reflow/Repaint
        if (newElements.length > 0) {
            boardEl.appendChild(fragment);
            requestAnimationFrame(() => {
                newElements.forEach(noteEl => {
                    noteEl.classList.add('entering');
                    // 動畫播完後必須移除，否則其 animation forwards 屬性會永久壓死後續的鬧鐘動畫
                    setTimeout(() => noteEl.classList.remove('entering'), 500);
                });
            });
        }

        // 移除不存在的貼紙
        remaining.forEach(el => {
            if (pendingRemovals.has(el)) return;
            el.classList.add('leaving');
            pendingRemovals.set(el, setTimeout(() => el.remove(), 300));
        });

        PostIt.StockAlert?.onBoardUpdate();

        // 更新計數
        updateNoteCount();

        // 移除在地同步鬧鐘 (改用全域監聽器)

        // 渲染群組視覺效果
        renderGroupVisuals(notes);

        // 如果場上殘留舊的異常高層級 (大於 490000)，重新壓縮並寫回資料庫
        if (typeof PostIt.Drag !== 'undefined' && typeof PostIt.Drag.normalizeZIndex === 'function') {
            let hasAnomalies = false;
            document.querySelectorAll('.sticky-note:not(.group-expanded)').forEach(el => {
                if (parseInt(el.style.zIndex || 0) > 490000) hasAnomalies = true;
            });
            if (hasAnomalies) {
                console.warn('[Board] 偵測到異常的高層級便利貼，自動觸發 DOM 重置（不回寫資料庫以避免多分頁衝突）...');
                PostIt.Drag.normalizeZIndex(false);
            }
        }

        // 更新空白板提示
        const emptyHint = document.getElementById('empty-hint');
        if (Object.keys(notes).length === 0) {
            emptyHint.classList.remove('hidden');
        } else {
            emptyHint.classList.add('hidden');
        }

        // 同步更新「清除好物」按鈕可見性
        if (typeof PostIt.DealNotifier !== 'undefined' && PostIt.DealNotifier.updateClearButtonVisibility) {
            PostIt.DealNotifier.updateClearButtonVisibility();
        }
    }

    // ======== 建立貼紙 DOM ========
    function createNoteElement(note) {
        const el = document.createElement('div');
        el.className = 'sticky-note';
        if (note.role === 'ai') {
            el.classList.add('ai-system-note');
        }
        el.dataset.noteId = note.id;
        if (note.groupId) el.dataset.groupId = note.groupId;

        // 加入 Hover 防抖用的 Hitbox 延伸層
        const hitbox = document.createElement('div');
        hitbox.className = 'group-hover-hitbox';
        el.appendChild(hitbox);

        // 位置（百分比轉像素）— 跨裝置獨立座標
        const mode = (window.PostIt && PostIt.getDeviceMode) ? PostIt.getDeviceMode() : 'desktop';
        // 降級策略：優先讀取當前模式 → 任何可用模式 → root note（舊版相容）
        const layoutData = _getLayoutData(note, mode);
        
        const boardRect = boardEl.getBoundingClientRect();
        const xVal = typeof layoutData.x === 'number' ? layoutData.x : (note.x || 0);
        const yVal = typeof layoutData.y === 'number' ? layoutData.y : (note.y || 0);
        const zVal = typeof layoutData.zIndex === 'number' ? layoutData.zIndex : (note.zIndex || 1);

        const x = (xVal / 100) * boardRect.width;
        const y = (yVal / 100) * boardRect.height;
        el.style.left = x + 'px';
        el.style.top = y + 'px';

        // 旋轉 (股票卡片強制為 0，不可歪斜)
        const rotation = (note.type === 'stock_card' || note.type === 'robotaxi_card') ? 0 : (note.rotation || 0);
        el.style.setProperty('--note-rotation', rotation + 'deg');
        el.style.transform = `rotate(${rotation}deg)`;

        // 顏色
        el.style.backgroundColor = 'transparent';
        el.style.setProperty('--note-bg-color', note.color || '#FFF176');

        // z-index - 從專屬 layout 讀取
        el.style.zIndex = zVal;
        if (window.PostIt && PostIt.Drag) PostIt.Drag.setMaxZIndex(zVal);

        // 隨機膠帶
        const tape = document.createElement('div');
        tape.className = 'note-tape';
        const tapeWidth = 50 + Math.random() * 60;   // 50~110px
        const tapeLeft = 20 + Math.random() * 50;     // 20%~70%
        const tapeRotation = (Math.random() - 0.5) * 24; // -12°~+12°
        const tapeOpacity = 0.8 + Math.random() * 0.2;  // 0.8~1.0
        tape.style.width = tapeWidth + 'px';
        tape.style.left = tapeLeft + '%';
        tape.style.transform = `translateX(-50%) rotate(${tapeRotation}deg)`;
        tape.style.opacity = tapeOpacity;
        // 20% 機率髒污
        if (Math.random() < 0.2) tape.classList.add('tape-dirty');
        // 15% 機率翹起
        if (Math.random() < 0.15) tape.classList.add('tape-peeling');
        el.appendChild(tape);

        if (note.type === 'robotaxi_card') {
            el.classList.add('robotaxi-card-note');
        }

        if (note.type === 'super_deal') {
            el.classList.add('super-deal-note');
            let dealData = {};
            try {
                dealData = JSON.parse(String(note.content).trim()) || {};
            } catch(e) {}

            // 格式化卡片出現時間
            let dealTimeStr = '';
            if (note.createdAt) {
                const ct = note.createdAt.seconds ? new Date(note.createdAt.seconds * 1000) : (note.createdAt.toDate ? note.createdAt.toDate() : new Date(note.createdAt));
                const mm = String(ct.getMonth() + 1).padStart(2, '0');
                const dd = String(ct.getDate()).padStart(2, '0');
                const hh = String(ct.getHours()).padStart(2, '0');
                const mi = String(ct.getMinutes()).padStart(2, '0');
                dealTimeStr = `${mm}/${dd} ${hh}:${mi}`;
            }
            
            const contentEl = document.createElement('div');
            contentEl.className = 'note-content';
            contentEl.innerHTML = `
                <div class="deal-top-badge">🚨 超級好物</div>
                <div class="deal-card">
                    ${dealData.image ? `<img src="${escapeHtml(dealData.image)}" class="deal-img" draggable="false" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.onerror=null; this.src='https://placehold.co/400x300/e0e0e0/666?text=Image+Not+Found';">` : ''}
                    <h3 class="deal-title">${escapeHtml(dealData.title || '')}</h3>
                    <div class="deal-pricing">
                        <span class="deal-new-price">${escapeHtml(dealData.price || '')}</span>
                        ${dealData.originalPrice ? `<span class="deal-old-price">${escapeHtml(dealData.originalPrice)}</span>` : ''}
                        ${(dealData.score !== undefined && dealData.score !== null) ? `<span class="deal-score" title="系統評分"><i class="fa-solid fa-fire"></i> 總分: ${escapeHtml(dealData.score)}</span>` : ''}
                    </div>
                    ${dealData.promoCode ? `<div class="deal-promo">Promo: <strong>${escapeHtml(dealData.promoCode)}</strong> <i class="fa-regular fa-copy"></i></div>` : ''}
                    ${/^https?:\/\//i.test(dealData.url) ? `<a href="${escapeHtml(dealData.url)}" target="_blank" class="deal-btn">前往 Amazon <i class="fa-solid fa-arrow-up-right-from-square"></i></a>` : ''}
                    ${dealTimeStr ? `<div class="deal-time"><i class="fa-regular fa-clock"></i> ${dealTimeStr}</div>` : ''}
                </div>
            `;
            contentEl.querySelector('.deal-promo')?.addEventListener('click', async event => {
                event.stopPropagation();
                try {
                    await navigator.clipboard.writeText(String(dealData.promoCode));
                    showToast('已複製折扣碼！');
                } catch { showToast('無法複製折扣碼', 'error'); }
            });
            el.appendChild(contentEl);
        } else {
            // 圖文分離：圖片區
            const contentStr1 = String(note.content).trim();
            const urlMatch1 = contentStr1.match(/https?:\/\/[^\s]+\.(?:jpg|jpeg|png|gif|webp|svg|bmp)(?:\?[^\s]*)?/i) || contentStr1.match(/data:image\/[a-zA-Z0-9+]+;base64,[^\s]+/);
            const extractedUrl1 = urlMatch1 ? urlMatch1[0] : null;
            const parsedImageUrl = note.imageUrl ? note.imageUrl : 
                                   (note.type === 'image' ? contentStr1 : extractedUrl1);
    
            if (parsedImageUrl) {
                const imgContainer = document.createElement('div');
                imgContainer.className = 'note-image-container';
                const img = document.createElement('img');
                img.src = parsedImageUrl;
                img.className = 'note-img';
                img.alt = '圖片';
                img.loading = 'lazy';
                img.decoding = 'async';
                img.draggable = false;
                // 橫式圖片偵測：寬高比 > 1.3 時加倍便利貼寬度
                const checkLandscape = () => {
                    if (img.naturalWidth && img.naturalHeight) {
                        if (img.naturalWidth / img.naturalHeight > 1.3) {
                            el.classList.add('landscape-image');
                        } else {
                            el.classList.remove('landscape-image');
                        }
                    }
                };
                img.addEventListener('load', checkLandscape);
                // 快取圖片不會觸發 load，需額外檢查
                if (img.complete) checkLandscape();
                img.addEventListener('click', (e) => {
                    // 如果在群組展開狀態，原生點擊事件一律攔截，交由 group.js 的 FanDragHandler 程式化觸發
                    if (el.classList.contains('group-expanded') && e.isTrusted) {
                        return;
                    }
                    e.stopPropagation();
                    openLightbox(parsedImageUrl);
                });
                img.addEventListener('contextmenu', (e) => {
                    handleImageRightClick(e, el, parsedImageUrl);
                });
                imgContainer.appendChild(img);
                el.appendChild(imgContainer);
            }
    
            // 圖文分離：YouTube 影音區
            const ytRegex1 = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})[^\s]*/i;
            const ytMatch1 = contentStr1.match(ytRegex1);
            const extractedYtUrl1 = ytMatch1 ? ytMatch1[0] : null;
            const ytId1 = ytMatch1 ? ytMatch1[1] : null;
            const parsedYtId = /^[\w-]{11}$/.test(note.youtubeId || '') ? note.youtubeId : ytId1;
    
            if (parsedYtId) {
                const iframeContainer = document.createElement('div');
                iframeContainer.className = 'note-video-container';
                iframeContainer.innerHTML = `<iframe src="https://www.youtube.com/embed/${parsedYtId}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>`;
                el.appendChild(iframeContainer);
            }
    
            // 內容區
            const contentEl = document.createElement('div');
            contentEl.className = 'note-content';
            const textHTML = renderContentText(note, parsedImageUrl, extractedYtUrl1);
            contentEl.innerHTML = textHTML;
            if ((parsedImageUrl || parsedYtId) && !String(textHTML).replace(/<[^>]*>?/gm, '').trim()) {
                el.classList.add(parsedYtId ? 'video-only' : 'image-only');
            } else {
                el.classList.remove('image-only', 'video-only');
            }
            el.appendChild(contentEl);
        }

        // 時間戳
        const timeEl = document.createElement('div');
        timeEl.className = 'note-timestamp';
        timeEl.textContent = formatTimestamp(note.createdAt);
        el.appendChild(timeEl);

        // 設定按鈕（捲角區）
        const settingsBtn = document.createElement('button');
        settingsBtn.className = 'note-settings-trigger';
        settingsBtn.innerHTML = '<i class="fa-solid fa-gear"></i>';
        settingsBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openSettings(note.id);
        });
        el.appendChild(settingsBtn);

        // 編輯按鈕（設定按鈕旁）
        const editBtn = document.createElement('button');
        editBtn.className = 'note-edit-trigger';
        editBtn.innerHTML = '<i class="fa-solid fa-pen"></i>';
        editBtn.title = '編輯文字';
        editBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            startEditing(el, note.id);
        });
        el.appendChild(editBtn);

        // 垃圾桶快速刪除按鈕（右上角）
        const deleteBtn = document.createElement('button');
        deleteBtn.className = 'note-delete-btn';
        deleteBtn.innerHTML = '<i class="fa-solid fa-trash-can"></i>';
        deleteBtn.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
            e.preventDefault();
        });
        deleteBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            // 播放離開動畫
            el.classList.add('leaving');
            await new Promise(r => setTimeout(r, 300));
            await PostIt.Note.remove(note.id);
        });
        el.appendChild(deleteBtn);

        // 右上角 hover 1秒延遲顯現垃圾桶
        let deleteTimer = null;
        let isInCorner = false;

        el.addEventListener('mousemove', (e) => {
            const rect = el.getBoundingClientRect();
            const localX = e.clientX - rect.left;
            const localY = e.clientY - rect.top;

            // 右上角 50x50 區域
            const inCorner = localX > (rect.width - 50) && localY < 50;

            if (inCorner && !isInCorner) {
                isInCorner = true;
                deleteTimer = setTimeout(() => {
                    deleteBtn.classList.add('note-delete-visible');
                }, 1000);
            } else if (!inCorner && isInCorner) {
                isInCorner = false;
                clearTimeout(deleteTimer);
                deleteBtn.classList.remove('note-delete-visible');
            }
        });

        el.addEventListener('mouseleave', () => {
            isInCorner = false;
            clearTimeout(deleteTimer);
            deleteBtn.classList.remove('note-delete-visible');
        });

        // 單擊進入編輯（點擊卡片任一處即可）
        el.addEventListener('click', (e) => {
            // 果如目前是圖釘連線模式，交由 Connect 處理，不觸發編輯
            if (typeof PostIt.Connect !== 'undefined' && PostIt.Connect.isPinModeActive()) {
                e.stopPropagation();
                PostIt.Connect.handleNotePin(el);
                return;
            }

            // 不阻擋特定按鈕的點擊（設定齒輪、刪除按鈕、AI 鬧鐘徽章）
            if (e.target.closest('.note-settings-trigger') || e.target.closest('.note-delete-btn') || e.target.closest('.ai-alarm-badge')) return;

            e.stopPropagation();
            
            // 如果正在響鈴，單擊只是用來解除鬧鐘，不進入編輯模式
            if (el.classList.contains('alarming')) {
                if(typeof PostIt.Alarm !== 'undefined') PostIt.Alarm.dismissAlarm(note.id);
                return;
            }

            // 如果卡片正在 Focus 模式 (例如 3D 翻轉設定中)，禁止單擊進入編輯
            if (el.classList.contains('focus-mode') || el.classList.contains('focus-mode-returning')) {
                return;
            }

            // 超級好物卡片禁止進入編輯模式（避免破壞版面把內容變成 raw JSON）
            if (note.type === 'super_deal') {
                return;
            }

            // 股票卡片禁止單擊進入編輯模式（避免破壞卡片佈局，需透過 ✏️ 按鈕編輯）
            if (note.type === 'stock_card' || note.type === 'robotaxi_card') {
                return;
            }

            // 待辦清單卡片禁止單擊進入編輯模式（避免勾選時誤觸編輯，需透過 ✏️ 按鈕編輯）
            if (note.todoItems && Array.isArray(note.todoItems) && note.todoItems.length >= 2) {
                return;
            }

            // 純圖片/純影片便利貼禁止單擊進入編輯模式（避免圖片 URL 被意外清空）
            // 使用者仍可透過 ✏️ 編輯按鈕主動進入編輯
            if (el.classList.contains('image-only') || el.classList.contains('video-only')) {
                return;
            }

            startEditing(el, note.id);
        });

        // 套用字型樣式
        applyNoteStyle(el, note);

        // 渲染鬧鐘徽章
        renderAlarmBadge(el, note);

        return el;
    }

    // ======== 更新貼紙 DOM ========
    function updateNoteElement(el, note) {
        el.classList.toggle('robotaxi-card-note', note.type === 'robotaxi_card');
        // 顏色
        el.style.backgroundColor = 'transparent';
        el.style.setProperty('--note-bg-color', note.color || '#FFF176');

        // 位置（只在非拖曳時更新）— 跨裝置獨立座標
        const isExpandedGroupItem = (typeof PostIt.Group !== 'undefined' && typeof PostIt.Group.getExpandedGroupId === 'function' && PostIt.Group.getExpandedGroupId() && PostIt.Group.getExpandedGroupId() === note.groupId);
        if (!el.classList.contains('dragging') && !isExpandedGroupItem) {
            const mode = (window.PostIt && PostIt.getDeviceMode) ? PostIt.getDeviceMode() : 'desktop';
            // 降級策略：優先讀取當前模式 → 任何可用模式 → root note（舊版相容）
            const layoutData = _getLayoutData(note, mode);
            
            // 確保座標為有效數字，避免因 JSON.stringify 漏失 undefined 或 NaN 導致回彈 (0,0)
            let xVal = parseFloat(layoutData.x);
            let yVal = parseFloat(layoutData.y);
            
            // 如果 layoutData 的解析結果是 NaN，退回檢查 root 屬性
            if (isNaN(xVal)) xVal = parseFloat(note.x);
            if (isNaN(yVal)) yVal = parseFloat(note.y);

            // 最終防線：如果連 root 也無效，則置中而非丟到左上角，並避免出現 (0,0)
            if (isNaN(xVal) || xVal === null || xVal === undefined) {
                // 加入視覺化除錯，讓使用者告訴我們到底丟了什麼資料
                const debugStr = `LType:${typeof layoutData} | Keys:${typeof layoutData === 'object' ? Object.keys(layoutData).join(',') : 'none'} | xValType:${typeof layoutData.x} | Nx:${note.x}`;
                if (!el.querySelector('.debug-pos')) {
                    const dbg = document.createElement('div');
                    dbg.className = 'debug-pos';
                    dbg.style.cssText = 'position:absolute;top:0;left:0;width:100%;background:rgba(255,0,0,0.9);color:white;font-size:12px;padding:4px;z-index:999999;word-wrap:break-word;white-space:normal;line-height:1.2;';
                    dbg.textContent = debugStr;
                    el.appendChild(dbg);
                } else {
                    el.querySelector('.debug-pos').textContent = debugStr;
                }
                xVal = 50;
            }
            if (isNaN(yVal) || yVal === null || yVal === undefined) yVal = 50;
            
            // 自動修正：如果讀到舊版絕對座標（大於150），即時轉換為百分比並回寫 Yjs
            if (Math.abs(xVal) > 150 || Math.abs(yVal) > 150) {
                xVal = (xVal / 1920) * 100;
                yVal = (yVal / 1080) * 100;
                xVal = Math.max(0, Math.min(xVal, 95));
                yVal = Math.max(0, Math.min(yVal, 95));
                if (window.PostIt && PostIt.Note && PostIt.Note.updatePosition) {
                    PostIt.Note.updatePosition(note.id, xVal, yVal, typeof layoutData.zIndex === 'number' ? layoutData.zIndex : (note.zIndex || 1));
                }
            }

            const zVal = typeof layoutData.zIndex === 'number' ? layoutData.zIndex : (note.zIndex || 1);

            const boardRect = boardEl.getBoundingClientRect();
            el.style.left = ((xVal / 100) * boardRect.width) + 'px';
            el.style.top = ((yVal / 100) * boardRect.height) + 'px';

            // z-index
            el.style.zIndex = zVal;
            if (window.PostIt && PostIt.Drag) PostIt.Drag.setMaxZIndex(zVal);
        }

        // 內容（只在非編輯時更新，且若是超級好物/股票卡則不破壞其專屬 DOM 結構）
        const contentEl = el.querySelector('.note-content');
        if (contentEl && contentEl.getAttribute('contenteditable') !== 'true' && note.type !== 'super_deal' && note.type !== 'stock_card') {
            const contentStr2 = String(note.content).trim();
            const urlMatch2 = contentStr2.match(/https?:\/\/[^\s]+\.(?:jpg|jpeg|png|gif|webp|svg|bmp)(?:\?[^\s]*)?/i) || contentStr2.match(/data:image\/[a-zA-Z0-9+]+;base64,[^\s]+/);
            const extractedUrl2 = urlMatch2 ? urlMatch2[0] : null;
            const parsedImageUrl = note.imageUrl ? note.imageUrl : 
                                   (note.type === 'image' ? contentStr2 : extractedUrl2);

            // 更新圖片區
            let imgContainer = el.querySelector('.note-image-container');
            if (parsedImageUrl) {
                if (!imgContainer) {
                    imgContainer = document.createElement('div');
                    imgContainer.className = 'note-image-container';
                    const img = document.createElement('img');
                    img.className = 'note-img';
                    img.alt = '圖片';
                    img.loading = 'lazy';
                    img.decoding = 'async';
                    img.draggable = false;
                    // 橫式圖片偵測：寬高比 > 1.3 時加倍便利貼寬度
                    const checkLandscapeNew = () => {
                        if (img.naturalWidth && img.naturalHeight) {
                            if (img.naturalWidth / img.naturalHeight > 1.3) {
                                el.classList.add('landscape-image');
                            } else {
                                el.classList.remove('landscape-image');
                            }
                        }
                    };
                    img.addEventListener('load', checkLandscapeNew);
                    if (img.complete) checkLandscapeNew();
                    img.addEventListener('click', (e) => {
                        // 如果在群組展開狀態，原生點擊事件一律攔截，交由 group.js 的 FanDragHandler 程式化觸發
                        if (el.classList.contains('group-expanded') && e.isTrusted) {
                            return;
                        }
                        e.stopPropagation();
                        openLightbox(parsedImageUrl);
                    });
                    img.addEventListener('contextmenu', (e) => {
                        handleImageRightClick(e, el, parsedImageUrl);
                    });
                    imgContainer.appendChild(img);
                    el.insertBefore(imgContainer, contentEl);
                }
                const img = imgContainer.querySelector('.note-img');
                if (img) {
                    img.src = parsedImageUrl;
                    // 已存在的圖片也要偵測橫式比例
                    const checkLandscapeExisting = () => {
                        if (img.naturalWidth && img.naturalHeight) {
                            if (img.naturalWidth / img.naturalHeight > 1.3) {
                                el.classList.add('landscape-image');
                            } else {
                                el.classList.remove('landscape-image');
                            }
                        }
                    };
                    img.addEventListener('load', checkLandscapeExisting);
                    if (img.complete) checkLandscapeExisting();
                }
            } else if (imgContainer) {
                imgContainer.remove();
            }

            // 更新 YouTube 影音區
            const ytRegex2 = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})[^\s]*/i;
            const ytMatch2 = contentStr2.match(ytRegex2);
            const extractedYtUrl2 = ytMatch2 ? ytMatch2[0] : null;
            const ytId2 = ytMatch2 ? ytMatch2[1] : null;
            const parsedYtId = /^[\w-]{11}$/.test(note.youtubeId || '') ? note.youtubeId : ytId2;

            let videoContainer = el.querySelector('.note-video-container');
            if (parsedYtId) {
                if (!videoContainer) {
                    videoContainer = document.createElement('div');
                    videoContainer.className = 'note-video-container';
                    videoContainer.innerHTML = `<iframe src="https://www.youtube.com/embed/${parsedYtId}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>`;
                    el.insertBefore(videoContainer, contentEl);
                } else {
                    const iframe = videoContainer.querySelector('iframe');
                    if (iframe && !iframe.src.includes(parsedYtId)) {
                         iframe.src = `https://www.youtube.com/embed/${parsedYtId}`;
                    }
                }
            } else if (videoContainer) {
                videoContainer.remove();
            }

            const textHTML = renderContentText(note, parsedImageUrl, extractedYtUrl2);
            contentEl.innerHTML = textHTML;
            
            const rawText = String(textHTML).replace(/<a [^>]*class="link-preview-card"[^>]*>.*?<\/a>/gs, '').replace(/<[^>]*>?/gm, '').trim();
            const hasPreview = !!note.linkPreviewData;

            if ((parsedImageUrl || parsedYtId) && !rawText && !hasPreview) {
                el.classList.add(parsedYtId ? 'video-only' : 'image-only');
                el.classList.remove(parsedYtId ? 'image-only' : 'video-only', 'link-only');
            } else if (hasPreview && !rawText && !parsedImageUrl && !parsedYtId) {
                el.classList.add('link-only');
                el.classList.remove('image-only', 'video-only');
            } else {
                el.classList.remove('image-only', 'video-only', 'link-only');
            }
        }

        // === stock_card 專用差量 DOM 更新（不重建整個 DOM，只更新價格文字） ===
        if (note.type === 'stock_card' && contentEl) {
            // 偵測翻面狀態（設定警報面板）
            const noteElForFlip = contentEl.closest('.sticky-note');
            const isFlipped = noteElForFlip && noteElForFlip.classList.contains('is-flipped');

            const sd = note.stockCardData || {};
            const front = contentEl.querySelector('.stock-card-front');
            if (isFlipped) return;
            if (!front || front.dataset.detailsTime !== String(sd.detailsUpdatedAt || 0) ||
                front.querySelector('.stock-card-symbol')?.textContent !== (sd.symbol || note.content)) {
                contentEl.innerHTML = renderContentText(note, null, null);
            }

            const priceTextEl = contentEl.querySelector('.stock-card-current-price .price-text');
            if (priceTextEl && Number.isFinite(sd.currentPrice)) {
                priceTextEl.textContent = `$${sd.currentPrice.toFixed(2)}`;
            } else if (!priceTextEl) {
                const priceEl = contentEl.querySelector('.stock-card-current-price');
                if (priceEl && Number.isFinite(sd.currentPrice)) {
                    if (priceEl.firstChild && priceEl.firstChild.nodeType === Node.TEXT_NODE) {
                        priceEl.firstChild.textContent = `$${sd.currentPrice.toFixed(2)}`;
                    } else {
                        priceEl.textContent = `$${sd.currentPrice.toFixed(2)}`;
                    }
                }
            }

            const changeEl = contentEl.querySelector('.stock-card-price-change');
            if (changeEl && Number.isFinite(sd.priceChange) && Number.isFinite(sd.priceChangePercent)) {
                changeEl.hidden = false;
                const isUp = sd.priceChange >= 0;
                const sign = sd.priceChange > 0 ? '+' : '';
                changeEl.className = `stock-card-price-change ${isUp ? 'up' : 'down'}`;
                changeEl.innerHTML = `<i class="fa-solid fa-arrow-trend-${isUp ? 'up' : 'down'}"></i> ${sign}$${sd.priceChange.toFixed(2)} (${sign}${sd.priceChangePercent.toFixed(2)}%)`;
            }

            const status = PostIt.StockAlert.getAccessStatus() || sd.marketStatus;
            if (status) {
                const indicator = contentEl.querySelector('.market-status-indicator');
                if (indicator) indicator.className = 'market-status-indicator ' + status;
                const tooltip = contentEl.querySelector('.market-status-tooltip');
                if (tooltip) tooltip.textContent = PostIt.StockAlert.statusLabel(status);
            }

            if (sd.lastUpdated) {
                const tooltipEl = contentEl.querySelector('.stock-card-timestamp-tooltip');
                if (tooltipEl) {
                    const dt = new Date(sd.lastUpdated);
                    const pad = n => String(n).padStart(2, '0');
                    const timeStr = `${dt.getFullYear()}-${pad(dt.getMonth()+1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
                    tooltipEl.textContent = `最後抓取時間：${timeStr}`;
                }
            }

            // === 警報按鈕與列表差量更新 ===
            const alerts = PostIt.Note.stockAlertsFor(note);
            const watchingAlerts = alerts.filter(a => a.status === 'watching');
            
            let alertBtnHtml = '';
            if (watchingAlerts.length === 1) {
                const alertData = watchingAlerts[0];
                const targetPrice = alertData.targetPrice || '';
                const condition = alertData.condition || '>=';
                const condIcon = condition === '>=' ? '📈' : '📉';
                const condText = condition === '>=' ? '漲破' : '跌破';
                const btnClass = condition === '>=' ? 'alert-up' : 'alert-down';
                let optIcons = '<i class="fa-solid fa-gear" style="margin-right:6px;" title="修改設定"></i>';
                if (alertData.options?.sound !== false || alertData.options?.tts !== false) optIcons += '<i class="fa-solid fa-volume-high" style="margin-right:6px;" title="鈴聲/語音"></i>';
                if (alertData.options?.toast !== false) optIcons += '<i class="fa-solid fa-message" title="彈出通知"></i>';

                alertBtnHtml = `
                <button class="stock-card-active-alert-btn ${btnClass}" onclick="if(window.PostIt && PostIt.StockCardUI) PostIt.StockCardUI.openFocusMode(this.closest('.sticky-note').dataset.noteId, event)">
                    <span style="display:flex; align-items:center; gap:6px;"><i class="fa-solid fa-bell"></i> 監控中: ${condIcon} ${condText} $${escapeHtml(targetPrice)}</span>
                    <span style="opacity:0.9; font-size:0.9em; font-weight:normal;">${optIcons}</span>
                </button>`;
            } else if (watchingAlerts.length > 1) {
                alertBtnHtml = `
                <button class="stock-card-active-alert-btn alert-up" style="background: linear-gradient(135deg, #10b981 0%, #3b82f6 100%);" onclick="if(window.PostIt && PostIt.StockCardUI) PostIt.StockCardUI.openFocusMode(this.closest('.sticky-note').dataset.noteId, event)">
                    <span style="display:flex; align-items:center; gap:6px;"><i class="fa-solid fa-bell"></i> 監控中: ${watchingAlerts.length} 個警報條件</span>
                    <span style="opacity:0.9; font-size:0.9em; font-weight:normal;"><i class="fa-solid fa-list-ul"></i></span>
                </button>`;
            }

            const alertWrapperEl = contentEl.querySelector('.stock-card-alert-wrapper');
            if (alertWrapperEl) {
                alertWrapperEl.innerHTML = alertBtnHtml;
            }

            let alertsListHtml = '';
            if (alerts.length > 0) {
                alertsListHtml = '<div class="sc-alerts-list">';
                alerts.forEach(a => {
                    const icon = a.condition === '>=' ? '📈' : '📉';
                    const t = a.condition === '>=' ? '漲破' : '跌破';
                    let optStr = '';
                    if (a.options?.toast !== false) optStr += '💬';
                    if (a.options?.sound !== false || a.options?.tts !== false) optStr += '🔊';
                    let statusStr = a.status === 'watching' ? '<span class="sc-alert-badge watching">監控中</span>' : '<span class="sc-alert-badge triggered">已觸發</span>';
                    alertsListHtml += `
                        <div class="sc-alert-item">
                            <div class="sc-alert-info">
                                <span class="sc-alert-icon">${icon}</span>
                                <span>${t} <b>$${escapeHtml(a.targetPrice)}</b></span>
                                <span class="sc-alert-opts">${optStr}</span>
                                ${statusStr}
                            </div>
                            <button class="sc-alert-delete-btn" title="刪除警報" data-alert-id="${escapeHtml(a.id)}" onclick="if(window.PostIt && PostIt.StockCardUI) PostIt.StockCardUI.deleteAlert(this.closest('.sticky-note').dataset.noteId, this.dataset.alertId, event)"><i class="fa-solid fa-trash"></i></button>
                        </div>
                    `;
                });
                alertsListHtml += '</div>';
            }
            
            const listContainerEl = contentEl.querySelector('.sc-alerts-list-container');
            if (listContainerEl) {
                listContainerEl.innerHTML = alertsListHtml;
            }

            const chartContainer = contentEl.querySelector('.stock-card-chart-container');
            if (chartContainer) {
                const oldBtn = chartContainer.querySelector('.stock-card-set-alert-btn');
                if (watchingAlerts.length === 0 && !oldBtn) {
                     chartContainer.insertAdjacentHTML('beforeend', `<button class="stock-card-set-alert-btn" onclick="if(window.PostIt && PostIt.StockCardUI) PostIt.StockCardUI.openFocusMode(this.closest('.sticky-note').dataset.noteId, event)">🔔 設定警報</button>`);
                } else if (watchingAlerts.length > 0 && oldBtn) {
                     oldBtn.remove();
                }
            }
        }

        // 套用字型樣式
        applyNoteStyle(el, note);

        // 彩色流光
        el.classList.toggle('rainbow-note', !!note.rainbow);

        // 渲染鬧鐘徽章
        renderAlarmBadge(el, note);

        // 更新時間戳 (Firestore optimistic write 會讓初始 timestamp 為空，需要在此補上)
        const timeEl = el.querySelector('.note-timestamp');
        if (timeEl) {
            timeEl.textContent = formatTimestamp(note.createdAt);
        }
    }

    // ======== 渲染 AI 鬧鐘徽章 ========
    function renderAlarmBadge(el, note) {
        let badgeEl = el.querySelector('.ai-alarm-badge');
        
        if (note.needsClarification && note.clarificationQuestion) {
            if (!badgeEl) {
                badgeEl = document.createElement('div');
                badgeEl.className = 'ai-alarm-badge';
                el.appendChild(badgeEl);
            }
            badgeEl.innerHTML = `<i class="fa-solid fa-circle-question"></i> 反問`;
            badgeEl.title = note.clarificationQuestion;
            badgeEl.style.cursor = 'pointer';
            badgeEl.style.color = '#fff';
            badgeEl.style.background = 'rgba(231, 76, 60, 0.95)';
            badgeEl.onclick = (e) => {
                e.stopPropagation();
                const ans = prompt("系統詢問：" + note.clarificationQuestion);
                if (ans && ans.trim() !== '') {
                    // 將答案附掛上去重新解析
                    const newText = (note.content || '') + "\n(備註: " + ans + ")";
                    PostIt.Note.updateContent(note.id, newText);
                    if (typeof PostIt.AI !== 'undefined') {
                        const notesCache = PostIt.Note.getCache();
                        const otherNotesContext = Object.values(notesCache)
                            .filter(n => n.id !== note.id && n.content && n.eventTime)
                            .map(n => `- ${n.eventTime}: ${n.content.trim()}`)
                            .join('\n');
                        PostIt.AI.parseIntent(newText, otherNotesContext).then(res => {
                            if(res && res.hasIntent) {
                                PostIt.Note.updateReminderLogic(note.id, res);
                                if (res.conflictWarning) {
                                    showToast('⚠️ 行程衝突警告：\n' + res.conflictWarning, 'error', null, 10000);
                                }
                            }
                            // 股價提醒
                            if (res && res.hasStockAlert && res.stockSymbol) {
                                PostIt.Note.updateStockAlert(note.id, {
                                    symbol: res.stockSymbol,
                                    targetPrice: res.stockTargetPrice || 0,
                                    condition: res.stockCondition || '>=',
                                    status: 'watching',
                                    reason: res.stockAlertReason || ''
                                });
                                showToast(`📈 已設定監控 ${res.stockSymbol}，目標 ${res.stockCondition} $${res.stockTargetPrice}`, 'success', null, 5000);
                                // 立即啟動輪詢
                                if (typeof PostIt.StockAlert !== 'undefined') {
                                    PostIt.StockAlert.startPolling();
                                }
                            }
                        });
                    }
                }
            };
        } else if (note.alertTime && note.reminderStatus !== 'acknowledged') {
            if (!badgeEl) {
                badgeEl = document.createElement('div');
                badgeEl.className = 'ai-alarm-badge';
                el.appendChild(badgeEl);
            }
            // 安全解析本地時間（避免瀏覽器把不帶時區的 ISO 字串當 UTC）
            const alertStr = String(note.alertTime);
            const timeParts = alertStr.replace('T', '-').replace(/:/g, '-').split('-');
            let dt;
            if (timeParts.length >= 5) {
                dt = new Date(parseInt(timeParts[0]), parseInt(timeParts[1])-1, parseInt(timeParts[2]), parseInt(timeParts[3]), parseInt(timeParts[4]), parseInt(timeParts[5]||0));
            } else {
                dt = new Date(note.alertTime);
            }
            // 格式化為 HH:mm 顯示
            let badgeText = `<i class="fa-regular fa-clock"></i> ${dt.getHours()}:${dt.getMinutes().toString().padStart(2, '0')}`;
            // 重複提醒標示
            if (note.repeatRule && note.repeatRule !== 'none') {
                const repeatLabels = {
                    minutely: '⏱每分鐘',
                    daily: '🔁每天',
                    weekdays: '📅平日',
                    weekly: '📆每週',
                    monthly: '🗓每月',
                    yearly: '🎂每年'
                };
                badgeText += ` <span style="font-size:9px;opacity:0.85;">${repeatLabels[note.repeatRule] || note.repeatRule}</span>`;
            }
            badgeEl.innerHTML = badgeText;
            if (note.aiReason) badgeEl.title = note.aiReason;
            badgeEl.style.cursor = 'default';
            badgeEl.style.color = 'rgba(231, 76, 60, 0.95)';
            badgeEl.style.background = 'rgba(255,255,255,0.85)';
            badgeEl.onclick = null;

            // --- 倒數進度條 ---
            renderTimerProgressBar(el, note);
        } else {
            if (badgeEl) badgeEl.remove();
            // 移除進度條
            const bar = el.querySelector('.timer-progress-bar');
            if (bar) bar.remove();
        }

        // 當狀態變成已確認，主動消除抖動
        if (note.reminderStatus === 'acknowledged') {
            el.classList.remove('alarming');
            const bar = el.querySelector('.timer-progress-bar');
            if (bar) bar.remove();
        }
    }

    // ======== 倒數進度條 ========
    function parseLocalTime(timeStr) {
        const s = String(timeStr);
        const p = s.replace('T', '-').replace(/:/g, '-').split('-');
        if (p.length >= 5) {
            return new Date(parseInt(p[0]), parseInt(p[1])-1, parseInt(p[2]), parseInt(p[3]), parseInt(p[4]), parseInt(p[5]||0));
        }
        return new Date(s);
    }

    function renderTimerProgressBar(el, note) {
        let barEl = el.querySelector('.timer-progress-bar');
        if (!barEl) {
            barEl = document.createElement('div');
            barEl.className = 'timer-progress-bar';
            barEl.innerHTML = '<div class="timer-progress-fill"></div>';
            el.appendChild(barEl);
        }
        // 儲存 alertTime 供定時器使用
        barEl.dataset.alertTime = note.alertTime || '';
        barEl.dataset.createdAt = (note.updatedAt && note.updatedAt.seconds)
            ? String(note.updatedAt.seconds * 1000)
            : String(Date.now());
        updateTimerProgressBar(barEl);
    }

    function updateTimerProgressBar(barEl) {
        const fill = barEl.querySelector('.timer-progress-fill');
        if (!fill) return;

        const alertTime = parseLocalTime(barEl.dataset.alertTime).getTime();
        const createdAt = parseInt(barEl.dataset.createdAt) || Date.now();
        const now = Date.now();

        if (isNaN(alertTime)) { fill.style.width = '0%'; return; }

        const total = alertTime - createdAt;
        const elapsed = now - createdAt;

        if (total <= 0) {
            // 已超過觸發時間
            fill.style.width = '100%';
            fill.className = 'timer-progress-fill timer-done';
            return;
        }

        const pct = Math.min(Math.max((elapsed / total) * 100, 0), 100);
        fill.style.width = pct.toFixed(1) + '%';

        // 根據進度切換顏色
        fill.classList.remove('timer-warn', 'timer-critical', 'timer-done');
        if (pct >= 100) {
            fill.classList.add('timer-done');
        } else if (pct >= 90) {
            fill.classList.add('timer-critical');
        } else if (pct >= 70) {
            fill.classList.add('timer-warn');
        }
    }

    // 全域 1 秒定時器：更新所有進度條
    setInterval(() => {
        document.querySelectorAll('.timer-progress-bar').forEach(bar => {
            updateTimerProgressBar(bar);
        });
    }, 1000);

    // ======== 渲染不同類型的內容 ========
    function renderContentText(note, parsedImageUrl, extractedYtUrl) {
        if (!note.content) return '';

        let text = String(note.content).trim();

        // 如果已經獨立顯示了圖片或影片，就將其 URL 從內文中剝離，避免重複顯示又醜
        if (parsedImageUrl && !note.imageUrl && text.includes(parsedImageUrl)) {
            text = text.replace(parsedImageUrl, '').trim();
        }
        if (extractedYtUrl && text.includes(extractedYtUrl)) {
            text = text.replace(extractedYtUrl, '').trim();
        }

        let previewHtml = '';
        if (note.linkPreviewData && /^https?:\/\//i.test(note.linkPreviewData.url)) {
            const data = note.linkPreviewData;
            if (data.originalMatch && text.includes(data.originalMatch)) {
                text = text.replace(data.originalMatch, '').trim();
            } else if (text.includes(data.url)) {
                text = text.replace(data.url, '').trim();
            }
            
            previewHtml = `<a href="${escapeHtml(data.url)}" target="_blank" class="link-preview-card" contenteditable="false">${data.image ? `<img src="${escapeHtml(data.image)}" class="link-preview-image" alt="Preview" draggable="false">` : ''}<div class="link-preview-content"><div class="link-preview-title">${escapeHtml(data.title)}</div>${data.description ? `<div class="link-preview-desc">${escapeHtml(data.description)}</div>` : ''}<div class="link-preview-meta">${data.favicon ? `<img src="${escapeHtml(data.favicon)}" class="link-preview-favicon" alt="" draggable="false" onerror="this.style.display='none'">` : ''}<span>${escapeHtml(data.domain)}</span></div></div></a>`;
        }

        // 如果剝離後沒剩文字且沒有預覽卡片，就直接不顯示文字區
        if (!text && !previewHtml) {
            return '';
        }

        if (note.role === 'ai') {
            const lines = text.split('\n');
            if (lines.length > 0) {
                const title = lines[0];
                const rest = lines.slice(1).join('\n');
                return `<div class="ai-note-header">${escapeHtml(title)}</div><div class="note-content-body">${escapeHtml(rest).replace(/\\n/g, '<br>')}</div>`;
            }
        }

        // === 待辦事項 Checklist 渲染 ===
        if (note.todoItems && Array.isArray(note.todoItems) && note.todoItems.length >= 2) {
            const doneCount = note.todoItems.filter(i => i.done).length;
            const totalCount = note.todoItems.length;
            const allDone = doneCount === totalCount;
            const progressPct = Math.round((doneCount / totalCount) * 100);
            
            const displayTitle = (note.todoTitle && note.todoTitle.trim() !== '') ? note.todoTitle.trim() : '待辦事項';
            const titleHtml = `<div class="todo-title">${escapeHtml(displayTitle)}</div>`;

            let itemsHtml = note.todoItems.map((item, idx) => {
                const checkedClass = item.done ? 'done' : '';
                const checkMark = item.done ? '<i class="fa-solid fa-check todo-check-mark"></i>' : '';
                return `<div class="todo-item ${checkedClass}" data-todo-index="${idx}" onclick="event.stopPropagation(); if(window.PostIt && PostIt.Note) PostIt.Note.toggleTodoItem(this.closest('.sticky-note').dataset.noteId, ${idx});">
                    <span class="todo-custom-checkbox">${checkMark}</span>
                    <span class="todo-text">${escapeHtml(item.text)}</span>
                </div>`;
            }).join('');

            const progressClass = allDone ? 'todo-progress-complete' : '';
            const completeEmoji = allDone ? ' 🎉' : '';
            const progressHtml = `<div class="todo-progress ${progressClass}">
                <div class="todo-progress-bar"><div class="todo-progress-fill" style="width: ${progressPct}%"></div></div>
                <span class="todo-progress-text">${doneCount}/${totalCount} 完成${completeEmoji}</span>
            </div>`;

            return `<div class="todo-checklist">${titleHtml}${itemsHtml}${progressHtml}</div>`;
        }

        switch (note.type) {
            case 'robotaxi_card':
                return typeof PostIt.RobotaxiCard !== 'undefined'
                    ? PostIt.RobotaxiCard.render(note)
                    : '<div class="robotaxi-card-shell"><div class="robotaxi-card-title">Robotaxi Active</div><div class="robotaxi-card-number">--</div></div>';

            case 'stock_card':
                // 從 cache 或 note 取出資料 (預設顯示載入中或基礎代碼)
                const sd = note.stockCardData || {};
                const symbol = sd.symbol || text || '???';
                const name = sd.name || 'Loading...';
                const currentPrice = Number.isFinite(sd.currentPrice) ? `$${sd.currentPrice.toFixed(2)}` : '--';
                
                // 計算漲跌
                const diff = Number(sd.priceChange) || 0;
                const pct = Number(sd.priceChangePercent) || 0;
                const isUp = diff >= 0;
                const trendClass = isUp ? 'up' : 'down';
                const trendIcon = isUp ? '<i class="fa-solid fa-arrow-trend-up"></i>' : '<i class="fa-solid fa-arrow-trend-down"></i>';
                const diffStr = diff > 0 ? `+` : ``; // 若小於0已經自帶負號
                const changeHtml = Number.isFinite(sd.priceChange) && Number.isFinite(sd.priceChangePercent) ?
                    `<div class="stock-card-price-change ${trendClass}">${trendIcon} ${diffStr}$${diff.toFixed(2)} (${diffStr}${pct.toFixed(2)}%)</div>` : '<div class="stock-card-price-change" hidden></div>';

                let statusIndicatorHtml = '';
                if (typeof PostIt !== 'undefined' && PostIt.StockAlert) {
                    const statusClass = PostIt.StockAlert.getAccessStatus() || sd.marketStatus || 'fetching';
                    const statusText = PostIt.StockAlert.statusLabel(statusClass);

                    let timeStr = '尚未取得更新';
                    if (sd.lastUpdated) {
                        const dt = new Date(sd.lastUpdated);
                        const pad = n => String(n).padStart(2, '0');
                        timeStr = `${dt.getFullYear()}-${pad(dt.getMonth()+1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
                    }
                    
                    statusIndicatorHtml = `
                    <div class="market-status-container">
                        <div class="market-status-indicator-wrapper">
                            <span class="market-status-indicator ${escapeHtml(statusClass)}"></span>
                            <div class="market-status-tooltip">${statusText}</div>
                        </div>
                        <div class="stock-card-timestamp-icon" data-symbol="${escapeHtml(symbol)}" onclick="if(window.PostIt && PostIt.StockAlert) { PostIt.StockAlert.manualRefresh(this.closest('.sticky-note').dataset.noteId, this.dataset.symbol, this); event.stopPropagation(); }">🕒
                            <div class="stock-card-timestamp-tooltip">最後抓取時間：${timeStr}</div>
                        </div>
                    </div>`;
                }

                // Recommendation Badge
                let recHtml = '';
                if (sd.recommendation) {
                    let recIcon = '';
                    if (sd.recommendation.includes('buy')) recIcon = '<i class="fa-solid fa-fire"></i> ';
                    else if (sd.recommendation.includes('sell')) recIcon = '<i class="fa-solid fa-arrow-down"></i> ';
                    else recIcon = '<i class="fa-solid fa-minus"></i> ';
                    
                    let recClass = 'hold';
                    if (sd.recommendation.includes('buy')) recClass = 'buy';
                    else if (sd.recommendation.includes('sell')) recClass = 'sell';
                    
                    recHtml = `<div class="stock-card-recommendation ${recClass}">${recIcon}${escapeHtml(sd.recommendation)}</div>`;
                }

                // 產生 Sparkline SVG 路徑
                let svgPath = '';
                let svgArea = '';
                if (sd.prices && sd.prices.length > 1) {
                    const prices = sd.prices;
                    const min = Math.min(...prices);
                    const max = Math.max(...prices);
                    const range = max - min || 1;
                    const width = 280;
                    const CHART_HEIGHT = 80;  // 繪圖區高度
                    const CHART_PADDING = 10; // 上下邊界
                    const DRAW_HEIGHT = CHART_HEIGHT - CHART_PADDING * 2;
                    
                    // 為了美觀，上下留點邊界，讓最高最低點不要貼死
                    
                    const step = width / (prices.length - 1);
                    
                    let points = [];
                    prices.forEach((p, i) => {
                        const x = i * step;
                        // 價格越大，y越小(越靠近上面)
                        const normalized = (p - min) / range;
                        const y = CHART_PADDING + DRAW_HEIGHT - (normalized * DRAW_HEIGHT);
                        points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
                    });
                    
                    const pathStr = `M${points.join(' L')}`;
                    svgPath = `<path class="stock-card-sparkline-path" d="${pathStr}"></path>`;
                    
                    // Area (封閉路徑，用 inline fill 引用獨立 gradient ID)
                    const areaStr = `${pathStr} L${width},${CHART_HEIGHT} L0,${CHART_HEIGHT} Z`;
                    const gradientId = trendClass === 'up' ? `gradient-up-${escapeHtml(note.id)}` : `gradient-down-${escapeHtml(note.id)}`;
                    svgArea = `<path class="stock-card-sparkline-area" d="${areaStr}" fill="url(#${gradientId})"></path>`;
                }

                // 取出的最後一個價格位置用來放呼吸燈（使用與 sparkline 相同的常數）
                let pulseDotTop = '0px';
                if (sd.prices && sd.prices.length > 0) {
                    const lastP = sd.prices[sd.prices.length - 1];
                    const min = Math.min(...sd.prices);
                    const max = Math.max(...sd.prices);
                    const range = max - min || 1;
                    const CHART_PADDING_DOT = 10;
                    const DRAW_HEIGHT_DOT = 60; // 80 - 10*2
                    const normalized = (lastP - min) / range;
                    const y = CHART_PADDING_DOT + DRAW_HEIGHT_DOT - (normalized * DRAW_HEIGHT_DOT);
                    pulseDotTop = `${y.toFixed(1)}px`;
                }

                const logoHtml = sd.logo ? `<img src="${escapeHtml(sd.logo)}" class="stock-card-logo" alt="${escapeHtml(symbol)}">` : `<div class="stock-card-logo"></div>`;
                const watermarkHtml = sd.logo ? `<div style="position:absolute; top:0; left:0; width:100%; height:100%; overflow:hidden; border-radius:16px; pointer-events:none; z-index:0;"><img src="${escapeHtml(sd.logo)}" class="stock-card-watermark" alt="watermark"></div>` : '';

                const alerts = PostIt.Note.stockAlertsFor(note);
                const watchingAlerts = alerts.filter(a => a.status === 'watching');
                
                // Active Alert Button (Slide up from bottom on hover)
                let alertBtnHtml = '';
                if (watchingAlerts.length === 1) {
                    const alertData = watchingAlerts[0];
                    const targetPrice = alertData.targetPrice || '';
                    const condition = alertData.condition || '>=';
                    const condIcon = condition === '>=' ? '📈' : '📉';
                    const condText = condition === '>=' ? '漲破' : '跌破';
                    const btnClass = condition === '>=' ? 'alert-up' : 'alert-down';
                    
                    const hasToast = alertData.options?.toast !== false;
                    const hasSound = alertData.options?.sound !== false;
                    const hasTts = alertData.options?.tts !== false;
                    
                    let optIcons = '<i class="fa-solid fa-gear" style="margin-right:6px;" title="修改設定"></i>';
                    if (hasSound || hasTts) optIcons += '<i class="fa-solid fa-volume-high" style="margin-right:6px;" title="鈴聲/語音"></i>';
                    if (hasToast) optIcons += '<i class="fa-solid fa-message" title="彈出通知"></i>';

                    alertBtnHtml = `
                    <button class="stock-card-active-alert-btn ${btnClass}" onclick="if(window.PostIt && PostIt.StockCardUI) PostIt.StockCardUI.openFocusMode(this.closest('.sticky-note').dataset.noteId, event)">
                        <span style="display:flex; align-items:center; gap:6px;"><i class="fa-solid fa-bell"></i> 監控中: ${condIcon} ${condText} $${escapeHtml(targetPrice)}</span>
                        <span style="opacity:0.9; font-size:0.9em; font-weight:normal;">${optIcons}</span>
                    </button>`;
                } else if (watchingAlerts.length > 1) {
                    // 多重警報 UI
                    alertBtnHtml = `
                    <button class="stock-card-active-alert-btn alert-up" style="background: linear-gradient(135deg, #10b981 0%, #3b82f6 100%);" onclick="if(window.PostIt && PostIt.StockCardUI) PostIt.StockCardUI.openFocusMode(this.closest('.sticky-note').dataset.noteId, event)">
                        <span style="display:flex; align-items:center; gap:6px;"><i class="fa-solid fa-bell"></i> 監控中: ${watchingAlerts.length} 個警報條件</span>
                        <span style="opacity:0.9; font-size:0.9em; font-weight:normal;"><i class="fa-solid fa-list-ul"></i></span>
                    </button>`;
                }

                // 正面 HTML
                const frontHtml = `
                    <div class="stock-card-front" data-details-time="${Number(sd.detailsUpdatedAt) || 0}">
                        ${watermarkHtml}
                        ${recHtml}
                        <div class="stock-card-header">
                            <div class="stock-card-logo-container">
                                ${logoHtml}
                                <div class="stock-card-symbol-info">
                                    <div class="stock-card-symbol">${escapeHtml(symbol)}</div>
                                    <div class="stock-card-company-name">${escapeHtml(name)}</div>
                                </div>
                            </div>
                        </div>

                        <div class="stock-card-price-section">
                            <div class="stock-card-current-price">
                                <span class="price-text">${currentPrice}</span>
                                ${statusIndicatorHtml}
                            </div>
                            ${changeHtml}
                        </div>

                        <div class="stock-card-chart-container">
                            <svg class="stock-card-sparkline ${trendClass}" viewBox="0 0 280 80" preserveAspectRatio="none">
                                <defs>
                                    <linearGradient id="gradient-up-${escapeHtml(note.id)}" x1="0" y1="0" x2="0" y2="1">
                                        <stop offset="0%" stop-color="#10b981" stop-opacity="0.3"></stop>
                                        <stop offset="100%" stop-color="#10b981" stop-opacity="0"></stop>
                                    </linearGradient>
                                    <linearGradient id="gradient-down-${escapeHtml(note.id)}" x1="0" y1="0" x2="0" y2="1">
                                        <stop offset="0%" stop-color="#ef4444" stop-opacity="0.3"></stop>
                                        <stop offset="100%" stop-color="#ef4444" stop-opacity="0"></stop>
                                    </linearGradient>
                                </defs>
                                ${svgArea}
                                ${svgPath}
                            </svg>
                            <div class="stock-card-pulse-dot" style="top: ${pulseDotTop};"></div>
                            ${watchingAlerts.length === 0 ? `<button class="stock-card-set-alert-btn" onclick="if(window.PostIt && PostIt.StockCardUI) PostIt.StockCardUI.openFocusMode(this.closest('.sticky-note').dataset.noteId, event)">🔔 設定警報</button>` : ''}
                        </div>

                        <div class="stock-card-metrics-grid">
                            <div class="stock-card-metric-item">
                                <span class="stock-card-metric-label">Market Cap</span>
                                <span class="stock-card-metric-value">${sd.marketCap ? (sd.marketCap / 1000).toFixed(2) + 'B' : '--'}</span><!-- marketCap 單位：百萬美元（來自 Finnhub API），除以 1000 得到十億(B) -->
                            </div>
                            <div class="stock-card-metric-item">
                                <span class="stock-card-metric-label">P/E Ratio</span>
                                <span class="stock-card-metric-value">${Number.isFinite(sd.peRatio) ? sd.peRatio.toFixed(1) : '--'}</span>
                            </div>
                            <div class="stock-card-metric-item">
                                <span class="stock-card-metric-label">52W High</span>
                                <span class="stock-card-metric-value">${Number.isFinite(sd.high52) ? '$' + sd.high52.toFixed(2) : '--'}</span>
                            </div>
                            <div class="stock-card-metric-item">
                                <span class="stock-card-metric-label">52W Low</span>
                                <span class="stock-card-metric-value">${Number.isFinite(sd.low52) ? '$' + sd.low52.toFixed(2) : '--'}</span>
                            </div>
                        </div>
                        <div class="stock-card-alert-wrapper">${alertBtnHtml}</div>
                    </div>
                `;

                // 產生現有警報清單 HTML
                let alertsListHtml = '';
                if (alerts.length > 0) {
                    alertsListHtml = '<div class="sc-alerts-list">';
                    alerts.forEach(a => {
                        const icon = a.condition === '>=' ? '📈' : '📉';
                        const t = a.condition === '>=' ? '漲破' : '跌破';
                        let optStr = '';
                        if (a.options?.toast !== false) optStr += '💬';
                        if (a.options?.sound !== false || a.options?.tts !== false) optStr += '🔊';
                        
                        let statusStr = a.status === 'watching' ? '<span class="sc-alert-badge watching">監控中</span>' : '<span class="sc-alert-badge triggered">已觸發</span>';
                        
                        alertsListHtml += `
                            <div class="sc-alert-item">
                                <div class="sc-alert-info">
                                    <span class="sc-alert-icon">${icon}</span>
                                    <span>${t} <b>$${escapeHtml(a.targetPrice)}</b></span>
                                    <span class="sc-alert-opts">${optStr}</span>
                                    ${statusStr}
                                </div>
                                <button class="sc-alert-delete-btn" title="刪除警報" data-alert-id="${escapeHtml(a.id)}" onclick="if(window.PostIt && PostIt.StockCardUI) PostIt.StockCardUI.deleteAlert(this.closest('.sticky-note').dataset.noteId, this.dataset.alertId, event)"><i class="fa-solid fa-trash"></i></button>
                            </div>
                        `;
                    });
                    alertsListHtml += '</div>';
                }

                // 背面 HTML
                const backHtml = `
                    <div class="stock-card-back">
                        <div class="sc-back-side">
                            <div class="sc-back-header">
                                <div class="sc-back-title">🔔 股價警報設定</div>
                                <button class="sc-close-btn" onclick="if(window.PostIt && PostIt.StockCardUI) PostIt.StockCardUI.closeFocusMode()">✕</button>
                            </div>
                            
                            <div class="sc-alerts-list-container">
                                ${alertsListHtml}
                            </div>

                            <div class="sc-add-alert-section">
                                <div class="sc-setting-group" style="margin-bottom:8px;">
                                    <div class="sc-price-wrapper">
                                    <span>$</span>
                                    <input type="number" class="sc-price-input" id="sc-target-price-${escapeHtml(note.id)}" placeholder="目標價" step="0.01" oninput="if(window.PostIt && PostIt.StockCardUI) PostIt.StockCardUI.handlePriceInput(this.closest('.sticky-note').dataset.noteId, this.value)">
                                </div>
                            </div>

                            <div class="sc-setting-group" style="margin-bottom:8px;">
                                <div class="sc-toggle-row">
                                    <button class="sc-cond-btn up" id="sc-cond-up-${escapeHtml(note.id)}" onclick="if(window.PostIt && PostIt.StockCardUI) PostIt.StockCardUI.setCondition(this.closest('.sticky-note').dataset.noteId, '>=')">📈 漲破 (>=)</button>
                                    <button class="sc-cond-btn down" id="sc-cond-down-${escapeHtml(note.id)}" onclick="if(window.PostIt && PostIt.StockCardUI) PostIt.StockCardUI.setCondition(this.closest('.sticky-note').dataset.noteId, '<=')">📉 跌破 (<=)</button>
                                </div>
                            </div>

                            <div class="sc-switches">
                                <label class="sc-switch-item">
                                    <input type="checkbox" id="sc-opt-toast-${escapeHtml(note.id)}" checked> 彈出通知 (Toast)
                                </label>
                                <label class="sc-switch-item">
                                    <input type="checkbox" id="sc-opt-sound-${escapeHtml(note.id)}" checked> 警報鈴聲 🔊
                                </label>
                                <label class="sc-switch-item">
                                    <input type="checkbox" id="sc-opt-tts-${escapeHtml(note.id)}" checked> AI 語音 (TTS)
                                </label>
                            </div>

                            <div class="sc-action-row" style="margin-top:10px;">
                                <button class="sc-btn sc-btn-save" onclick="if(window.PostIt && PostIt.StockCardUI) PostIt.StockCardUI.addAlert(this.closest('.sticky-note').dataset.noteId)">➕ 新增並監控</button>
                            </div>
                        </div>
                    </div>
                `;

                return frontHtml + backHtml;

            case 'url':
                // 嘗試顯示漂亮的連結
                try {
                    const url = new URL(text);
                    if (!['https:', 'http:'].includes(url.protocol)) return escapeHtml(text) + previewHtml;
                    return `<a href="${escapeHtml(text)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(text)}">${escapeHtml(url.hostname + url.pathname)}</a>` + previewHtml;
                } catch {
                    return escapeHtml(text) + previewHtml;
                }

            case 'image':
                // 已經分流處理了，這裡當作字串直接回傳 (若意外進入此區塊)
                return escapeHtml(text).replace(/\n/g, '<br>') + previewHtml;

            default:
                return escapeHtml(text).replace(/\n/g, '<br>') + previewHtml;
        }
    }

    // ======== 開始編輯 ========
    function startEditing(noteEl, noteId) {
        if (PostIt.Drag.getIsDragging()) return;

        const contentEl = noteEl.querySelector('.note-content');
        if (!contentEl) return;

        // 如果 note 還在 cache 中（可能是新建立尚未同步），允許繼續
        const note = PostIt.Note.getNote(noteId);
        const sourceBoard = PostIt.YjsSync.getNotesMap();
        if (!note || !sourceBoard) return;
        // AI/系統公告便利貼不支持直接文字竄改
        if (note && note.role === 'ai') return;

        // 如果已經在編輯狀態中，不要重新設定以免覆蓋使用者正在輸入的內容並導致游標重製跳動
        if (contentEl.getAttribute('contenteditable') === 'true') return;

        // 為了讓無文字的卡片能順利輸入文字，暫時移除相關 class
        noteEl.classList.remove('image-only', 'video-only');

        // ======== 準備要讓使用者編輯的純文字 ========
        let textForEditing = String(note?.content || '');
        let migratedUrl = null;

        // 如果是系統上傳的圖片貼紙，不該讓使用者在編輯框看到冗長的 URL 污染畫面
        if (note && note.type === 'image') {
            const urlMatch = textForEditing.match(/https?:\/\/[^\s]+\.(?:jpg|jpeg|png|gif|webp|svg|bmp)(?:\?[^\s]*)?/i) || textForEditing.match(/data:image\/[a-zA-Z0-9+]+;base64,[^\s]+/);
            if (urlMatch && textForEditing.includes(urlMatch[0])) {
                migratedUrl = urlMatch[0];
                textForEditing = textForEditing.replace(migratedUrl, '').trim();
            }
        }

        // 設為可編輯
        contentEl.setAttribute('contenteditable', 'true');
        // 用 innerText 保留換行符，並且使用濾掉 URL 後的乾淨文字
        contentEl.innerText = textForEditing;
        contentEl.focus();

        // 游標移到最後
        const range = document.createRange();
        range.selectNodeContents(contentEl);
        range.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);

        // 失焦時儲存
        const onBlur = async () => {
            contentEl.removeEventListener('blur', onBlur);
            contentEl.removeEventListener('keydown', onKeyDown);
            if (sourceBoard !== PostIt.YjsSync.getNotesMap()) return;
            contentEl.removeAttribute('contenteditable');
            // innerText 會保留 Shift+Enter 產生的換行
            const typedContent = contentEl.innerText.trim();
            let newContent = typedContent;

            // 針對舊版未攜帶 imageUrl 的相片，悄悄執行資料庫結構遷移
            if (migratedUrl && !note.imageUrl) {
                try {
                    // V3: 透過 Yjs 寫入 imageUrl
                    const yNotesMap = typeof PostIt.YjsSync !== 'undefined' ? PostIt.YjsSync.getNotesMap() : null;
                    if (yNotesMap) {
                        const yNote = yNotesMap.get(noteId);
                        if (yNote) yNote.set('imageUrl', migratedUrl);
                    }
                    // 此後 note.imageUrl 已存在，就不再依賴 content 欄位儲存 URL
                } catch (e) {
                    console.error('舊版相片遷移失敗:', e);
                    // 如果遷移失敗，為了確保照片不會就此人間蒸發，只好把 URL 塞回 content 保命
                    newContent = migratedUrl + (typedContent ? '\n' + typedContent : '');
                }
            }

            // 無論有沒有改，先把 DOM 恢復正確渲染 (Bug 3 修復)
            const simulatedNote = { ...note, content: newContent };
            if (migratedUrl && !note.imageUrl) simulatedNote.imageUrl = migratedUrl; // 即使等待重整前，也要確保畫面正確抓到 image

            const contentStr3 = String(newContent).trim();
            const urlMatch3 = contentStr3.match(/https?:\/\/[^\s]+\.(?:jpg|jpeg|png|gif|webp|svg|bmp)(?:\?[^\s]*)?/i) || contentStr3.match(/data:image\/[a-zA-Z0-9+]+;base64,[^\s]+/);
            const extractedUrl3 = urlMatch3 ? urlMatch3[0] : null;
            const parsedImageUrl = simulatedNote.imageUrl ? simulatedNote.imageUrl : 
                                   (simulatedNote.type === 'image' ? contentStr3 : extractedUrl3);
            
            const htmlText = renderContentText(simulatedNote, parsedImageUrl);
            contentEl.innerHTML = htmlText;
            
            // 重新評估 image-only class
            if (parsedImageUrl && !String(htmlText).replace(/<[^>]*>?/gm, '').trim()) {
                noteEl.classList.add('image-only');
            } else {
                noteEl.classList.remove('image-only');
            }
            
            // 偵測是否為純股票代碼 (例如 TSLA、tsla 或 $AAPL)
            const trimmedContent = newContent.trim();
            const stockMatch = trimmedContent.match(/^\$?([a-zA-Z]{1,5})$/);
            
            // 如果儲存的內容跟原始內容 (note.content) 相比有發生改變，或者符合股票代碼但還沒轉換
            if (newContent !== (note?.content || '') || (stockMatch && note?.type !== 'stock_card')) {
                
                if (stockMatch) {
                    const symbol = stockMatch[1].toUpperCase();
                    // 自動轉換為股票卡片 (強制扶正)
                    PostIt.Note.updateNote(noteId, { content: symbol, type: 'stock_card', rotation: 0, stockCardData: null });
                } else {
                    // 一般更新
                    PostIt.Note.updateContent(noteId, newContent);
                    // 若原本是 stock_card 但現在不是了，要把它還原成普通文字
                    if (note?.type === 'stock_card') {
                        PostIt.Note.updateNote(noteId, { type: 'text' });
                    }

                    // 智慧連結預覽偵測
                    const ytRegexForPreview = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})[^\s]*/i;
                    const generalUrlRegex = /(?:https?:\/\/)?(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}(?:\/[^\s]*)?/i;
                    const urlMatch = newContent.match(generalUrlRegex);
                    const isImageUrl = urlMatch ? urlMatch[0].match(/\.(?:jpg|jpeg|png|gif|webp|svg|bmp)(?:\?[^\s]*)?$/i) : false;

                    if (urlMatch && !ytRegexForPreview.test(urlMatch[0]) && !isImageUrl) {
                        let targetUrl = urlMatch[0];
                        if (!/^https?:\/\//i.test(targetUrl)) {
                            targetUrl = 'https://' + targetUrl;
                        }

                        if (!note.linkPreviewData || note.linkPreviewData.url !== targetUrl) {
                            if (window.PostIt.LinkPreview) {
                                window.PostIt.LinkPreview.fetchMetadata(targetUrl).then(meta => {
                                    if (sourceBoard !== PostIt.YjsSync.getNotesMap() || sourceBoard.get(noteId)?.get('content') !== newContent) return;
                                    if (meta) {
                                        meta.originalMatch = urlMatch[0];
                                        PostIt.Note.updateNote(noteId, { linkPreviewData: meta });
                                    } else {
                                        PostIt.Note.updateNote(noteId, { linkPreviewData: null });
                                    }
                                });
                            }
                        }
                    } else if (note.linkPreviewData && /^https?:\/\//i.test(note.linkPreviewData.url)) {
                        PostIt.Note.updateNote(noteId, { linkPreviewData: null });
                    }
                }
                
                // AI 背景語意解析
                if (typeof PostIt.AI !== 'undefined') {
                    const notesCache = PostIt.Note.getCache();
                    const otherNotesContext = Object.values(notesCache)
                        .filter(n => n.id !== noteId && n.content && n.eventTime)
                        .map(n => `- ${n.eventTime}: ${n.content.trim()}`)
                        .join('\n');
                    const aiResult = await PostIt.AI.parseIntent(newContent, otherNotesContext);
                    if (sourceBoard !== PostIt.YjsSync.getNotesMap() || sourceBoard.get(noteId)?.get('content') !== newContent) return;
                    if (aiResult && aiResult.hasIntent) {
                        PostIt.Note.updateReminderLogic(noteId, aiResult);
                        if (aiResult.conflictWarning) {
                            showToast('⚠️ 行程衝突警告：\n' + aiResult.conflictWarning, 'error', null, 10000);
                        }
                    } else if (aiResult && aiResult.hasIntent === false && !aiResult.error) {
                        PostIt.Note.updateReminderLogic(noteId, null);
                    }
                    // 股價提醒
                    if (aiResult && aiResult.hasStockAlert && aiResult.stockSymbol) {
                        PostIt.Note.updateStockAlert(noteId, {
                            symbol: aiResult.stockSymbol,
                            targetPrice: aiResult.stockTargetPrice || 0,
                            condition: aiResult.stockCondition || '>=',
                            status: 'watching',
                            reason: aiResult.stockAlertReason || ''
                        });
                        showToast(`📈 已設定監控 ${aiResult.stockSymbol}，目標 ${aiResult.stockCondition} $${aiResult.stockTargetPrice}`, 'success', null, 5000);
                        if (typeof PostIt.StockAlert !== 'undefined') {
                            PostIt.StockAlert.startPolling();
                        }
                    }
                    // 待辦事項提取
                    if (aiResult && aiResult.hasTodoItems && aiResult.todoItems && aiResult.todoItems.length >= 2) {
                        PostIt.Note.updateTodoItems(noteId, aiResult);
                        showToast(`✅ 已提取 ${aiResult.todoItems.length} 項待辦事項`, 'success', null, 3000);
                    } else if (aiResult && !aiResult.hasTodoItems && !aiResult.error) {
                        // 重新編輯後不再是待辦清單，清除舊資料
                        PostIt.Note.updateTodoItems(noteId, null);
                    }
                }
            }

        };

        // Escape 結束編輯，Shift+Enter 換行由瀏覽器原生處理
        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                contentEl.blur();
            }
        };

        contentEl.addEventListener('blur', onBlur);
        contentEl.addEventListener('keydown', onKeyDown);
    }

    // ======== 設定面板 ========
    function openSettings(noteId) {
        PostIt.Note.setActiveNoteId(noteId);
        const note = PostIt.Note.getNote(noteId);
        if (!note) return;

        // 更新顏色選擇器
        document.querySelectorAll('#color-picker .color-swatch').forEach((swatch) => {
            swatch.classList.toggle('active', swatch.dataset.color === note.color);
        });

        // 更新單卡樣式設定
        document.getElementById('card-font-family').value = note.fontFamily || '';
        const fontSizeInput = document.getElementById('card-font-size');
        fontSizeInput.value = note.fontSize || '';
        fontSizeInput.placeholder = PostIt.Settings.getAccountSettings().fontSize || '20';

        const fontColorInput = document.getElementById('card-font-color');
        const effective = PostIt.Settings.getEffective(note);
        fontColorInput.value = rgbaToHex(note.fontColor || effective.fontColor);

        // 顯示面板
        const nsModal = document.getElementById('note-settings');
        const nsOverlay = document.getElementById('settings-overlay');
        nsModal.classList.remove('hidden');
        nsModal.classList.add('visible');
        nsOverlay.classList.remove('hidden');
        nsOverlay.classList.add('visible');
        if (window.PostIt.LayerManager) window.PostIt.LayerManager.bringToFront(nsModal, nsOverlay);
    }

    function closeSettings() {
        PostIt.Note.setActiveNoteId(null);
        const nsModal = document.getElementById('note-settings');
        const nsOverlay = document.getElementById('settings-overlay');
        nsModal.classList.remove('visible');
        nsModal.classList.add('hidden');
        if (window.PostIt.LayerManager) window.PostIt.LayerManager.remove(nsModal);
        nsOverlay.classList.remove('visible');
        nsOverlay.classList.add('hidden');
    }

    // ======== 清空白板 DOM ========
    function clearBoard() {
        PostIt.Stamp?.exitStampMode();
        lastRenderedBoard = null;
        document.querySelectorAll('.sticky-note').forEach(el => el.remove());
        updateNoteCount();
    }

    // ======== 更新貼紙計數 ========
    function updateNoteCount() {
        const count = PostIt.Note.getCount();
        const el = document.getElementById('note-count');
        if (el) el.textContent = `${count} / 50`;

        // FAB 狀態
        const fab = document.getElementById('fab-add');
        if (count >= 50) {
            fab.classList.add('disabled');
        } else {
            fab.classList.remove('disabled');
        }
    }

    // ======== Toast 通知 ========
    function showToast(message, type = 'info', action = null, duration = 4000, position = null) {
        // 移除既有 toast
        const existing = document.querySelector('.toast');
        if (existing) existing.remove();

        const toast = document.createElement('div');
        toast.className = `toast ${type}`;
        
        const msgSpan = document.createElement('span');
        msgSpan.textContent = message;
        msgSpan.style.whiteSpace = 'pre-line';
        toast.appendChild(msgSpan);

        // 如果有傳入動作（例如復原）
        if (action) {
            const btn = document.createElement('button');
            btn.className = 'toast-action-btn';
            btn.textContent = action.label;
            btn.addEventListener('click', () => {
                toast.classList.remove('visible');
                clearTimeout(toastTimer);
                setTimeout(() => toast.remove(), 400);
                action.onClick();
            });
            toast.appendChild(btn);
        }

        if (position) {
            toast.classList.add('toast-custom-pos');
            toast.style.left = `${position.x + 15}px`;
            toast.style.top = `${position.y + 15}px`;
            toast.style.bottom = 'auto';
        }

        document.body.appendChild(toast);

        // 觸發動畫
        requestAnimationFrame(() => {
            toast.classList.add('visible');
        });

        // 自動消失或等待使用者互動
        clearTimeout(toastTimer);
        if (duration > 0) {
            toastTimer = setTimeout(() => {
                toast.classList.remove('visible');
                setTimeout(() => toast.remove(), 400);
            }, duration);
        } else {
            // duration為0時，直到使用者按下任意鍵或點擊才關閉
            const closeHandler = () => {
                toast.classList.remove('visible');
                setTimeout(() => toast.remove(), 400);
                document.removeEventListener('keydown', closeHandler);
                document.removeEventListener('mousedown', closeHandler);
            };
            setTimeout(() => {
                document.addEventListener('keydown', closeHandler);
                document.addEventListener('mousedown', closeHandler);
            }, 100);
        }
    }

    // ======== 工具函式 ========
    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function formatTimestamp(ts) {
        if (!ts) return '';
        let d;
        if (ts.toDate) d = ts.toDate();
        else if (ts.seconds) d = new Date(ts.seconds * 1000);
        else d = new Date(ts);
        const month = d.getMonth() + 1;
        const day = d.getDate();
        const hours = d.getHours().toString().padStart(2, '0');
        const mins = d.getMinutes().toString().padStart(2, '0');
        return `${month}/${day} ${hours}:${mins}`;
    }

    // ======== 燈箱操作 ========
    function openLightbox(url) {
        const lightbox = document.getElementById('lightbox-overlay');
        const img = document.getElementById('lightbox-image');
        if (lightbox && img) {
            img.src = url;
            // 每次開啟燈箱前先重置右鍵選單
            const ctxMenu = document.getElementById('lightbox-context-menu');
            if (ctxMenu) ctxMenu.classList.add('hidden');
            lightbox.classList.remove('hidden');
            // force reflow
            void lightbox.offsetWidth;
            lightbox.classList.add('visible');
            if (window.PostIt && window.PostIt.LayerManager) {
                window.PostIt.LayerManager.bringToFront(lightbox, lightbox);
            }
        }
    }

    function closeLightbox() {
        const lightbox = document.getElementById('lightbox-overlay');
        if (lightbox) {
            // 關閉時也重置右鍵選單
            const ctxMenu = document.getElementById('lightbox-context-menu');
            if (ctxMenu) ctxMenu.classList.add('hidden');
            lightbox.classList.remove('visible');
            setTimeout(() => {
                lightbox.classList.add('hidden');
                document.getElementById('lightbox-image').src = '';
            }, 300);
            if (window.PostIt && window.PostIt.LayerManager) {
                window.PostIt.LayerManager.remove(lightbox);
            }
            // 恢復所有群組卡片的升起狀態
            document.querySelectorAll('.group-expanded-lifted').forEach(node => {
                node.classList.remove('group-expanded-lifted');
            });
        }
    }

    function isLightboxOpen() {
        const lightbox = document.getElementById('lightbox-overlay');
        return lightbox && lightbox.classList.contains('visible');
    }

    // ======== 圖片右鍵自動複製（非群組貼紙用） ========
    function handleImageRightClick(e, noteEl, imageUrl) {
        const noteId = noteEl.dataset.noteId;
        const note = PostIt.Note.getNote(noteId);

        // 如果是群組內的貼紙，不攔截（讓群組的 contextmenu 處理）
        if (note && note.groupId) return;

        // 群組展開中也不攔截，讓 group.js 的 onContextMenu 處理收合
        if (typeof PostIt.Group !== 'undefined' && PostIt.Group.isExpanded && PostIt.Group.isExpanded()) return;

        e.preventDefault();
        e.stopPropagation();
        
        const position = { x: e.clientX, y: e.clientY };
        copyImageToClipboard(imageUrl, position);
    }

    // ======== 統一圖片複製邏輯 ========
    // CORS 已在 Firebase Storage 設定完成
    // 使用 ClipboardItem + Promise<Blob> 確保 clipboard.write()
    // 在使用者手勢的同步上下文中執行
    function copyImageToClipboard(imageUrl, position = null) {
        // 將 fetch 包裝成 Promise<Blob>，同步傳入 ClipboardItem
        const pngBlobPromise = (async () => {
            const response = await fetch(imageUrl);
            const blob = await response.blob();
            // Clipboard API 只接受 image/png
            if (blob.type === 'image/png') return blob;
            // 非 PNG（如 JPEG）需轉換
            const bitmap = await createImageBitmap(blob);
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(bitmap, 0, 0);
            return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        })();

        navigator.clipboard.write([
            new ClipboardItem({ 'image/png': pngBlobPromise })
        ]).then(() => {
            showToast('已複製', 'success', null, 1000, position);
        }).catch(err => {
            console.error('[Copy] 複製失敗:', err);
            showToast('複製失敗', 'error', null, 4000, position);
        });
    }

    // ======== 視窗 resize 時重新計算貼紙位置 ========
    function handleResize() {
        const notes = PostIt.Note.getCache();
        Object.values(notes).forEach((note) => {
            const noteEl = document.querySelector(`[data-note-id="${note.id}"]`);
            if (noteEl && !noteEl.classList.contains('dragging')) {
                const boardRect = boardEl.getBoundingClientRect();
                noteEl.style.left = ((note.x / 100) * boardRect.width) + 'px';
                noteEl.style.top = ((note.y / 100) * boardRect.height) + 'px';
            }
        });
    }

    // 監聽 resize
    let resizeTimer;
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(handleResize, 150);
    });

    // 監聽 fullscreen 解決影片放大縮小時版面錯亂與 Safari 旋轉跑版 Bug
    document.addEventListener('fullscreenchange', () => {
        const fsElement = document.fullscreenElement || document.webkitFullscreenElement;
        if (fsElement && fsElement.tagName === 'IFRAME') {
            const noteEl = fsElement.closest('.sticky-note');
            if (noteEl) {
                noteEl.dataset.fsTransform = noteEl.style.transform || 'none';
                noteEl.style.transform = 'none'; // 暫時移除旋轉避免滿版跑版
            }
        } else {
            // 退出時還原旋轉
            document.querySelectorAll('.sticky-note[data-fs-transform]').forEach(el => {
                el.style.transform = el.dataset.fsTransform;
                el.removeAttribute('data-fs-transform');
            });
            // 強制重算座標兩次以防過渡動畫干擾
            setTimeout(handleResize, 100);
            setTimeout(handleResize, 400);
        }
    });

    // ======== DOM Ready ========
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // ======== 多白板：側邊欄渲染 ========
    function renderSidebar(boards, activeBoardId) {
        // 同步更新全域鬧鐘系統
        if(typeof PostIt.Alarm !== 'undefined') {
            PostIt.Alarm.initGlobalListeners(boards);
        }

        const listEl = document.getElementById('sidebar-board-list');
        if (!listEl) return;
        listEl.innerHTML = '';

        // 依 order 排序
        const sorted = Object.values(boards).sort((a, b) => (a.order || 0) - (b.order || 0));

        sorted.forEach(board => {
            const isShared = board.members && board.members.length > 1;
            const item = document.createElement('div');
            item.className = 'sidebar-board-item' + (board.id === activeBoardId ? ' active' : '');
            item.dataset.boardId = board.id;
            item.style.setProperty('--board-color', board.color || '#4A90D9');
            item.title = board.name || '白板';

            item.innerHTML = `
                <span class="sidebar-board-icon">${escapeHtml(board.icon || '📋')}</span>
                <span class="sidebar-board-name">${escapeHtml(board.name || '白板')}</span>
                ${isShared ? '<i class="fa-solid fa-user-group board-shared-icon" title="共用白板"></i>' : ''}
                <div class="online-indicator" style="display: none;" title="有成員在線"></div>
                <button class="sidebar-board-edit" title="編輯"><i class="fa-solid fa-ellipsis"></i></button>
            `;

            // 點擊切換白板
            item.addEventListener('click', (e) => {
                if (e.target.closest('.sidebar-board-edit')) return;
                if (board.id !== PostIt.BoardModel.getActive()) {
                    PostIt.BoardModel.setActive(board.id);
                }
                
                // 收合手機版側邊欄
                const boardSidebar = document.getElementById('board-sidebar');
                const mobileOverlay = document.getElementById('mobile-sidebar-overlay');
                if (boardSidebar) boardSidebar.classList.remove('mobile-open');
                if (mobileOverlay) mobileOverlay.classList.remove('active');
            });

            // 編輯按鈕
            const editBtn = item.querySelector('.sidebar-board-edit');
            editBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                openBoardModal(board.id);
            });

            listEl.appendChild(item);
        });
    }

    // ======== 多白板：白板切換 ========
    function onBoardSwitch(boardId) {
        PostIt.Alarm.cleanup();
        PostIt.StockAlert.cleanup();
        // 1. 清空現有白板
        PostIt.Note.cleanup();
        clearBoard();

        // 2. 清空圖釘連線 SVG
        const svgEl = document.getElementById('connections-svg');
        if (svgEl) {
            svgEl.querySelectorAll('[data-conn-id]').forEach(g => g.remove());
        }

        if (!boardId) { PostIt.Connect.stop(); return; }
        // 3. 重新訂閱新白板的資料
        PostIt.Note.subscribe(renderNotes, renderOnlineUsers);

        // 4. 重新載入圖釘連線
        if (typeof PostIt.Connect !== 'undefined') PostIt.Connect.start();

        // 5. 更新側邊欄 UI
        const boards = PostIt.BoardModel.getAll();
        renderSidebar(boards, boardId);

        // 6. 顯示 Toast
        const board = PostIt.BoardModel.getBoard(boardId);
        if (board) {
            showToast(`已切換至「${board.icon} ${board.name}」`, 'info');
        }
    }

    // ======== 多白板：白板管理 Modal ========
    let editingBoardId = null;

    function openBoardModal(boardId = null) {
        editingBoardId = boardId;
        const modal = document.getElementById('board-modal');
        const overlay = document.getElementById('board-modal-overlay');
        const title = document.getElementById('board-modal-title');
        const nameInput = document.getElementById('board-name-input');
        const deleteBtn = document.getElementById('btn-delete-board');

        if (boardId) {
            // 編輯模式
            const board = PostIt.BoardModel.getBoard(boardId);
            title.innerHTML = '<i class="fa-solid fa-pen"></i> 編輯白板';
            nameInput.value = board ? board.name : '';
            deleteBtn.style.display = (boardId === PostIt.BoardModel.getDefaultBoardId()) ? 'none' : 'inline-flex';

            // 預選圖示
            document.querySelectorAll('#board-icon-picker .board-icon-option').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.icon === (board?.icon || '📌'));
            });
            // 預選顏色
            document.querySelectorAll('#board-color-picker .board-color-option').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.color === (board?.color || '#4A90D9'));
            });
        } else {
            // 新增模式
            title.innerHTML = '<i class="fa-solid fa-chalkboard"></i> 新增白板';
            nameInput.value = '';
            deleteBtn.style.display = 'none';
            // 重置選擇
            document.querySelectorAll('#board-icon-picker .board-icon-option').forEach((btn, i) => {
                btn.classList.toggle('active', i === 0);
            });
            document.querySelectorAll('#board-color-picker .board-color-option').forEach((btn, i) => {
                btn.classList.toggle('active', i === 0);
            });
        }

        modal.classList.add('visible');
        overlay.classList.add('visible');
        if (window.PostIt.LayerManager) window.PostIt.LayerManager.bringToFront(modal, overlay);
        nameInput.focus();
    }

    function closeBoardModal() {
        editingBoardId = null;
        const modal = document.getElementById('board-modal');
        if (modal) {
            modal.classList.remove('visible');
            if (window.PostIt.LayerManager) window.PostIt.LayerManager.remove(modal);
        }
        document.getElementById('board-modal-overlay').classList.remove('visible');
    }

    // ======== 套用字型樣式到貼紙 ========
    function applyNoteStyle(el, note) {
        const style = PostIt.Settings.getEffective(note);
        const contentEl = el.querySelector('.note-content');
        
        // Stock Card 專屬樣式判定
        if (note.type === 'stock_card') {
            el.classList.add('stock-card-note');
            if (contentEl) {
                // Stock Card 必須使用預設字體，不可套用手寫字型
                contentEl.style.fontFamily = "'Inter', sans-serif";
                contentEl.style.color = ''; // 讓 CSS 來決定字體顏色 (因應 Dark mode 等)
                contentEl.style.fontSize = ''; // 使用預設大小
            }
            return; // 直接返回，不要執行後續的文字便利貼樣式設定
        } else {
            el.classList.remove('stock-card-note');
        }

        if (!contentEl) return;

        contentEl.style.fontFamily = `'${style.fontFamily}', cursive`;
        contentEl.style.fontSize = style.fontSize + 'px';
        contentEl.style.color = style.fontColor;
    }

    // ======== 帳號控制台事件 ========
    function bindAccountSettingsEvents() {
        const modal = document.getElementById('account-modal');
        const overlay = document.getElementById('account-modal-overlay');
        const btnOpen = document.getElementById('btn-account-settings');
        const btnClose = document.getElementById('btn-close-account');
        const btnSave = document.getElementById('btn-save-account-settings');
        const btnReset = document.getElementById('btn-reset-account-settings');
        const fontFamily = document.getElementById('account-font-family');
        const fontSize = document.getElementById('account-font-size');
        const fontSizeValue = document.getElementById('account-font-size-value');
        const fontColorCustom = document.getElementById('account-font-color-custom');
        const previewText = document.getElementById('settings-preview-text');
        const previewBg = document.getElementById('settings-preview');

        let selectedFontColor = 'rgba(0,0,0,0.78)';
        let selectedNoteColor = '#FFF176';

        let accountDialogVersion = 0;
        const tokenInput = document.getElementById('account-external-api-token');
        const tokenButton = document.getElementById('btn-test-external-token');

        async function checkEnteredToken() {
            const version = accountDialogVersion;
            const candidate = tokenInput.value.trim();
            const result = await PostIt.StockAlert.testApiToken(candidate);
            if (version !== accountDialogVersion || candidate !== tokenInput.value.trim()) return null;
            return { ...result, candidate };
        }

        function openAccountModal() {
            accountDialogVersion++;
            const settings = PostIt.Settings.getAccountSettings();

            // 填充當前值
            fontFamily.value = settings.fontFamily || 'Caveat';
            fontSize.value = settings.fontSize || 20;
            fontSizeValue.textContent = (settings.fontSize || 20) + 'px';
            selectedFontColor = settings.fontColor || 'rgba(0,0,0,0.78)';
            selectedNoteColor = settings.defaultNoteColor || 'random';

            // 填充選定的背景
            const bgImageInput = document.getElementById('account-bg-image-url');
            if (bgImageInput) bgImageInput.value = settings.boardBgImage || '';

            // 填充 AI 引擎
            const aiEngineSelect = document.getElementById('account-ai-engine');
            const aiEngine = (typeof PostIt.Settings.getAiEngine === 'function') ? PostIt.Settings.getAiEngine() : 'gemini';
            if (aiEngineSelect) {
                aiEngineSelect.value = aiEngine;
                const geminiGroup = document.getElementById('ai-engine-gemini-group');
                const minimaxGroup = document.getElementById('ai-engine-minimax-group');
                if (geminiGroup && minimaxGroup) {
                    geminiGroup.style.display = aiEngine === 'gemini' ? 'block' : 'none';
                    minimaxGroup.style.display = aiEngine === 'minimax' ? 'block' : 'none';
                }
                aiEngineSelect.onchange = (e) => {
                    const engine = e.target.value;
                    if (geminiGroup && minimaxGroup) {
                        geminiGroup.style.display = engine === 'gemini' ? 'block' : 'none';
                        minimaxGroup.style.display = engine === 'minimax' ? 'block' : 'none';
                    }
                };
            }

            // 填充 AI 金鑰
            const aiKeyInput = document.getElementById('account-ai-key');
            aiKeyInput.value = PostIt.Settings.getAiKey();

            // 填充 MiniMax 金鑰
            const minimaxKeyInput = document.getElementById('account-minimax-key');
            if (minimaxKeyInput && typeof PostIt.Settings.getMinimaxKey === 'function') {
                minimaxKeyInput.value = PostIt.Settings.getMinimaxKey();
            }

            // 填充好物報報 API Token
            const externalTokenInput = document.getElementById('account-external-api-token');
            if (externalTokenInput && typeof PostIt.StockAlert !== 'undefined') {
                externalTokenInput.value = PostIt.StockAlert.getApiToken();
            }

            // 填充 Ollama 設定
            const ollamaSettings = PostIt.Settings.getOllamaSettings();
            const ollamaEnable = document.getElementById('account-ollama-enable');
            const ollamaUrl = document.getElementById('account-ollama-url');
            const ollamaModel = document.getElementById('account-ollama-model');
            const ollamaGroup = document.getElementById('ollama-settings-group');
            if (ollamaEnable && ollamaUrl && ollamaModel && ollamaGroup) {
                ollamaEnable.checked = ollamaSettings.enableFallback;
                ollamaUrl.value = ollamaSettings.url || 'http://localhost:11434';
                ollamaModel.value = ollamaSettings.model || '';
                ollamaGroup.style.display = ollamaSettings.enableFallback ? 'flex' : 'none';
                
                // 動態連動開關顯示
                ollamaEnable.onchange = (e) => {
                    ollamaGroup.style.display = e.target.checked ? 'flex' : 'none';
                };
            }

            // 產生字體顏色色票
            renderFontColorSwatches();

            // 填充好物雷達開關狀態
            const dealRadarEnableCheckbox = document.getElementById('account-deal-radar-enable');
            const dealRadarSection = document.getElementById('deal-radar-toggle-section');
            if (dealRadarEnableCheckbox) {
                dealRadarEnableCheckbox.checked = PostIt.Settings.getDealRadarEnabled();
            }
            // 如果未授權，隱藏整個區塊並顯示提示
            if (dealRadarSection) {
                if (PostIt.Settings.isDealRadarAuthorized()) {
                    dealRadarSection.style.display = '';
                } else {
                    dealRadarSection.style.display = 'none';
                }
            }

            // 綁定好物報報 Token 按鈕
            const btnOpenTdealsToken = document.getElementById('btn-open-tdeals-token');
            if (btnOpenTdealsToken) {
                btnOpenTdealsToken.onclick = (e) => {
                    e.preventDefault();
                    window.open('https://smart.tdeals.cc/#/settings?tab=my-account', '_blank', 'noopener');
                };
            }

            if (tokenButton && tokenInput) {
                tokenButton.onclick = async () => {
                    tokenButton.disabled = btnSave.disabled = true;
                    tokenButton.textContent = '查詢報價中…';
                    try {
                        const result = await checkEnteredToken();
                        if (!result) return;
                        if (result.success) {
                            PostIt.StockAlert.setApiToken(result.candidate, true);
                            showToast('股票報價驗證成功，已套用 Token。', 'success');
                        } else {
                            showToast(result.msg, 'error', null, 8000);
                            tokenInput.focus();
                        }
                    } finally {
                        tokenButton.textContent = '驗證並套用';
                        tokenButton.disabled = btnSave.disabled = false;
                    }
                };
            }

            // 綁定 Gemini 測試按鈕
            const btnTestGemini = document.getElementById('btn-test-gemini');
            if (btnTestGemini) {
                btnTestGemini.onclick = async (e) => {
                    e.preventDefault();
                    const apiKeyInput = document.getElementById('account-ai-key');
                    const apiKey = apiKeyInput ? apiKeyInput.value : '';
                    if (!apiKey.trim()) {
                        showToast('請先填寫 Gemini API 金鑰', 'error');
                        return;
                    }
                    
                    const originalText = btnTestGemini.innerHTML;
                    btnTestGemini.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 測試中';
                    btnTestGemini.disabled = true;
                    
                    const result = await PostIt.AI.testGemini(apiKey.trim());
                    if (result.success) {
                        showToast(result.msg, 'success');
                    } else {
                        showToast(`測試失敗: ${result.msg}`, 'error', null, 6000);
                    }
                    
                    btnTestGemini.innerHTML = originalText;
                    btnTestGemini.disabled = false;
                };
            }

            // 綁定 MiniMax 測試按鈕
            const btnTestMinimax = document.getElementById('btn-test-minimax');
            if (btnTestMinimax) {
                btnTestMinimax.onclick = async (e) => {
                    e.preventDefault();
                    const apiKeyInput = document.getElementById('account-minimax-key');
                    const apiKey = apiKeyInput ? apiKeyInput.value : '';
                    if (!apiKey.trim()) {
                        showToast('請先填寫 MiniMax API 金鑰', 'error');
                        return;
                    }
                    
                    const originalText = btnTestMinimax.innerHTML;
                    btnTestMinimax.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 測試中';
                    btnTestMinimax.disabled = true;
                    
                    const result = await PostIt.AI.testMinimax(apiKey.trim());
                    if (result.success) {
                        showToast(result.msg, 'success');
                    } else {
                        showToast(`測試失敗: ${result.msg}`, 'error', null, 6000);
                    }
                    
                    btnTestMinimax.innerHTML = originalText;
                    btnTestMinimax.disabled = false;
                };
            }

            // 綁定 Ollama 測試按鈕
            const btnTestOllama = document.getElementById('btn-test-ollama');
            if (btnTestOllama) {
                btnTestOllama.onclick = async (e) => {
                    e.preventDefault();
                    if (!ollamaUrl.value || !ollamaModel.value) {
                        showToast('請先填寫網址與模型名稱再測試', 'error');
                        return;
                    }
                    if (!ollamaEnable.checked) {
                        showToast('請先打勾「啟用本地端備援」', 'error');
                        return;
                    }
                    
                    const originalText = btnTestOllama.innerHTML;
                    btnTestOllama.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 測試中';
                    btnTestOllama.disabled = true;
                    
                    const result = await PostIt.AI.testOllama(ollamaUrl.value.trim(), ollamaModel.value.trim());
                    if (result.success) {
                        showToast(result.msg, 'success');
                    } else {
                        showToast(`測試失敗: ${result.msg}`, 'error', null, 6000);
                    }
                    
                    btnTestOllama.innerHTML = originalText;
                    btnTestOllama.disabled = false;
                };
            }

            // 更新貼紙顏色選擇
            document.querySelectorAll('#account-note-color .color-swatch').forEach(s => {
                s.classList.toggle('active', s.dataset.color === selectedNoteColor);
            });

            // 更新預覽
            updatePreview();

            // 顯示 Modal
            modal.classList.add('visible');
            overlay.classList.add('visible');
            if (window.PostIt.LayerManager) window.PostIt.LayerManager.bringToFront(modal, overlay);
        }

        function closeAccountModal() {
            accountDialogVersion++;
            modal.classList.remove('visible');
            if (window.PostIt.LayerManager) window.PostIt.LayerManager.remove(modal);
            overlay.classList.remove('visible');
            // 還原背景預覽（如果用戶沒按儲存就關閉）
            applyBoardBgImage(PostIt.Settings.getAccountSettings().boardBgImage);
        }

        function renderFontColorSwatches() {
            const container = document.getElementById('font-color-swatches');
            container.innerHTML = '';
            const presets = PostIt.Settings.getFontColorPresets();
            presets.forEach(color => {
                const swatch = document.createElement('button');
                swatch.className = 'font-color-swatch';
                swatch.style.backgroundColor = color;
                swatch.dataset.color = color;
                if (color === selectedFontColor) swatch.classList.add('active');
                swatch.addEventListener('click', () => {
                    selectedFontColor = color;
                    container.querySelectorAll('.font-color-swatch').forEach(s => s.classList.remove('active'));
                    swatch.classList.add('active');
                    updatePreview();
                });
                container.appendChild(swatch);
            });
        }

        function updatePreview() {
            previewText.style.fontFamily = `'${fontFamily.value}', cursive`;
            previewText.style.fontSize = fontSize.value + 'px';
            previewText.style.color = selectedFontColor;
            
            if (selectedNoteColor === 'random') {
                // 預覽區遇到隨機時，預設顯示一個混和色彩或黃底作為代表
                previewBg.style.backgroundColor = '#FFF176';
            } else {
                previewBg.style.backgroundColor = selectedNoteColor;
            }
        }

        // 事件綁定
        btnOpen.addEventListener('click', openAccountModal);
        btnClose.addEventListener('click', closeAccountModal);
        overlay.addEventListener('click', closeAccountModal);

        fontFamily.addEventListener('change', updatePreview);
        fontSize.addEventListener('input', () => {
            fontSizeValue.textContent = fontSize.value + 'px';
            updatePreview();
        });

        fontColorCustom.addEventListener('input', (e) => {
            selectedFontColor = e.target.value;
            document.querySelectorAll('#font-color-swatches .font-color-swatch').forEach(s => s.classList.remove('active'));
            updatePreview();
        });

        // 貼紙顏色選擇
        document.querySelectorAll('#account-note-color .color-swatch').forEach(swatch => {
            swatch.addEventListener('click', () => {
                selectedNoteColor = swatch.dataset.color;
                document.querySelectorAll('#account-note-color .color-swatch').forEach(s => s.classList.remove('active'));
                swatch.classList.add('active');
                updatePreview();
            });
        });

        // 背景圖片的即時預覽（手動貼上網址）
        const bgImageInputLocal = document.getElementById('account-bg-image-url');
        if (bgImageInputLocal) {
            bgImageInputLocal.addEventListener('input', (e) => {
                applyBoardBgImage(e.target.value.trim());
            });
        }

        // 白板背景上傳
        const btnUploadBg = document.getElementById('btn-upload-bg-image');
        const bgFileInput = document.getElementById('bg-file-input');
        if (btnUploadBg && bgFileInput) {
            btnUploadBg.addEventListener('click', () => bgFileInput.click());
            bgFileInput.addEventListener('change', async (e) => {
                const file = e.target.files[0];
                if (!file) return;

                const uid = PostIt.Auth.getUid();
                if (!uid) return;

                // 檢查檔案大小（最大 5MB）
                if (file.size > 5 * 1024 * 1024) {
                    showToast('圖片太大了，最多 5MB', 'error');
                    return;
                }

                showToast('背景上傳中...⏳');
                try {
                    let ext = 'jpg';
                    if (file.name && file.name.includes('.')) ext = file.name.split('.').pop();
                    else if (file.type) ext = file.type.split('/').pop();

                    const timestamp = Date.now();
                    const storagePath = `users/${uid}/postit/bg_${timestamp}.${ext}`;
                    const storageRef = PostIt.Firebase.getStorage().ref(storagePath);
                    const snapshot = await storageRef.put(file);
                    const downloadURL = await snapshot.ref.getDownloadURL();

                    document.getElementById('account-bg-image-url').value = downloadURL;
                    applyBoardBgImage(downloadURL); // 即時套用預覽

                    // 自動儲存到設定檔
                    await PostIt.Settings.save({ boardBgImage: downloadURL });
                    
                    showToast('背景上傳成功！✅', 'success');
                } catch (error) {
                    console.error('上傳背景失敗:', error);
                    showToast('上傳失敗', 'error');
                }
            });
        }

        // 儲存
        btnSave.addEventListener('click', async () => {
            btnSave.disabled = tokenButton.disabled = true;
            let quoteWarning = '';
            try {
                const candidate = tokenInput.value.trim();
                if (candidate !== PostIt.StockAlert.getApiToken()) {
                    if (candidate) {
                        const result = await checkEnteredToken();
                        if (!result) return;
                        if (result.error === 'auth') {
                            showToast(result.msg, 'error', null, 8000);
                            tokenInput.focus();
                            return;
                        }
                        // The same token is also used by Deal Radar, independently of quote availability.
                        if (!result.success) quoteWarning = result.msg;
                    }
                    PostIt.StockAlert.setApiToken(candidate);
                }
                // 儲存 AI Key (本地)
                const aiKeyInput = document.getElementById('account-ai-key');
                PostIt.Settings.setAiKey(aiKeyInput.value);

                // 儲存 AI 引擎選擇與 MiniMax Key (本地)
                const aiEngineSelect = document.getElementById('account-ai-engine');
                if (aiEngineSelect && typeof PostIt.Settings.setAiEngine === 'function') {
                    PostIt.Settings.setAiEngine(aiEngineSelect.value);
                }
                const minimaxKeyInput = document.getElementById('account-minimax-key');
                if (minimaxKeyInput && typeof PostIt.Settings.setMinimaxKey === 'function') {
                    PostIt.Settings.setMinimaxKey(minimaxKeyInput.value);
                }

                // 儲存 Ollama 設定 (本地)
                const ollamaEnable = document.getElementById('account-ollama-enable');
                const ollamaUrl = document.getElementById('account-ollama-url');
                const ollamaModel = document.getElementById('account-ollama-model');
                if (ollamaEnable && ollamaUrl && ollamaModel) {
                    PostIt.Settings.setOllamaSettings({
                        enableFallback: ollamaEnable.checked,
                        url: ollamaUrl.value.trim() || 'http://localhost:11434',
                        model: ollamaModel.value.trim()
                    });
                }

                // 儲存其他設定 (雲端)
                const bgImageUrl = document.getElementById('account-bg-image-url') ? document.getElementById('account-bg-image-url').value.trim() : '';
                const dealRadarEnableCheckbox = document.getElementById('account-deal-radar-enable');
                const enableDealRadar = dealRadarEnableCheckbox ? dealRadarEnableCheckbox.checked : true;
                await PostIt.Settings.save({
                    fontFamily: fontFamily.value,
                    fontSize: parseInt(fontSize.value),
                    fontColor: selectedFontColor,
                    defaultNoteColor: selectedNoteColor,
                    boardBgImage: bgImageUrl,
                    enableDealRadar: enableDealRadar
                });

                // 即時套用好物雷達狀態
                if (typeof PostIt.DealNotifier !== 'undefined' && PostIt.DealNotifier.refreshVisibility) {
                    PostIt.DealNotifier.refreshVisibility();
                    // 如果開封後且已授權，重新啟動輪詢
                    if (enableDealRadar && PostIt.Settings.isDealRadarAuthorized()) {
                        PostIt.DealNotifier.start();
                    }
                }
                
                // 套用到 UI
                applyBoardBgImage(bgImageUrl);
                showToast(quoteWarning ? '設定已儲存。' + quoteWarning : '帳號設定已儲存 ✅', quoteWarning ? 'info' : 'success');
                closeAccountModal();
                // 重新渲染所有貼紙以套用新預設
                renderNotes(PostIt.Note.getCache());
            } catch (err) {
                showToast('儲存失敗，請再試一次', 'error');
            } finally {
                btnSave.disabled = tokenButton.disabled = false;
            }
        });

        // 重設
        btnReset.addEventListener('click', async () => {
            try {
                await PostIt.Settings.reset();
                showToast('已重設為系統預設 ↩️');
                openAccountModal(); // 重新填充 UI
                applyBoardBgImage('');
                renderNotes(PostIt.Note.getCache());
            } catch (err) {
                showToast('重設失敗', 'error');
            }
        });
    }

    // ======== 單卡樣式設定事件 ========
    function bindCardStyleEvents() {
        const cardFontFamily = document.getElementById('card-font-family');
        const cardFontSize = document.getElementById('card-font-size');
        const cardFontColor = document.getElementById('card-font-color');
        const btnResetCard = document.getElementById('btn-reset-card-style');

        // 字型變更
        cardFontFamily.addEventListener('change', () => {
            const noteId = PostIt.Note.getActiveNoteId();
            if (noteId) {
                PostIt.Note.updateStyle(noteId, { fontFamily: cardFontFamily.value || null });
            }
        });

        // 字體大小變更
        cardFontSize.addEventListener('change', () => {
            const noteId = PostIt.Note.getActiveNoteId();
            if (noteId) {
                const val = cardFontSize.value ? parseInt(cardFontSize.value) : null;
                PostIt.Note.updateStyle(noteId, { fontSize: val });
            }
        });

        // 字體顏色變更
        cardFontColor.addEventListener('input', () => {
            const noteId = PostIt.Note.getActiveNoteId();
            if (noteId) {
                PostIt.Note.updateStyle(noteId, { fontColor: cardFontColor.value });
            }
        });

        // 重設單卡樣式
        btnResetCard.addEventListener('click', () => {
            const noteId = PostIt.Note.getActiveNoteId();
            if (noteId) {
                PostIt.Note.updateStyle(noteId, { fontFamily: null, fontSize: null, fontColor: null });
                // 重設 UI
                cardFontFamily.value = '';
                cardFontSize.value = '';
                cardFontColor.value = rgbaToHex(PostIt.Settings.getAccountSettings().fontColor || 'rgba(0,0,0,0.78)');
                showToast('已重設為帳號預設');
            }
        });
    }

    // ======== rgba 轉 hex 工具 ========
    function rgbaToHex(rgba) {
        if (!rgba) return '#000000';
        if (rgba.startsWith('#')) return rgba;
        // 解析 rgba/rgb
        const match = rgba.match(/[\d.]+/g);
        if (!match || match.length < 3) return '#000000';
        const r = Math.round(parseFloat(match[0]));
        const g = Math.round(parseFloat(match[1]));
        const b = Math.round(parseFloat(match[2]));
        return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
    }

    // ======== 歷史歸檔區事件綁定 ========
    function bindArchiveModalEvents() {
        const btnViewArchive = document.getElementById('btn-view-archive');
        const archiveModal = document.getElementById('archive-modal');
        const overlay = document.getElementById('archive-modal-overlay');
        const btnClose = document.getElementById('btn-close-archive');
        const grid = document.getElementById('archive-grid');

        if (!btnViewArchive || !archiveModal) return;

        const openArchive = async () => {
            overlay.classList.remove('hidden');
            archiveModal.classList.add('visible');
            if (window.PostIt.LayerManager) window.PostIt.LayerManager.bringToFront(archiveModal, overlay);
            await renderArchiveGrid();
        };

        const closeArchive = () => {
            archiveModal.classList.remove('visible');
            if (window.PostIt.LayerManager) window.PostIt.LayerManager.remove(archiveModal);
            overlay.classList.add('hidden');
        };

        btnViewArchive.addEventListener('click', openArchive);
        btnClose.addEventListener('click', closeArchive);
        overlay.addEventListener('click', closeArchive);

        // 渲染歸檔清單
        async function renderArchiveGrid() {
            grid.innerHTML = '<div class="archive-empty-state">載入中...</div>';
            const board = PostIt.BoardModel.getActive();
            const notes = await PostIt.Note.getArchivedNotes();
            if (board !== PostIt.BoardModel.getActive()) { closeArchive(); return; }

            if (notes.length === 0) {
                grid.innerHTML = '<div class="archive-empty-state">目前沒有任何已完成的歷史紀錄。</div>';
                return;
            }

            grid.innerHTML = '';
            notes.forEach(noteData => {
                const card = document.createElement('div');
                card.className = 'archived-note-card';
                card.style.setProperty('--note-color', noteData.color || '#FFF176');
                
                // 嘗試套用字型設定
                const settings = PostIt.Settings.getAccountSettings();
                const effectiveFont = noteData.fontFamily || settings.fontFamily || 'Caveat';
                const effectiveSize = (noteData.fontSize || settings.fontSize || 20) + 'px';
                const effectiveColor = noteData.fontColor || settings.fontColor || 'rgba(0,0,0,0.78)';
                
                card.style.setProperty('--font-family', `"${effectiveFont}", cursive`);
                card.style.setProperty('--font-size', effectiveSize);
                card.style.setProperty('--font-color', effectiveColor);

                // 日期格式化
                const time = noteData.completedAt;
                const dateRaw = time?.toDate?.() || new Date(time?.seconds != null ? time.seconds * 1000 : time || Date.now());
                const dateStr = dateRaw.toLocaleDateString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

                card.innerHTML = `
                    <div class="archived-content">${escapeHtml(noteData.content || '')}</div>
                    <div class="archived-footer">
                        <span class="archived-date">${dateStr}</span>
                        <div class="archived-actions">
                            <button class="btn-archive-action btn-archive-restore" data-id="${escapeHtml(noteData.archiveId)}" title="復原至白板">
                                <i class="fa-solid fa-rotate-left"></i>
                            </button>
                            <button class="btn-archive-action btn-archive-delete" data-id="${escapeHtml(noteData.archiveId)}" title="永久刪除">
                                <i class="fa-solid fa-trash-can"></i>
                            </button>
                        </div>
                    </div>
                `;
                grid.appendChild(card);
            });

            // 綁定動態卡片按鈕事件
            grid.querySelectorAll('.btn-archive-restore').forEach(btn => {
                btn.addEventListener('click', async (e) => {
                    if (board !== PostIt.BoardModel.getActive()) { closeArchive(); return; }
                    const id = e.currentTarget.dataset.id;
                    const card = e.currentTarget.closest('.archived-note-card');
                    card.style.opacity = '0.5';
                    const restored = await PostIt.Note.unarchive(id);
                    await renderArchiveGrid(); // 重新渲染
                    if (restored) showToast('已復原至白板！', 'success');
                });
            });

            grid.querySelectorAll('.btn-archive-delete').forEach(btn => {
                btn.addEventListener('click', async (e) => {
                    if (!confirm('確定要永久刪除這筆紀錄嗎？這無法復原喔！')) return;
                    
                    if (board !== PostIt.BoardModel.getActive()) { closeArchive(); return; }
                    const id = e.currentTarget.dataset.id;
                    const card = e.currentTarget.closest('.archived-note-card');
                    card.style.opacity = '0.5';
                    const removed = await PostIt.Note.deleteArchive(id);
                    await renderArchiveGrid(); // 重新渲染
                    if (removed) showToast('已永久刪除。');
                });
            });
        }
    }

    // ======== 依據設定套用白板背景 ========
    function applyBoardBgImage(url) {
        if (!boardEl) return;
        if (url) {
            // 先立即設定 CSS background-image（不等預載），確保即使圖片載入慢也不會空白
            const bgValue = `linear-gradient(rgba(0, 0, 0, 0.35), rgba(0, 0, 0, 0.35)), url("${url}")`;
            boardEl.style.setProperty('background-image', bgValue, 'important');
            boardEl.style.setProperty('background-size', 'cover', 'important');
            boardEl.style.setProperty('background-position', 'center', 'important');
            boardEl.style.setProperty('background-repeat', 'no-repeat', 'important');
            console.log('[Board] 背景圖已套用:', url.substring(0, 80) + '...');
        } else {
            // 清除，恢復 style.css 中擬真的預設背景設定
            boardEl.style.removeProperty('background-image');
            boardEl.style.removeProperty('background-size');
            boardEl.style.removeProperty('background-position');
            boardEl.style.removeProperty('background-repeat');
        }
    }

    // ======== 群組視覺效果渲染 ========
    function renderGroupVisuals(notes) {
        // 收集所有群組
        const groups = {};
        Object.values(notes).forEach(note => {
            if (note.groupId) {
                if (!groups[note.groupId]) groups[note.groupId] = [];
                groups[note.groupId].push(note);
            }
        });

        // 先清理所有群組 class（避免殘留）
        document.querySelectorAll('.sticky-note').forEach(el => {
            el.classList.remove('group-stacked', 'group-hidden');
            el.removeAttribute('data-group-count');
            // 移除幽靈牌
            el.querySelectorAll('.group-ghost').forEach(g => g.remove());
            // 移除計數徽章
            el.querySelectorAll('.group-count-badge').forEach(b => b.remove());
            // 同步 data-group-id
            const noteId = el.dataset.noteId;
            const note = notes[noteId];
            if (note && note.groupId) {
                el.dataset.groupId = note.groupId;
            } else {
                delete el.dataset.groupId;
                // Clean up stale fan drag handlers from previously-grouped notes
                if (el._groupDragHandler) {
                    el.removeEventListener('pointerdown', el._groupDragHandler);
                    delete el._groupDragHandler;
                }
                // Reset z-index if stuck at expanded level (far above maxZIndex)
                var currentZ = parseInt(el.style.zIndex || 0);
                var maxZ = PostIt.Drag.getMaxZIndex();
                if (currentZ > maxZ + 50) {
                    el.style.zIndex = maxZ;
                }
                // Clean up expanded/collapsing classes
                el.classList.remove('group-expanded', 'group-collapsing');
            }
        });

        // 如果群組正在展開中，不做收合渲染
        if (typeof PostIt.Group !== 'undefined' && PostIt.Group.isExpanded()) return;

        // 對每個群組進行視覺處理
        // 確保同一群組的成員 z-index 連續遞增，頂層永遠最高
        Object.entries(groups).forEach(([groupId, members]) => {
            if (members.length < 2) return; // 單張不算群組

            // 按 groupOrder 排序（大的在上面）
            members.sort((a, b) => (a.groupOrder || 0) - (b.groupOrder || 0));

            const topNote = members[members.length - 1]; // 最上層的便利貼
            const topEl = document.querySelector(`[data-note-id="${topNote.id}"]`);
            if (!topEl) return;

            // 取得頂層便利貼的 z-index 作為基準
            const topZ = parseInt(topEl.style.zIndex || 1);
            // 確保頂層 z-index 至少要比底層成員數高出足夠空間
            // baseZ 是整組最底層的 z-index
            const baseZ = topZ - (members.length - 1);

            // 頂層便利貼加上群組堆疊樣式
            topEl.classList.add('group-stacked');
            const countStr = members.length <= 3 ? String(members.length) : 'many';
            topEl.dataset.groupCount = countStr;

            // 計數徽章
            const badge = document.createElement('div');
            badge.className = 'group-count-badge';
            badge.textContent = '×' + members.length;
            topEl.appendChild(badge);

            // 建立幽靈牌（底下的便利貼露出邊緣）
            // 每個成員按 groupOrder 從小到大分配連續 z-index
            members.forEach((member, i) => {
                const memberEl = document.querySelector(`[data-note-id="${member.id}"]`);
                if (!memberEl) return;

                // 統一設定 z-index：底層 → 頂層遞增
                memberEl.style.zIndex = baseZ + i;

                // 頂層便利貼不需要隱藏
                if (i === members.length - 1) return;

                // 非頂層便利貼：隱藏內容但保留外框（作為幽靈牌）
                memberEl.classList.add('group-hidden');

                // 將非頂層便利貼移到頂層便利貼的位置附近（加微偏移量）
                const offsetX = member.groupOffsetX || ((i + 1) * 3);
                const offsetY = member.groupOffsetY || ((i + 1) * 3);
                memberEl.style.left = (parseFloat(topEl.style.left) + offsetX) + 'px';
                memberEl.style.top = (parseFloat(topEl.style.top) + offsetY) + 'px';

                // 微旋轉差異（讓堆疊看起來更自然）
                const baseRotation = parseFloat(topEl.style.getPropertyValue('--note-rotation')) || 0;
                const rotDiff = (i % 2 === 0 ? 1 : -1) * (1.5 + i * 0.5);
                memberEl.style.transform = `rotate(${baseRotation + rotDiff}deg)`;
            });
        });
    }

    function updateCloudStorageIndicator(stats) {
        const el = document.getElementById('cloud-storage-indicator');
        if (!el || typeof PostIt.YjsSync === 'undefined') return;

        if (!stats || stats.status === 'unknown') {
            el.classList.add('hidden');
            return;
        }

        el.classList.remove('hidden', 'status-ok', 'status-warn', 'status-critical', 'status-over');
        el.classList.add(`status-${stats.status}`);

        const textEl = el.querySelector('.cloud-storage-text');
        const fillEl = el.querySelector('.cloud-storage-fill');
        const barPercent = Math.min(100, stats.percent);

        if (textEl) textEl.textContent = `總容量 ${stats.percent}%`;
        if (fillEl) fillEl.style.width = `${barPercent}%`;

        const summary = PostIt.YjsSync.getStorageSummaryText(stats);
        let title = `同步總容量：${summary}`;
        if (stats.lastBackupOk === false && stats.lastBackupError) {
            title += `\n最近備份失敗：${stats.lastBackupError}`;
        } else if (stats.lastBackupOk === true) {
            title += '\n最近備份：成功';
        }
        if (stats.status === 'over' || stats.status === 'critical') {
            title += '\n建議：刪除或歸檔部分貼紙，避免無法同步到其他裝置';
        }
        el.title = title;
    }

    function initCloudStorageIndicator() {
        const el = document.getElementById('cloud-storage-indicator');
        if (!el || typeof PostIt.YjsSync === 'undefined') return;

        if (unsubscribeStorageStats) {
            unsubscribeStorageStats();
            unsubscribeStorageStats = null;
        }

        unsubscribeStorageStats = PostIt.YjsSync.onStorageStatsChange(updateCloudStorageIndicator);
        updateCloudStorageIndicator(PostIt.YjsSync.getStorageStats());

        el.onclick = (e) => {
            e.preventDefault();
            const stats = PostIt.YjsSync.getStorageStats();
            const summary = PostIt.YjsSync.getStorageSummaryText(stats);
            let msg = `📦 同步總容量\n${summary}`;
            if (stats.lastBackupOk === false) {
                msg += `\n\n⚠️ ${stats.lastBackupError || '最近備份失敗'}`;
            }
            if (stats.status === 'over') {
                msg += '\n\n已超過 1MB 上限，其他裝置可能載入不到最新資料。請刪除或歸檔貼紙。';
            } else if (stats.status === 'critical' || stats.status === 'warn') {
                msg += '\n\n建議整理貼紙，避免接近上限後無法同步。';
            }
            showToast(msg, stats.status === 'ok' ? 'info' : 'error', null, stats.status === 'ok' ? 5000 : 10000);
        };
    }

    function cleanupCloudStorageIndicator() {
        if (unsubscribeStorageStats) {
            unsubscribeStorageStats();
            unsubscribeStorageStats = null;
        }
        const el = document.getElementById('cloud-storage-indicator');
        if (el) el.classList.add('hidden');
    }

    return { init, showToast, handleResize, openBoardModal, closeBoardModal, renderGroupVisuals, isLightboxOpen, closeLightbox, get _editingBoardId() { return editingBoardId; } };
})();

// ======== 多白板 UI 事件 (在模組外部綁定，等 DOM Ready) ========
document.addEventListener('DOMContentLoaded', () => {
    // 側邊欄展開/收合
    const sidebar = document.getElementById('board-sidebar');
    const sidebarToggle = document.getElementById('sidebar-toggle');
    if (sidebarToggle && sidebar) {
        sidebarToggle.addEventListener('click', () => {
            sidebar.classList.toggle('expanded');
        });
    }

    // 新增白板按鈕
    const sidebarAddBtn = document.getElementById('sidebar-add-btn');
    if (sidebarAddBtn) {
        sidebarAddBtn.addEventListener('click', () => {
            // 展開 Modal（openBoardModal 在 Board IIFE 內部，需要透過公開方法）
            if (typeof PostIt.Board.openBoardModal === 'function') {
                PostIt.Board.openBoardModal(null);
            }
        });
    }

    // 邀請成員按鈕
    const sidebarInviteBtn = document.getElementById('sidebar-invite-btn');
    if (sidebarInviteBtn) {
        sidebarInviteBtn.addEventListener('click', () => {
            const activeId = PostIt.BoardModel.getActive();
            const inviteUrl = `${window.location.protocol}//${window.location.host}${window.location.pathname}?join_board=${activeId}`;
            
            navigator.clipboard.writeText(inviteUrl).then(() => {
                PostIt.Board.showToast('邀請連結已複製到剪貼簿！', 'success');
            }).catch(err => {
                console.error('複製失敗:', err);
                PostIt.Board.showToast('複製失敗，請手動複製網址', 'error');
            });
        });
    }

    // 白板 Modal 事件
    const btnCloseBoardModal = document.getElementById('btn-close-board-modal');
    const boardModalOverlay = document.getElementById('board-modal-overlay');
    const btnSaveBoard = document.getElementById('btn-save-board');
    const btnDeleteBoard = document.getElementById('btn-delete-board');

    if (btnCloseBoardModal) {
        btnCloseBoardModal.addEventListener('click', () => {
            if (typeof PostIt.Board.closeBoardModal === 'function') PostIt.Board.closeBoardModal();
        });
    }
    if (boardModalOverlay) {
        boardModalOverlay.addEventListener('click', () => {
            if (typeof PostIt.Board.closeBoardModal === 'function') PostIt.Board.closeBoardModal();
        });
    }

    // 圖示選擇器
    document.querySelectorAll('#board-icon-picker .board-icon-option').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#board-icon-picker .board-icon-option').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
        });
    });

    // 顏色選擇器
    document.querySelectorAll('#board-color-picker .board-color-option').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#board-color-picker .board-color-option').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
        });
    });

    // 儲存白板
    if (btnSaveBoard) {
        btnSaveBoard.addEventListener('click', async () => {
            const name = document.getElementById('board-name-input').value.trim();
            if (!name) {
                PostIt.Board.showToast('請輸入白板名稱', 'error');
                return;
            }

            const activeIcon = document.querySelector('#board-icon-picker .board-icon-option.active');
            const activeColor = document.querySelector('#board-color-picker .board-color-option.active');
            const icon = activeIcon ? activeIcon.dataset.icon : '📌';
            const color = activeColor ? activeColor.dataset.color : '#4A90D9';

            if (PostIt.Board._editingBoardId) {
                // 更新
                if (!await PostIt.BoardModel.update(PostIt.Board._editingBoardId, { name, icon, color })) return;
                PostIt.Board.showToast('白板已更新 ✅', 'success');
            } else {
                // 新增
                const newId = await PostIt.BoardModel.create(name, icon, color);
                if (newId) {
                    PostIt.Board.showToast(`白板「${icon} ${name}」已建立 ✅`, 'success');
                    PostIt.BoardModel.setActive(newId);
                }
            }
            PostIt.Board.closeBoardModal();
        });
    }

    // 刪除白板
    if (btnDeleteBoard) {
        btnDeleteBoard.addEventListener('click', async () => {
            if (!PostIt.Board._editingBoardId) return;
            const board = PostIt.BoardModel.getBoard(PostIt.Board._editingBoardId);
            if (!confirm(`確定要刪除「${board?.name || '白板'}」嗎？所有貼紙都會被永久刪除！`)) return;

            await PostIt.BoardModel.remove(PostIt.Board._editingBoardId);
            PostIt.Board.closeBoardModal();
        });
    }

    // Konami Code -> 開啟 YouTube 分析器
    const konamiCode = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a'];
    let konamiIndex = 0;
    document.addEventListener('keydown', (e) => {
        // 忽略在輸入框內的按鍵
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable) return;

        if (e.key.toLowerCase() === konamiCode[konamiIndex].toLowerCase()) {
            konamiIndex++;
            if (konamiIndex === konamiCode.length) {
                window.open('youtube_analysis.html', '_blank');
                konamiIndex = 0;
            }
        } else {
            konamiIndex = 0;
            if (e.key.toLowerCase() === konamiCode[0].toLowerCase()) {
                konamiIndex = 1;
            }
        }
    });

    // ==========================================
    // 股票卡片 3D 翻轉與 Focus Mode 互動邏輯
    // ==========================================
    window.PostIt.StockCardUI = {
        _activeNoteId: null,

        openFocusMode(noteId, e) {
            if (e) {
                e.stopPropagation();
            }
            
            const overlay = document.getElementById('focus-overlay');
            const noteEl = document.querySelector(`.sticky-note[data-note-id="${noteId}"]`);
            if (!overlay || !noteEl) return;

            this._activeNoteId = noteId;
            
            // 1. 顯示遮罩
            overlay.classList.add('active');
            
            // 2. 進入 Focus 模式
            noteEl.classList.add('focus-mode');
            
            // 3. 延遲執行翻轉
            setTimeout(() => {
                noteEl.classList.add('is-flipped');
            }, 100);
        },

        closeFocusMode() {
            if (!this._activeNoteId) return;
            
            const noteId = this._activeNoteId;
            const overlay = document.getElementById('focus-overlay');
            const noteEl = document.querySelector(`.sticky-note[data-note-id="${noteId}"]`);
            
            if (noteEl) {
                // 1. 翻轉回正面
                noteEl.classList.remove('is-flipped');
                
                // 2. 延遲解除 Focus 模式的置中定位，並加上 returning 維持過渡動畫
                setTimeout(() => {
                    noteEl.classList.add('focus-mode-returning');
                    noteEl.classList.remove('focus-mode');
                    if (overlay) overlay.classList.remove('active');
                    this._activeNoteId = null;
                    
                    // 3. 等待飛回動畫結束後，徹底清除 returning 狀態
                    setTimeout(() => {
                        noteEl.classList.remove('focus-mode-returning');
                    }, 500);
                }, 300);
            } else {
                if (overlay) overlay.classList.remove('active');
                this._activeNoteId = null;
            }
        },

        handlePriceInput(noteId, valStr) {
            const currentPrice = PostIt.Note.getNote(noteId)?.stockCardData?.currentPrice;
            if (!Number.isFinite(currentPrice)) return;
            const val = parseFloat(valStr);
            if (isNaN(val)) return;
            
            const upBtn = document.getElementById(`sc-cond-up-${noteId}`);
            const downBtn = document.getElementById(`sc-cond-down-${noteId}`);
            if (!upBtn || !downBtn) return;

            if (val >= currentPrice) {
                this.setCondition(noteId, '>=');
            } else {
                this.setCondition(noteId, '<=');
            }
        },

        setCondition(noteId, type) {
            const upBtn = document.getElementById(`sc-cond-up-${noteId}`);
            const downBtn = document.getElementById(`sc-cond-down-${noteId}`);
            if (!upBtn || !downBtn) return;

            if (type === '>=') {
                upBtn.classList.add('active');
                downBtn.classList.remove('active');
            } else {
                downBtn.classList.add('active');
                upBtn.classList.remove('active');
            }
        },

        addAlert(noteId) {
            const inputEl = document.getElementById(`sc-target-price-${noteId}`);
            const upBtn = document.getElementById(`sc-cond-up-${noteId}`);
            
            if (!inputEl) return;
            
            const targetPrice = parseFloat(inputEl.value) || 0;
            const condition = (upBtn && upBtn.classList.contains('active')) ? '>=' : '<=';
            const symbolEl = document.querySelector(`.sticky-note[data-note-id="${noteId}"] .stock-card-symbol`);
            const symbol = symbolEl ? symbolEl.textContent : '';

            if (!symbol || targetPrice <= 0) {
                PostIt.Board.showToast('⚠️ 價格無效', 'error');
                return;
            }

            const toastEl = document.getElementById(`sc-opt-toast-${noteId}`);
            const soundEl = document.getElementById(`sc-opt-sound-${noteId}`);
            const ttsEl = document.getElementById(`sc-opt-tts-${noteId}`);
            const options = {
                toast: toastEl ? toastEl.checked : true,
                sound: soundEl ? soundEl.checked : true,
                tts: ttsEl ? ttsEl.checked : true
            };

            // 為了讓 UI 有反應，先關閉並翻轉，翻轉完成後才寫入資料觸發重繪
            setTimeout(() => {
                PostIt.Note.addStockAlert(noteId, {
                    symbol: symbol,
                    targetPrice: targetPrice,
                    condition: condition,
                    status: 'watching',
                    reason: '使用者手動設定',
                    options: options
                });
            }, 850);

            PostIt.Board.showToast(`📈 已新增監控 ${symbol}，目標 ${condition} $${targetPrice}`, 'success');
            
            if (typeof PostIt.StockAlert !== 'undefined') {
                PostIt.StockAlert.startPolling();
            }

            this.closeFocusMode();
        },

        deleteAlert(noteId, alertId, event) {
            if (event) {
                event.stopPropagation();
            }
            
            PostIt.Board.showToast('🗑️ 警報已移除', 'info');
            this.closeFocusMode();
            
            PostIt.Note.removeStockAlert(noteId, alertId);
        }
    };
});
