import { defineAdapter, plain, ts } from '../../../../server/src/core/adapter.ts';
import { inBounds, type CityEvent } from '../../../../shared/model.ts';

const URL = 'https://secure.toronto.ca/opendata/cart/road_restrictions/v3?format=json';

const classScore = (rc: string) =>
  /expressway/i.test(rc) ? 4 : /major arterial/i.test(rc) ? 3 : /arterial/i.test(rc) ? 2 : /collector/i.test(rc) ? 1 : 0;

const impactScore = (imp: string) => (/high/i.test(imp) ? 3 : /medium|moderate/i.test(imp) ? 2 : /low/i.test(imp) ? 1 : 0);

function parsePolyline(raw: string | null | undefined): [number, number][] | undefined {
  if (!raw) return undefined;
  const pts: [number, number][] = [];
  for (const m of String(raw).matchAll(/\[(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\]/g)) {
    const lon = +m[1];
    const lat = +m[2];
    if (Number.isFinite(lat) && Number.isFinite(lon)) pts.push([lat, lon]);
  }
  return pts.length >= 2 ? pts : undefined;
}

export function parseRoadRestrictions(data: any, now = Date.now(), limit = 250): CityEvent[] {
  const rows: any[] = Array.isArray(data?.Closure) ? data.Closure : Array.isArray(data) ? data : [];
  const active: { score: number; ev: CityEvent }[] = [];

  for (const r of rows) {
    if (r.expired === 1 || r.expired === true) continue;
    const lat = +(r.latitude ?? NaN);
    const lon = +(r.longitude ?? NaN);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !inBounds(lat, lon)) continue;

    const start = r.startTime ? +r.startTime : undefined;
    const end = r.endTime ? +r.endTime : undefined;
    if (start && start > now + 24 * 3600e3) continue;
    if (end && end < now) continue;

    const rc = String(r.roadClass ?? '');
    const imp = String(r.currImpact || r.maxImpact || '');
    const closed = /ROAD_CLOSED/i.test(String(r.type ?? ''));
    const score = classScore(rc) * 10 + impactScore(imp) * 3 + (closed ? 4 : 0);

    const road = String(r.road ?? '').trim();
    const name = plain(r.name || road || 'Road restriction', 150);
    const desc = plain(r.description ?? '', 240);
    const severity: 0 | 1 | 2 | 3 =
      classScore(rc) >= 3 && (closed || impactScore(imp) >= 2) ? 2 : classScore(rc) >= 2 || closed ? 1 : 0;

    const path = parsePolyline(r.geoPolyline);
    const t = ts(Number(r.lastUpdated)) ?? ts(Number(r.createdTime)) ?? now;

    active.push({
      score,
      ev: {
        id: `toronto-roads:${r.id}`,
        kind: closed ? 'road-closure' : 'construction',
        source: 'toronto-roads',
        title: closed && !/clos/i.test(name) ? `${name} closed` : name,
        detail: [desc, rc, imp && imp !== 'None' ? `${imp} impact` : ''].filter(Boolean).join(' · ') || undefined,
        lat,
        lon,
        place: road || undefined,
        t,
        start,
        end,
        severity,
        basis: 'observed',
        url: r.URL || 'https://www.toronto.ca/services-payments/streets-parking-transportation/road-restrictions-closures/restrictions-map/',
        expires: end ?? now + 6 * 3600e3,
        props: {
          roadClass: rc || undefined,
          impact: imp || undefined,
          type: r.type,
          ...(path ? { path } : {}),
        },
      },
    });
  }

  active.sort((a, b) => b.score - a.score || b.ev.t - a.ev.t);
  return active.slice(0, limit).map((x) => x.ev);
}

/** City of Toronto active road restrictions and closures (prioritizing expressways & arterials). */
export default defineAdapter({
  id: 'toronto-roads',
  intervalMs: 5 * 60e3,
  staleAfterMs: 30 * 60e3,
  async poll(ctx) {
    const data = await ctx.json<any>(URL, { timeoutMs: 30e3 });
    ctx.setEvents(parseRoadRestrictions(data));
  },
});
