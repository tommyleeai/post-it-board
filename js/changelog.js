// ============================================
// ç³»çµ±æ›´æ–°æ—¥èªŒèˆ‡ç‰ˆæœ¬å®£å‘Šæ¨¡çµ„
// ============================================
PostIt.Changelog = (function () {
    'use strict';

    const CURRENT_VERSION = '2.7.33';
    const STORAGE_KEY = 'postit_last_seen_version';

    function init() {
        // æª¢æŸ¥æ˜¯å¦éœ€è¦è‡ªå‹•ç”¢ç”Ÿæ›´æ–°ä¾¿åˆ©è²¼ (æ”¾åœ¨ç™»å…¥å¾Œæ‰æª¢æŸ¥æ¯”è¼ƒå®‰å…¨)
        const lastSeen = localStorage.getItem(STORAGE_KEY);
        if (lastSeen !== CURRENT_VERSION) {
            // åƒ…åœ¨é è¨­ç™½æ¿ä¸Šé¡¯ç¤ºç³»çµ±å…¬å‘Š
            if (typeof PostIt.BoardModel !== 'undefined' &&
                PostIt.BoardModel.getActive() !== PostIt.BoardModel.getDefaultBoardId()) {
                return;
            }
            // å»¶é² 2 ç§’åŸ·è¡Œï¼Œä¸€ä¾†ç‡Ÿé€ ç³»çµ±ç¨å¾Œæ´¾ç™¼çš„å„€å¼æ„Ÿï¼Œ
            // äºŒä¾†ç¢ºä¿ Firestore ç¬¬ä¸€æ‰¹è³‡æ–™å·²è¼‰å…¥å®Œç•¢ï¼Œèƒ½å–å¾—å ´ä¸ŠçœŸå¯¦çš„æœ€é«˜ zIndex
            setTimeout(spawnUpdateNote, 2000);
        }
    }

    async function spawnUpdateNote() {
        try {
            // 1. æœ¬åœ°ç™½æ¿é˜²é‡è¤‡æª¢æŸ¥ï¼šå¦‚æžœç•«é¢ä¸Šå·²ç¶“æœ‰åŒç‰ˆæœ¬çš„å…¬å‘Šäº†ï¼Œç›´æŽ¥è·³éŽä¸¦åŒæ­¥ localStorage
            if (typeof PostIt.Note !== 'undefined') {
                const cache = PostIt.Note.getCache();
                const isDuplicated = Object.values(cache).some(n => 
                    n.role === 'ai' && n.content && n.content.includes(`v${CURRENT_VERSION}`)
                );
                if (isDuplicated) {
                    console.log('[Changelog] ç•«é¢ä¸Šå·²æœ‰ç›®å‰ç‰ˆæœ¬çš„å…¬å‘Šï¼Œä¸å†é‡è¤‡ç™¼ä½ˆã€‚');
                    localStorage.setItem(STORAGE_KEY, CURRENT_VERSION);
                    return;
                }
            }

            // 2. Firestore å¤šè£ç½®åŒæ­¥æª¢æŸ¥ï¼šé¿å…åœ¨è¨­å‚™ A å»ºç«‹å¾Œï¼Œè¨­å‚™ B åˆå› ç‚º localstorage ç‚ºç©ºè€Œé‡è¤‡å»ºç«‹
            let uid = null;
            let userRef = null;
            if (typeof PostIt.Auth !== 'undefined' && typeof PostIt.Firebase !== 'undefined') {
                uid = PostIt.Auth.getUid();
                if (uid) {
                    const db = PostIt.Firebase.getDb();
                    userRef = db.collection('users').doc(uid);
                    try {
                        // å˜—è©¦å¾žä¼ºæœå™¨æ‹‰å–æœ€æ–°ç‹€æ…‹
                        const userDoc = await userRef.get({ source: 'server' });
                        if (userDoc.exists && userDoc.data().lastSeenVersion === CURRENT_VERSION) {
                            console.log('[Changelog] é›²ç«¯ç‹€æ…‹é¡¯ç¤ºå·²ç™¼ä½ˆéŽæ­¤ç‰ˆæœ¬å…¬å‘Šï¼Œè·³éŽç”¢ç”Ÿã€‚');
                            localStorage.setItem(STORAGE_KEY, CURRENT_VERSION);
                            return;
                        }
                    } catch (e) {
                        console.warn('[Changelog] è®€å–é›²ç«¯ lastSeenVersion å¤±æ•—ï¼Œç¹¼çºŒåŸ·è¡Œæœ¬åœ°é‚è¼¯:', e);
                    }
                }
            }

            // åŠ å…¥æ™‚é–“æˆ³è¨˜é¿å… markdown æª”æ¡ˆè¢«ç€è¦½å™¨æ­»ç‰¢å¿«å– (ä½†æœ¬åœ° file:/// å”è­°ä¸æ”¯æ´å¸¶åƒæ•¸çš„æª”å)
            let fetchUrl = 'docs/CHANGELOG.md';
            if (window.location.protocol.startsWith('http')) {
                fetchUrl += '?v=' + Date.now();
            }
            const response = await fetch(fetchUrl);
            if (!response.ok) throw new Error('Network response was not ok');
            const markdown = await response.text();

            const lines = markdown.split('\n');
            let content = `System Update\nâœ¨ ã€ç³»çµ±å…¬å‘Šã€‘\nç‰ˆæœ¬å·²æ›´æ–°è‡³ v${CURRENT_VERSION}\n\n`;
            let inCurrentVersion = false;
            let bullets = [];

            for (let i = 0; i < lines.length; i++) {
                let line = lines[i].trim();
                if (line.startsWith(`## [${CURRENT_VERSION}]`)) {
                    inCurrentVersion = true;
                    continue;
                }
                // Stop if we hit the next version section
                if (inCurrentVersion && line.startsWith('## [')) {
                    break;
                }
                if (inCurrentVersion && (line.startsWith('* ') || line.startsWith('- '))) {
                    // ç§»é™¤ Markdown ç¬¦è™Ÿ
                    let bullet = line.substring(2).replace(/\*\*/g, '').replace(/`/g, '');
                    // æ“·å–å‰å¹¾å€‹å­—é¿å…å¤ªé•·
                    if (bullet.indexOf('ï¼š') !== -1) {
                        bullet = bullet.split('ï¼š')[0]; // å¦‚æžœæœ‰å†’è™Ÿï¼Œåªæ‹¿å†’è™Ÿå‰é¢çš„é …ç›®åç¨±
                    } else if (bullet.length > 25) {
                        bullet = bullet.substring(0, 25) + '...';
                    }
                    bullets.push('â€¢ ' + bullet);
                }
            }

            // æœ€å¤šåªé¡¯ç¤º 4 æ¢æ›´æ–°æ‘˜è¦
            if (bullets.length > 4) {
                bullets = bullets.slice(0, 4);
                bullets.push('...');
            }

            content += bullets.join('\n');
            content += '\n\n(é»žæ“Šå·¦ä¸Šè§’ç‰ˆè™ŸæŸ¥çœ‹å®Œæ•´èªªæ˜Ž)';

            // åœ¨ç™½æ¿ä¸Šå¯«ä¸‹ä¸€å¼µç”± AI/System ç™¼å¸ƒçš„å¯¦é«”ä¾¿åˆ©è²¼
            if (typeof PostIt.Note !== 'undefined') {
                const board = document.getElementById('whiteboard');
                const boardW = board ? board.clientWidth : window.innerWidth;
                const boardH = board ? board.clientHeight : window.innerHeight;
                
                // ç³»çµ±å…¬å‘Šå¡ç‰‡é ä¼°å¯¬åº¦èˆ‡é«˜åº¦ï¼ˆåŒ…å« paddingï¼‰
                const expectedW = 352; 
                const expectedH = 340; 
                
                const xPx = Math.max(0, boardW - expectedW - 30);
                const yPx = Math.max(0, boardH - expectedH - 30);
                const xPercent = (xPx / boardW) * 100;
                const yPercent = (yPx / boardH) * 100;

                const highestZ = typeof PostIt.Drag !== 'undefined' ? PostIt.Drag.getMaxZIndex() : 10;
                const overridePos = { x: xPercent, y: yPercent, zIndex: highestZ + 100 };

                const noteId = await PostIt.Note.create(content, 'text', null, 'ai', overridePos);
                if (noteId) {
                    if (typeof PostIt.Drag !== 'undefined') PostIt.Drag.setMaxZIndex(overridePos.zIndex);
                    // åŒæ­¥å¯«å…¥å¤šè¨­å‚™ Layout
                    await PostIt.Note.updatePosition(noteId, xPercent, yPercent, overridePos.zIndex);

                    // === è‡ªå‹•ç¾¤çµ„èˆŠå…¬å‘Šä¾¿åˆ©è²¼ ===
                    // ç­‰å¾… Firestore snapshot åŒæ­¥æ–°å»ºç«‹çš„ä¾¿åˆ©è²¼åˆ° cache
                    await new Promise(r => setTimeout(r, 500));
                    try {
                        const cache = PostIt.Note.getCache();
                        // æ‰¾å‡ºæ‰€æœ‰ role=ai çš„èˆŠå…¬å‘Šï¼ˆä¸å«å‰›å»ºç«‹çš„é€™å¼µï¼‰
                        const oldAiNotes = Object.values(cache).filter(n =>
                            n.role === 'ai' && n.id !== noteId
                        );
                        if (oldAiNotes.length > 0) {
                            // æ‰¾å‡ºæ˜¯å¦å·²æœ‰æ—¢å­˜ç¾¤çµ„
                            const existingGroupNote = oldAiNotes.find(n => n.groupId);
                            if (existingGroupNote) {
                                // åŠ å…¥æ—¢æœ‰ç¾¤çµ„
                                await PostIt.Note.mergeToGroup(noteId, existingGroupNote.id);
                            } else {
                                // èˆ‡ç¬¬ä¸€å¼µèˆŠå…¬å‘Šå»ºç«‹æ–°ç¾¤çµ„ï¼Œå†ä¾åºåˆä½µå…¶é¤˜
                                await PostIt.Note.mergeToGroup(noteId, oldAiNotes[0].id);
                                // å¦‚æžœæœ‰æ›´å¤šèˆŠå…¬å‘Šï¼Œä¹Ÿé€ä¸€åˆä½µé€²åŽ»
                                for (let i = 1; i < oldAiNotes.length; i++) {
                                    await PostIt.Note.mergeToGroup(noteId, oldAiNotes[i].id);
                                }
                            }
                            console.log('[Changelog] å·²å°‡ç³»çµ±å…¬å‘Šè‡ªå‹•ç¾¤çµ„åŒ–ï¼Œå…±', oldAiNotes.length + 1, 'å¼µ');
                        }
                    } catch (groupErr) {
                        console.warn('[Changelog] è‡ªå‹•ç¾¤çµ„åŒ–å¤±æ•—ï¼ˆä¸å½±éŸ¿å…¬å‘Šç”¢ç”Ÿï¼‰:', groupErr);
                    }

                    // æˆåŠŸè²¼ä¸Šå¾Œï¼Œæ¨™è¨˜ç‚ºå·²çœ‹éŽ
                    localStorage.setItem(STORAGE_KEY, CURRENT_VERSION);
                    
                    // åŒæ­¥åˆ° Firestore é¿å…è·¨è£ç½®é‡è¤‡ç”¢ç”Ÿ
                    if (userRef) {
                        try {
                            await userRef.set({ lastSeenVersion: CURRENT_VERSION }, { merge: true });
                        } catch (e) {
                            console.warn('[Changelog] å¯«å…¥é›²ç«¯ lastSeenVersion å¤±æ•—:', e);
                        }
                    }
                }
            }
        } catch (error) {
            console.error('[Changelog] ç„¡æ³•ç”¢ç”Ÿå…¬å‘Šä¾¿åˆ©è²¼:', error);
        }
    }

    // è‡ªå‹•åŸ·è¡Œ UI ç¶å®š (ä¸éœ€ç­‰å¾…ç™»å…¥)
    function autoBindUIEvents() {
        // è¨­å®šç›®å‰çš„ç‰ˆè™Ÿåˆ° UI ä¸Š
        const versionEl = document.getElementById('app-version');
        if (versionEl) {
            versionEl.textContent = 'v' + CURRENT_VERSION;
            versionEl.addEventListener('click', () => showModal(false));
            versionEl.style.cursor = 'pointer'; // Ensure cursor style
        }

        const btnClose = document.getElementById('btn-close-changelog');
        const overlay = document.getElementById('changelog-modal-overlay');

        if (btnClose) btnClose.addEventListener('click', closeModal);
        if (overlay) overlay.addEventListener('click', closeModal);
    }
    
    // ç«‹å³ç¶å®š
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', autoBindUIEvents);
    } else {
        autoBindUIEvents();
    }

    async function showModal(isAuto = false) {
        const modal = document.getElementById('changelog-modal');
        const overlay = document.getElementById('changelog-modal-overlay');
        const contentEl = document.getElementById('changelog-content');

        if (!modal || !overlay || !contentEl) return;

        // é¡¯ç¤ºè¦–çª—
        modal.classList.add('visible');
        overlay.classList.add('visible');
        if (window.PostIt.LayerManager) window.PostIt.LayerManager.bringToFront(modal, overlay);
        contentEl.innerHTML = '<div class="loading-cell">è¼‰å…¥ä¸­...</div>';

        try {
            // æŠ“å– Markdown
            let fetchUrl = 'docs/CHANGELOG.md';
            if (window.location.protocol.startsWith('http')) {
                fetchUrl += '?v=' + Date.now();
            }
            const response = await fetch(fetchUrl);
            if (!response.ok) throw new Error('Network response was not ok');
            const markdown = await response.text();

            // ç°¡æ˜“è§£æž Markdown ç‚º HTML
            contentEl.innerHTML = parseMarkdownToHTML(markdown);

            if (isAuto) {
                localStorage.setItem(STORAGE_KEY, CURRENT_VERSION);
            }
        } catch (error) {
            console.error('[Changelog] ç„¡æ³•è¼‰å…¥æ›´æ–°æ—¥èªŒ:', error);
            contentEl.innerHTML = '<div class="changelog-error">ç„¡æ³•è¼‰å…¥æ›´æ–°æ—¥èªŒï¼Œè«‹ç¨å¾Œå†è©¦ã€‚</div>';
        }
    }

    function closeModal() {
        const modal = document.getElementById('changelog-modal');
        const overlay = document.getElementById('changelog-modal-overlay');
        if (modal) {
            modal.classList.remove('visible');
            if (window.PostIt.LayerManager) window.PostIt.LayerManager.remove(modal);
        }
        if (overlay) overlay.classList.remove('visible');
    }

    // ç°¡æ˜“ Markdown parserï¼Œè™•ç†æ¨™é¡Œã€æ¸…å–®ã€ç²—é«”ã€åˆ†éš”ç·š
    function parseMarkdownToHTML(markdown) {
        const lines = markdown.split('\n');
        let html = '';
        let inList = false;

        for (let i = 0; i < lines.length; i++) {
            let line = lines[i].trim();

            if (line === '') continue;

            // åˆ†éš”ç·š
            if (line === '---') {
                if (inList) { html += '</ul>'; inList = false; }
                html += '<hr>';
                continue;
            }

            // H2: ## [1.3.1] - 2026-04-13
            if (line.startsWith('## ')) {
                if (inList) { html += '</ul>'; inList = false; }
                html += `<h2>${escapeHtml(line.substring(3))}</h2>`;
                continue;
            }

            // H3: ### âœ¨ æ–°å¢ž (Added)
            if (line.startsWith('### ')) {
                if (inList) { html += '</ul>'; inList = false; }
                html += `<h3>${escapeHtml(line.substring(4))}</h3>`;
                continue;
            }

            // H1: # Changelog
            if (line.startsWith('# ')) {
                // å¿½ç•¥ H1ï¼Œé€šå¸¸æˆ‘å€‘ä¸éœ€è¦åœ¨è¦–çª—å…§é¡¯ç¤ºæœ€å¤§æ¨™é¡Œ
                continue;
            }

            // List item: * å…§å®¹ æˆ– - å…§å®¹
            if (line.startsWith('* ') || line.startsWith('- ')) {
                if (!inList) { html += '<ul>'; inList = true; }
                
                // è™•ç†è¡Œå…§ç²—é«”èˆ‡åå¼•è™Ÿ (code)
                let text = line.substring(2);
                text = processInlineFormatting(text);
                
                html += `<li>${text}</li>`;
                continue;
            }

            // æ®µè½ Quote
            if (line.startsWith('> ')) {
                if (inList) { html += '</ul>'; inList = false; }
                let text = line.substring(2);
                text = processInlineFormatting(text);
                html += `<p style="color: #666; font-style: italic;">${text}</p>`;
                continue;
            }

            // ä¸€èˆ¬æ®µè½
            if (inList) { html += '</ul>'; inList = false; }
            let text = processInlineFormatting(line);
            html += `<p>${text}</p>`;
        }

        if (inList) html += '</ul>';

        return html;
    }

    function processInlineFormatting(text) {
        let result = escapeHtml(text);
        
        // ç²—é«” **text**
        result = result.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
        // å–®æ˜Ÿè™Ÿæ–œé«” *text*
        result = result.replace(/\*(.*?)\*/g, '<em>$1</em>');
        // code `text`
        result = result.replace(/`(.*?)`/g, '<code style="background:rgba(0,0,0,0.05);padding:2px 4px;border-radius:4px;color:#d32f2f;">$1</code>');
        // é€£çµ [text](url)
        result = result.replace(/\[(.*?)\]\((.*?)\)/g, '<a href="$2" target="_blank" style="color:#1565C0;">$1</a>');
        
        return result;
    }

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    return { init, showModal };
})();

