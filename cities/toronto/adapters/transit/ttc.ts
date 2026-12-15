import { defineAdapter } from '../../../../server/src/core/adapter.ts';
import { inBounds, type Entity } from '../../../../shared/model.ts';
import { CITY } from '../../../../shared/city.ts';
import { gtfsRoutes, vehiclePositions, type GtfsRoute } from '../../../../server/src/adapters/transit/_gtfs.ts';
import { kindOf } from '../../../../server/src/adapters/transit/gtfs-rt.ts';

// A successful fetch can contain an old fix. Do not renew its life on each poll.
export function ttcExpiry(t: number, now: number) {
  if (!Number.isFinite(t) || t > now + 60_000 || t <= now - 120_000) return null;
  return Math.min(t + 120_000, now + 90_000);
}

const TTC = CITY.transit?.find((t) => t.id === 'ttc');
const VEHICLES_URL = TTC?.vehicles ?? 'https://bustime.ttc.ca/gtfsrt/vehicles';
const GTFS_URL =
  TTC?.gtfs ??
  'https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset/b811ead4-6eaf-4adb-8408-d389fb5a069c/resource/c920e221-7a1c-488b-8c5b-6d8cd4e85eaf/download/completegtfs.zip';

/**
 * TTC live buses and streetcars from GTFS-realtime VehiclePositions, enriched with TTC's static GTFS routes.
 * Overrides the engine's generic gtfs-rt adapter for `transit-ttc` because TTC's complete GTFS zip (~67 MB)
 * exceeds the default 30 MB HTTP buffer cap and benefits from persistent route caching.
 */
export default defineAdapter({
  id: 'transit-ttc',
  intervalMs: 15e3,
  staleAfterMs: 120e3,
  async poll(ctx) {
    const d = vehiclePositions(await ctx.buffer(VEHICLES_URL, { timeoutMs: 15e3 }));
    let routes = ctx.cacheGet<Record<string, GtfsRoute>>('routes');
    if (!routes) {
      try {
        const zip = await ctx.buffer(GTFS_URL, { timeoutMs: 90e3, maxBytes: 120e6 });
        routes = gtfsRoutes(zip);
        if (Object.keys(routes).length > 0) ctx.cacheSet('routes', routes, 24 * 3600e3);
      } catch {
        routes = ctx.cacheGet<Record<string, GtfsRoute>>('routes-stale') ?? {};
      }
      if (routes && Object.keys(routes).length > 0) ctx.cacheSet('routes-stale', routes, 7 * 864e5);
    }

    const now = Date.now();
    const out: Entity[] = [];
    for (const v of d.vehicles) {
      if (!v.id || !inBounds(v.lat, v.lon, 0.05)) continue;
      const t = v.t ?? d.t;
      if (!t) continue;
      const expires = ttcExpiry(t, now);
      if (!expires) continue;
      const r = v.route ? routes?.[v.route] : undefined;
      const kind = kindOf(r?.type);
      const rail = kind !== 'bus';
      const short = r?.short ?? v.route ?? '';
      const name = r?.name || short;
      out.push({
        id: `transit-ttc:${v.id}`,
        kind,
        source: 'transit-ttc',
        basis: 'observed',
        label: rail ? (short ? `${short} ${name}`.trim() : name || 'TTC') : short ? `${short}` : 'TTC',
        lat: v.lat,
        lon: v.lon,
        heading: v.bearing,
        speed: v.speed,
        t,
        expires,
        props: {
          route: rail ? v.route : short || v.route,
          routeName: name || undefined,
          agency: 'TTC',
          vehicle: v.label ?? v.id,
          color: r?.color,
          trip: v.trip,
          occupancy: occupancyLabel(v.occupancy),
        },
      });
    }
    if (!out.length) throw new Error('no TTC vehicles in bounds');
    ctx.setEntities(out);
  },
});

const OCC = [
  'empty',
  'many seats available',
  'few seats available',
  'standing room only',
  'crushed standing room only',
  'full',
  'not accepting passengers',
];
const occupancyLabel = (v: number | undefined) => (v == null ? undefined : OCC[v]);
