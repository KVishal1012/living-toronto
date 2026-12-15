import { updateRailImage } from './_rail-image.ts';
import { defineAdapter, HttpError, ts } from '../../../../server/src/core/adapter.ts';
import { vehiclePositions, type RtVehicle } from '../../../../server/src/adapters/transit/_gtfs.ts';
import { inBounds, type Entity } from '../../../../shared/model.ts';
import transport from '../../static/transport.json' with { type: 'json' };

type Agency = 'GO' | 'UP';
const lines: Record<string, {name: string; color: string}> = transport.regional;
const base = 'https://api.openmetrolinx.com/OpenDataAPI/api/V1/';
const timestamp = (value: unknown) => ts(typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value);

// Metrolinx documents a JSON representation. Some clients receive binary GTFS-RT.
export function regionalFeed(body: Buffer): {t?: number; vehicles: RtVehicle[]} {
  if (!/^\s*\{/.test(body.subarray(0,64).toString())) {
    if (body[0] !== 10) throw new Error('Expected GTFS-RT');
    return vehiclePositions(body);
  }
  const data = JSON.parse(body.toString());
  if (!data.header || !Array.isArray(data.entity)) throw new Error('Invalid GTFS-RT JSON');
  const vehicles: RtVehicle[] = [];
  for (const item of data.entity) {
    const v = item?.vehicle, p = v?.position;
    if (!p || item.is_deleted || item.isDeleted) continue;
    vehicles.push({
      id: String(v.vehicle?.id || item.id || ''), label: v.vehicle?.label,
      trip: v.trip?.trip_id ?? v.trip?.tripId, route: v.trip?.route_id ?? v.trip?.routeId,
      lat: p.latitude, lon: p.longitude, speed: p.speed, bearing: p.bearing, t: timestamp(v.timestamp),
    });
  }
  return { t: timestamp(data.header.timestamp), vehicles };
}

export function trains(agency: Agency, feed: ReturnType<typeof regionalFeed>, now: number): Entity[] {
  const source = agency === 'GO' ? 'metrolinx-go' : 'metrolinx-up';
  const found = new Map<string, Entity>();
  if (feed.t && (now-feed.t >= 180000 || feed.t > now+60000)) throw new Error('Stale Metrolinx feed');
  for (const v of feed.vehicles) {
    const t = v.t ?? feed.t;
    if (!t || !Number.isFinite(t) || now-t >= 180000 || t > now+60000 ||
        !v.id || !Number.isFinite(v.lat) || !Number.isFinite(v.lon) || !inBounds(v.lat,v.lon,0.02)) continue;
    // GO route IDs include a changing service prefix. Never infer a rail line from a bus number.
    const code = agency === 'UP' ? 'UP' : String(v.route || v.trip?.split('-')[1] || '').split('-').pop()?.toUpperCase();
    const route = agency + '-' + code, line = lines[route];
    if (!line) continue;
    const id = source + ':' + v.id;
    if ((found.get(id)?.t ?? 0) >= t) continue;
    found.set(id, {
      id, source, kind: 'commuter', basis: 'observed', lat:v.lat, lon:v.lon, t,
      expires: Math.min(t+180000,now+135000),
      heading: v.bearing != null && v.bearing>=0 && v.bearing<360 ? v.bearing : undefined,
      speed: v.speed != null && v.speed>=0 && v.speed<100 ? v.speed : undefined,
      label: (agency === 'GO' ? 'GO ' + line.name : 'UP Express') + ' · ' + (v.label || v.id),
      props: { agency, route, routeName:line.name, color:line.color, trip:v.trip, vehicle:v.id },
    });
  }
  return [...found.values()];
}

export default (['GO','UP'] as const).map(agency => defineAdapter({
  id: agency === 'GO' ? 'metrolinx-go' : 'metrolinx-up',
  requires: ['METROLINX_API_KEY'], intervalMs: 60000, staleAfterMs: 180000,
  async poll(ctx) {
    const url = base + (agency === 'UP' ? 'UP/' : '') + 'Gtfs/Feed/VehiclePosition';
    let feed;
    try {
      const body = await ctx.buffer(url + '?key=' + encodeURIComponent(ctx.secret('METROLINX_API_KEY')!), {
        headers: {accept:'application/json'}, maxBytes: 5*1024*1024,
      });
      feed = regionalFeed(body);
    } catch (error) {
      // Upstream errors can include the request URL or echo the query key.
      if (error instanceof HttpError) throw new HttpError(error.status,url,error.retryAfterMs);
      throw new Error('Metrolinx position feed unavailable or invalid');
    }
    updateRailImage(agency,trains(agency,feed,Date.now()));
  },
}));
