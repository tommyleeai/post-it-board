// Tesla vehicles seen in the last 30 Austin calendar days, from The Robotaxi Log.
window.PostIt = window.PostIt || {};

PostIt.RobotaxiCard = (function () {
    'use strict';

    const SOURCE_URL = 'https://robotaxilog.com/';
    const FLEET_URL = 'https://postit-robotaxi.tommylee.workers.dev/fleet';
    const REFRESH_MS = 60 * 60 * 1000;
    const STORAGE_KEY = 'postit.robotaxi.austin.lastResult';
    const LEGACY_KEY = 'postit.robotaxi.lastResult';

    let timer = null;
    let inFlight = null;
    let lastResult = loadStoredResult(STORAGE_KEY);
    const legacyResult = lastResult ? null : loadStoredResult(LEGACY_KEY);
    let status = lastResult ? 'stale' : 'idle';
    let lastError = '';

    function loadStoredResult(key) {
        try {
            const value = JSON.parse(localStorage.getItem(key));
            return validResult(value) ? value : null;
        } catch (_) {
            return null;
        }
    }

    function validResult(value) {
        return value && Number.isSafeInteger(value.active) && Number.isSafeInteger(value.total)
            && value.active >= 0 && value.active <= value.total && Number.isFinite(value.checkedAt);
    }

    async function fetchJson(url) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 20000);
        try {
            const response = await fetch(url, {
                signal: controller.signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer'
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return await response.json();
        } finally {
            clearTimeout(timeout);
        }
    }

    function formatCheckedAt(value) {
        if (!Number.isFinite(value) || !Number.isFinite(new Date(value).getTime())) return '未知';
        return new Intl.DateTimeFormat('zh-TW', {
            timeZone: 'America/Los_Angeles',
            year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
            hour12: false
        }).format(new Date(value));
    }

    function renderInner(result = lastResult || legacyResult) {
        const legacy = result && result === legacyResult;
        const hasData = result && Number.isFinite(result.active) && Number.isFinite(result.total);
        const active = hasData ? result.active : '--';
        const total = hasData ? result.total : '--';
        const delta = hasData && Number.isFinite(result.delta) ? result.delta : null;
        const deltaText = delta === null ? '等待下一次比較' : delta === 0 ? '無變化' : `${delta > 0 ? '+' : ''}${delta}`;
        const deltaClass = delta === null || delta === 0 ? 'neutral' : delta > 0 ? 'up' : 'down';
        const statusText = {
            idle: hasData ? '上次資料' : '等待資料', loading: '更新中', error: hasData ? '上次資料' : '暫無資料',
            stale: '上次資料', live: '已更新'
        }[status];

        return `
            <div class="robotaxi-card-shell">
                <div class="robotaxi-card-topline">
                    <div>
                        <div class="robotaxi-card-kicker">TESLA ROBOTAXI</div>
                        <div class="robotaxi-card-title">Active fleet</div>
                    </div>
                    <span class="robotaxi-card-status ${status}"><span></span>${statusText}</span>
                </div>
                <div class="robotaxi-card-number-row">
                    <span class="robotaxi-card-number">${active}</span>
                    <span class="robotaxi-card-total">of ${total}</span>
                </div>
                <div class="robotaxi-card-meta">
                    <span>${legacy ? 'All cities' : 'Austin, TX'}</span><span>30d</span><span>Unsupervised</span>
                </div>
                <div class="robotaxi-card-change ${deltaClass}">
                    <i class="fa-solid ${delta > 0 ? 'fa-arrow-up' : delta < 0 ? 'fa-arrow-down' : 'fa-minus'}"></i>
                    相較上次：${deltaText}
                </div>
                ${status === 'error' ? `<div class="robotaxi-card-error">${lastError}</div>` : ''}
                <div class="robotaxi-card-footer">
                    <a href="${legacy ? 'https://robotaxitracker.com/' : SOURCE_URL}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">${legacy ? 'Robotaxi Tracker' : 'The Robotaxi Log'} <i class="fa-solid fa-arrow-up-right-from-square"></i></a>
                    <button type="button" title="立即更新" aria-label="立即更新 Robotaxi Active" onclick="event.stopPropagation(); PostIt.RobotaxiCard.refresh()">
                        <i class="fa-solid fa-rotate ${status === 'loading' ? 'fa-spin' : ''}"></i>
                    </button>
                </div>
                ${hasData ? `<div class="robotaxi-card-updated">上次成功讀取（洛杉磯）：${formatCheckedAt(result.checkedAt)}</div>` : ''}
            </div>`;
    }

    function render() {
        return renderInner();
    }

    function applyToCards() {
        document.querySelectorAll('.sticky-note.robotaxi-card-note .note-content').forEach(content => {
            content.innerHTML = renderInner();
        });
    }

    async function refresh() {
        if (inFlight) return inFlight;
        status = 'loading';
        lastError = '';
        applyToCards();

        inFlight = fetchJson(FLEET_URL)
            .then(data => {
                if (!validResult(data)) throw new Error('Invalid Robotaxi fleet totals');
                status = 'live';
                if (lastResult && data.checkedAt <= lastResult.checkedAt) return lastResult;
                const { active, total, checkedAt } = data;
                const next = { active, total, checkedAt, delta: lastResult ? active - lastResult.active : null };
                lastResult = next;
                try {
                    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
                } catch (error) {
                    console.warn('[RobotaxiCard] unable to cache result:', error);
                }
                return next;
            })
            .catch(error => {
                status = 'error';
                lastError = error?.name === 'AbortError' ? '資料來源逾時，可開啟來源查看。' : '無法連線取得最新數字，可開啟來源查看。';
                console.error('[RobotaxiCard] refresh failed:', error);
                return lastResult;
            })
            .finally(() => {
                inFlight = null;
                applyToCards();
            });

        return inFlight;
    }

    async function createCard() {
        const existing = Object.values(PostIt.Note.getCache()).find(note => note.type === 'robotaxi_card');
        if (existing) {
            PostIt.Note.updatePosition(existing.id, existing.x, existing.y, PostIt.Drag.getMaxZIndex() + 1);
            PostIt.Board.showToast('Robotaxi Active 卡牌已經在目前白板上', 'info');
            refresh();
            return existing.id;
        }

        const noteId = await PostIt.Note.create(
            'Tesla Robotaxi Active 30d',
            'robotaxi_card',
            '#0b1324',
            'user',
            { x: 58, y: 18, zIndex: PostIt.Drag.getMaxZIndex() + 1 }
        );
        if (noteId) {
            PostIt.Note.updateNote(noteId, { rotation: 0 });
            PostIt.Board.showToast('已新增 Robotaxi Active 卡牌', 'success');
            init();
        }
        return noteId;
    }

    function onBoardUpdate(notes) {
        if (!Object.values(notes).some(note => note.type === 'robotaxi_card')) { stop(); return; }
        init();
    }

    function init() {
        if (timer) return;
        refresh();
        timer = setInterval(refresh, REFRESH_MS);
    }

    function stop() {
        clearInterval(timer);
        timer = null;
    }

    return { init, onBoardUpdate, stop, refresh, render, createCard };
})();
