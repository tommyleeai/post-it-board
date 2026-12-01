const austinDate = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit'
});
const isoDay = /^\d{4}-\d{2}-\d{2}$/;
const source = 'https://robotaxilog.com/api/cars';

export function calculate(data, now = Date.now()) {
    if (!Array.isArray(data?.cars) || !data.cars.length) throw new Error('Missing fleet');
    const parts = Object.fromEntries(austinDate.formatToParts(now).map(part => [part.type, part.value]));
    const today = `${parts.year}-${parts.month}-${parts.day}`;
    const firstDay = new Date(Date.parse(today) - 29 * 86400000).toISOString().slice(0, 10);
    let active = 0;
    let total = 0;
    for (const car of data.cars) {
        if (typeof car?.unsupervised !== 'boolean' || typeof car.testVehicle !== 'boolean'
            || typeof car.deprecated !== 'boolean') throw new Error('Invalid fleet record');
        if (!car.unsupervised || car.testVehicle || car.deprecated) continue;
        const seen = car.lastSeen || car.firstSeen;
        if (!isoDay.test(seen)) throw new Error('Missing sighting date');
        total++;
        if (seen >= firstDay && seen <= today) active++;
    }
    return { active, total };
}

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        if (url.pathname !== '/fleet' || url.search) return new Response(null, { status: 404 });
        if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
        const cache = caches.default;
        const cached = await cache.match(url.href);
        if (cached) return cached;
        const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
        try {
            const upstream = await fetch(source, {
                headers: { 'User-Agent': 'PostItBoard/1.0 (+https://post.tommylee.ai)' },
                signal: AbortSignal.timeout(12000), redirect: 'manual'
            });
            if (!upstream.ok) throw new Error('Upstream HTTP ' + upstream.status);
            const data = await upstream.json();
            const checkedAt = Date.now();
            const counts = calculate(data, checkedAt);
            const result = Response.json({ ...counts, checkedAt }, {
                headers: { ...headers, 'Cache-Control': 'public, max-age=60' }
            });
            ctx.waitUntil(cache.put(url.href, result.clone()));
            return result;
        } catch (error) {
            console.error('Fleet refresh failed:', error.message);
            return Response.json({ error: 'Fleet data unavailable' }, { status: 502, headers });
        }
    }
};
