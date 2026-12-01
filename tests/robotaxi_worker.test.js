const assert = require('node:assert/strict');
const test = require('node:test');

const activeCar = { unsupervised: true, deprecated: false, testVehicle: false, firstSeen: '2026-11-01' };

test('counts a 30-day Austin calendar window through the fall clock change', async () => {
    // It is still Nov 30 in Austin, even though it is Dec 1 in UTC.
    const now = Date.parse('2026-12-01T05:30Z');
    const cars = [
        activeCar,
        { ...activeCar, lastSeen: '2026-11-30' },
        { ...activeCar, firstSeen: '2026-10-31' },
        { ...activeCar, firstSeen: '2026-12-01' },
        { ...activeCar, deprecated: true },
        { ...activeCar, unsupervised: false },
        { ...activeCar, testVehicle: true }
    ];
    const { calculate } = await import('../workers/robotaxi/index.mjs');
    const result = calculate({ cars }, now);
    assert.equal(result.active, 2);
    assert.equal(result.total, 4);
    for (const malformed of [null, {}, { cars: [] }, { cars: [{}] }]) {
        assert.throws(() => calculate(malformed, now));
    }
});
