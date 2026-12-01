// ============================================
// 帳號設定模組 — 字型/大小/顏色預設值管理
// ============================================
PostIt.Settings = (function () {
    'use strict';

    // 系統預設值
    const DEFAULTS = {
        fontFamily: 'Caveat',
        fontSize: 20,
        fontColor: 'rgba(0,0,0,0.78)',
        defaultNoteColor: 'random',
        boardBgImage: '', // 白板背景（空白表示預設紋理）
        enableDealRadar: true // 使用者自行控制是否啟用好物雷達
    };

    // 可用字型清單
    const FONT_OPTIONS = [
        { value: 'Caveat', label: 'Caveat（手寫風）' },
        { value: 'Noto Sans TC', label: 'Noto Sans TC（中文正黑）' },
        { value: 'Inter', label: 'Inter（現代無襯線）' },
        { value: 'Comic Neue', label: 'Comic Neue（漫畫風）' },
        { value: 'Kalam', label: 'Kalam（手寫風）' }
    ];

    // 預設字體顏色選項
    const FONT_COLOR_PRESETS = [
        'rgba(0,0,0,0.78)',  // 深黑（預設）
        '#333333',            // 深灰
        '#1a1a1a',            // 幾乎全黑
        '#1565C0',            // 深藍
        '#c62828',            // 深紅
        '#2e7d32',            // 深綠
        '#6A1B9A'             // 深紫
    ];

    let accountSettings = null; // 當前帳號設定（從 Firestore 載入）
    let dealRadarAuthorized = null; // 管理員授權狀態（從 Firestore 使用者文件根層級讀取）

    // -------- 載入帳號設定 --------
    // ⚠️ 重要前置條件：auth.js 的 saveProfile() 必須在本函式被呼叫前完成（需 await）。
    //    若 saveProfile 的 Firestore .set() 與本函式的 .get() 同時進行，
    //    Firebase SDK 會回傳被污染的「延遲補償快取」，導致 settings 欄位消失。
    //    詳見：docs/bug_report_background_persistence.md（2026-04-12 記錄）
    async function load() {
        const uid = PostIt.Auth.getUid();
        if (!uid) return;

        try {
            const db = PostIt.Firebase.getDb();
            const doc = await db.collection('users').doc(uid).get();
            if (uid !== PostIt.Auth.getUid()) return;
            if (doc.exists && doc.data().settings) {
                accountSettings = { ...DEFAULTS, ...doc.data().settings };
            } else {
                accountSettings = { ...DEFAULTS };
                // 防護性警告：如果文件存在但沒有 settings，很可能是 Race Condition 又復發了
                if (doc.exists && !doc.data().settings) {
                    console.warn('[Settings] ⚠️ Firestore 文件存在但缺少 settings 欄位！',
                        '可能是 auth.js saveProfile 的 await 被移除，導致延遲補償快取競爭。',
                        '請檢查 auth.js onAuthStateChanged 中的 saveProfile 是否有 await。');
                }
            }

            // 讀取管理員授權狀態（存放在使用者文件根層級，非 settings 內）
            if (doc.exists && typeof doc.data().dealRadarAuthorized === 'boolean') {
                dealRadarAuthorized = doc.data().dealRadarAuthorized;
            } else {
                dealRadarAuthorized = null; // 尚未設定（由 isDealRadarAuthorized 判斷）
            }
            console.log('[Settings] 帳號設定已載入:', accountSettings);
        } catch (error) {
            if (uid !== PostIt.Auth.getUid()) return;
            dealRadarAuthorized = null;
            console.error('[Settings] 載入設定失敗:', error);
            accountSettings = { ...DEFAULTS };
        }
    }

    // -------- 儲存帳號設定到 Firestore --------
    async function save(newSettings) {
        const uid = PostIt.Auth.getUid();
        if (!uid) return;

        try {
            const db = PostIt.Firebase.getDb();
            // 在本地先行完整合併設定
            const mergedSettings = { ...(accountSettings || DEFAULTS), ...newSettings };
            
            await db.collection('users').doc(uid).set({
                settings: mergedSettings
            }, { merge: true });

            accountSettings = mergedSettings;
            console.log('[Settings] 帳號設定已儲存:', accountSettings);
        } catch (error) {
            console.error('[Settings] 儲存設定失敗:', error);
            throw error;
        }
    }

    // -------- 重設為系統預設 --------
    async function reset() {
        const uid = PostIt.Auth.getUid();
        if (!uid) return;

        try {
            const db = PostIt.Firebase.getDb();
            await db.collection('users').doc(uid).set({
                settings: DEFAULTS
            }, { merge: true });

            accountSettings = { ...DEFAULTS };
            console.log('[Settings] 已重設為系統預設');
        } catch (error) {
            console.error('[Settings] 重設失敗:', error);
            throw error;
        }
    }

    // -------- 取得有效設定（合併帳號預設 + 單卡覆蓋） --------
    // 優先順序: 單卡 > 帳號預設 > 系統預設
    function getEffective(noteData) {
        const base = accountSettings || DEFAULTS;
        return {
            fontFamily: noteData.fontFamily || base.fontFamily || DEFAULTS.fontFamily,
            fontSize: noteData.fontSize || base.fontSize || DEFAULTS.fontSize,
            fontColor: noteData.fontColor || base.fontColor || DEFAULTS.fontColor
        };
    }

    // -------- 取得帳號設定（唯讀） --------
    function getAccountSettings() {
        return accountSettings || { ...DEFAULTS };
    }

    // -------- AI API Key 管理 (純本地端儲存) --------
    const AI_KEY_STORAGE_KEY = 'postit_gemini_api_key';

    function getAiKey() {
        const key = localStorage.getItem(AI_KEY_STORAGE_KEY);
        return key ? key.trim() : '';
    }

    function setAiKey(key) {
        if (!key || key.trim() === '') {
            localStorage.removeItem(AI_KEY_STORAGE_KEY);
        } else {
            localStorage.setItem(AI_KEY_STORAGE_KEY, key.trim());
        }
    }

    // -------- MiniMax API Key & 引擎管理 (純本地端儲存) --------
    const MINIMAX_KEY_STORAGE_KEY = 'postit_minimax_api_key';
    const AI_ENGINE_STORAGE_KEY = 'postit_ai_engine'; // 'gemini' | 'minimax'

    function getMinimaxKey() {
        const key = localStorage.getItem(MINIMAX_KEY_STORAGE_KEY);
        return key ? key.trim() : '';
    }

    function setMinimaxKey(key) {
        if (!key || key.trim() === '') {
            localStorage.removeItem(MINIMAX_KEY_STORAGE_KEY);
        } else {
            localStorage.setItem(MINIMAX_KEY_STORAGE_KEY, key.trim());
        }
    }

    function getAiEngine() {
        const engine = localStorage.getItem(AI_ENGINE_STORAGE_KEY);
        return engine ? engine.trim() : 'gemini';
    }

    function setAiEngine(engine) {
        localStorage.setItem(AI_ENGINE_STORAGE_KEY, engine || 'gemini');
    }


    // -------- Ollama 本地備援設定 (純本地端儲存) --------
    const OLLAMA_SETTINGS_KEY = 'postit_ollama_settings';
    const DEFAULT_OLLAMA_SETTINGS = {
        enableFallback: false,
        url: 'http://localhost:11434',
        model: ''
    };

    function getOllamaSettings() {
        try {
            const raw = localStorage.getItem(OLLAMA_SETTINGS_KEY);
            if (raw) {
                return { ...DEFAULT_OLLAMA_SETTINGS, ...JSON.parse(raw) };
            }
        } catch (e) {
            console.warn('[Settings] 解析 Ollama 設定失敗', e);
        }
        return { ...DEFAULT_OLLAMA_SETTINGS };
    }

    function setOllamaSettings(settings) {
        try {
            const current = getOllamaSettings();
            const merged = { ...current, ...settings };
            localStorage.setItem(OLLAMA_SETTINGS_KEY, JSON.stringify(merged));
            return merged;
        } catch (e) {
            console.error('[Settings] 儲存 Ollama 設定失敗', e);
        }
    }

    // -------- 取得系統預設 --------
    function getDefaults() {
        return { ...DEFAULTS };
    }

    // -------- 取得字型選項清單 --------
    function getFontOptions() {
        return FONT_OPTIONS;
    }

    // -------- 取得字體顏色預設值 --------
    function getFontColorPresets() {
        return FONT_COLOR_PRESETS;
    }

    // -------- 好物雷達授權判斷 --------
    // 管理員永遠授權；非管理員需由管理員在後台明確開啟
    function isDealRadarAuthorized() {
        // 管理員帳號永遠自動授權
        if (typeof PostIt.AdminAccess !== 'undefined') {
            const user = (typeof PostIt.Auth !== 'undefined') ? PostIt.Auth.getUser() : null;
            if (user && user.email && PostIt.AdminAccess.isAdmin(user.email)) {
                return true;
            }
        }
        // 非管理員：需要 dealRadarAuthorized 明確為 true
        return dealRadarAuthorized === true;
    }

    // -------- 好物雷達開關（使用者自行控制） --------
    function getDealRadarEnabled() {
        const settings = accountSettings || DEFAULTS;
        return settings.enableDealRadar !== false; // 預設 true
    }

    return {
        load, save, reset,
        getEffective, getAccountSettings, getDefaults,
        getFontOptions, getFontColorPresets,
        getAiKey, setAiKey,
        getMinimaxKey, setMinimaxKey,
        getAiEngine, setAiEngine,
        getOllamaSettings, setOllamaSettings,
        isDealRadarAuthorized, getDealRadarEnabled
    };
})();
