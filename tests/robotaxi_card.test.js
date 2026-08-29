const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const storage = new Map();
const context = {
    console,
    AbortController,
    Intl,
    Date,
    fetch: async () => { throw new Error('fetch should not run in calculation tests'); },
    localStorage: {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value)
    },
    document: { querySelectorAll: () => [] },
    setInterval: () => 1,
    setTimeout,
    clearTimeout,
    window: { PostIt: {} }
};
context.PostIt = context.window.PostIt;

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'robotaxi_card.js'), 'utf8');
vm.runInNewContext(source, context, { filename: 'robotaxi_card.js' });

const now = Date.parse('2026-08-29T03:00:00Z');
const day = 24 * 60 * 60 * 1000;
const generatedAt = '2026-08-29T02:00:00.000Z';
const base = {
    provider: 'tesla',
    isTestVehicle: false,
    lastSpotted: now - day,
    serviceArea: { slug: 'austin' }
};
const vehicles = [
    { ...base, id: 'active-austin', vin: 'ACTIVE1' },
    { ...base, id: 'active-no-area', vin: null, serviceArea: null },
    { ...base, id: 'inactive-registered', vin: 'REGISTERED1', lastSpotted: now - 45 * day },
    { ...base, id: 'retired', vin: 'RETIRED1', lastSpotted: now - 45 * day },
    { ...base, id: 'supervised', vin: 'BAY1', serviceArea: { slug: 'bay_area' } },
    { ...base, id: 'test', vin: 'TEST1', isTestVehicle: true },
    { ...base, id: 'waymo', vin: 'WAYMO1', provider: 'waymo' }
];
const dmv = {
    generated_at: generatedAt,
    vins: {
        REGISTERED1: { provider: 'tesla', last_seen: generatedAt }
    }
};

assert.deepEqual(
    JSON.parse(JSON.stringify(context.PostIt.RobotaxiCard.calculate(vehicles, dmv, now))),
    { active: 2, total: 3 }
);
assert.throws(() => context.PostIt.RobotaxiCard.calculate(null, dmv, now));

console.log('robotaxi_card tests passed');
