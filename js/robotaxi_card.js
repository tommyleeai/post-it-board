// Robotaxi Tracker card: Tesla / every city / unsupervised / active in 30 days.
window.PostIt = window.PostIt || {};

PostIt.RobotaxiCard = (function () {
    'use strict';

    const VEHICLES_URL = 'https://robotaxitracker.com/v1/api/compat/vehicles?limit=5000';
    const DMV_URL = 'https://robotaxitracker.com/v1/api/texas-dmv/vins';
    const SOURCE_URL = 'https://robotaxitracker.com/';
    const REFRESH_MS = 60 * 60 * 1000;
    const ACTIVE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
    const RETIRED_GRACE_MS = 30 * 24 * 60 * 60 * 1000;
    const DMV_MAX_AGE_MS = 15 * 24 * 60 * 60 * 1000;
    const STORAGE_KEY = 'postit.robotaxi.lastResult';
    const TEXAS_AREAS = new Set([
        'austin', 'austin-waymo', 'dallas', 'dallas-waymo',
        'houston', 'houston-waymo', 'san-antonio', 'san-antonio-waymo'
    ]);

    let timer = null;
    let inFlight = null;
    let lastResult = loadStoredResult();
    let status = lastResult ? 'stale' : 'idle';
    let lastError = '';

    function loadStoredResult() {
        try {
            const value = JSON.parse(localStorage.getItem(STORAGE_KEY));
            return value && Number.isFinite(value.active) && Number.isFinite(value.total) ? value : null;
        } catch (_) {
            return null;
        }
    }

    function isRetired(vehicle, dmv, now) {
        if (now - vehicle.lastSpotted < RETIRED_GRACE_MS) return false;
        if (!vehicle.vin || !TEXAS_AREAS.has(vehicle.serviceArea?.slug)) return false;

        const generatedAt = Date.parse(dmv?.generated_at || '');
        if (!Number.isFinite(generatedAt) || now - generatedAt > DMV_MAX_AGE_MS) return false;

        const vin = vehicle.vin.trim().toUpperCase();
        const record = dmv.vins?.[vin] || null;
        if (!record || record.provider !== vehicle.provider) return true;
        return record.last_seen !== dmv.generated_at;
    }

    function calculate(vehicles, dmv, now = Date.now()) {
        if (!Array.isArray(vehicles) || !dmv?.vins || typeof dmv.vins !== 'object') {
            throw new Error('Robotaxi data has an unexpected format');
        }

        const fleet = vehicles.filter(vehicle =>
            vehicle?.provider === 'tesla' &&
            !vehicle.isTestVehicle &&
            !isRetired(vehicle, dmv, now) &&
            (!vehicle.serviceArea || vehicle.serviceArea.slug !== 'bay_area')
        );
        const active = fleet.filter(vehicle =>
            Number.isFinite(vehicle.lastSpotted) &&
            vehicle.lastSpotted >= now - ACTIVE_WINDOW_MS
        ).length;

        return { active, total: fleet.length };
    }

    async function fetchJson(url) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 20000);
        try {
            const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return await response.json();
        } finally {
            clearTimeout(timeout);
        }
    }

    function formatCheckedAt(value) {
        if (!value) return '尚未更新';
        return new Intl.DateTimeFormat('zh-TW', {
            timeZone: 'America/Los_Angeles',
            month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
            hour12: false
        }).format(new Date(value));
    }

    function renderInner(result = lastResult) {
        const hasData = result && Number.isFinite(result.active) && Number.isFinite(result.total);
        const active = hasData ? result.active : '--';
        const total = hasData ? result.total : '--';
        const delta = hasData && Number.isFinite(result.delta) ? result.delta : null;
        const deltaText = delta === null ? '等待下一次比較' : delta === 0 ? '無變化' : `${delta > 0 ? '+' : ''}${delta}`;
        const deltaClass = delta === null || delta === 0 ? 'neutral' : delta > 0 ? 'up' : 'down';
        const statusText = status === 'loading' ? '更新中' : status === 'error' ? '更新異常' : status === 'stale' ? '上次資料' : '即時資料';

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
                    <span>All cities</span><span>30d</span><span>Unsupervised</span>
                </div>
                <div class="robotaxi-card-change ${deltaClass}">
                    <i class="fa-solid ${delta > 0 ? 'fa-arrow-up' : delta < 0 ? 'fa-arrow-down' : 'fa-minus'}"></i>
                    相較上次：${deltaText}
                </div>
                ${status === 'error' ? `<div class="robotaxi-card-error">${lastError || '無法取得最新資料，保留上次結果'}</div>` : ''}
                <div class="robotaxi-card-footer">
                    <a href="${SOURCE_URL}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">Robotaxi Tracker <i class="fa-solid fa-arrow-up-right-from-square"></i></a>
                    <button type="button" title="立即更新" aria-label="立即更新 Robotaxi Active" onclick="event.stopPropagation(); PostIt.RobotaxiCard.refresh()">
                        <i class="fa-solid fa-rotate ${status === 'loading' ? 'fa-spin' : ''}"></i>
                    </button>
                </div>
                <div class="robotaxi-card-updated">最後檢查（洛杉磯）：${formatCheckedAt(result?.checkedAt)}</div>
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

        inFlight = Promise.all([fetchJson(VEHICLES_URL), fetchJson(DMV_URL)])
            .then(([vehicles, dmv]) => {
                const checkedAt = Date.now();
                const next = calculate(vehicles, dmv, checkedAt);
                next.checkedAt = checkedAt;
                next.delta = lastResult && Number.isFinite(lastResult.active)
                    ? next.active - lastResult.active
                    : null;
                lastResult = next;
                status = 'live';
                localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
                return next;
            })
            .catch(error => {
                status = 'error';
                lastError = error?.name === 'AbortError' ? '資料來源逾時，保留上次結果' : '無法取得最新資料，保留上次結果';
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
            refresh();
        }
        return noteId;
    }

    function onBoardUpdate(notes) {
        if (!Object.values(notes).some(note => note.type === 'robotaxi_card')) { stop(); return; }
        init();
    }

    function init() {
        if (timer) return;
        if (!lastResult || Date.now() - lastResult.checkedAt >= REFRESH_MS) refresh();
        timer = setInterval(refresh, REFRESH_MS);
    }

    function stop() {
        clearInterval(timer);
        timer = null;
    }

    return { init, onBoardUpdate, stop, refresh, render, createCard, calculate };
})();
