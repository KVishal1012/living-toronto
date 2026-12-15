import { defineAdapter, distM, FT, HttpError, MPS_PER_KNOT, ts, type AdapterContext } from '../../core/adapter.ts';
import { inBounds, type Entity } from '../../../../shared/model.ts';
import { AIRLINE, CARRIERS, isHeli, privateId, withhold, type Ac } from './_privacy.ts';
import { airlineName, route, warm } from './_routes.ts';
import { AIRPORT, classify, RunwayLog } from './_runways.ts';
import { CITY } from '../../../../shared/city.ts';

/** Where to ask around: the city's own choice, or 40 nautical miles about its centre. */
const AT = CITY.air ?? { lat: +CITY.center.lat.toFixed(2), lon: +CITY.center.lon.toFixed(2), nm: 40 }, HUB = AIRPORT ?? CITY.center;
const FI = `https://opendata.adsb.fi/api/v3/lat/${AT.lat}/lon/${AT.lon}/dist/${AT.nm}`, LOL = `https://api.adsb.lol/v2/point/${AT.lat}/${AT.lon}/${AT.nm}`;
// Anonymous keys and unauthenticated IPs both allow 500 requests per UTC day.
export function aircraftInterval(key: string | undefined, tier: string | undefined) {
  return key && tier === 'adhoc' ? 90000 : 180000;
}
/** GPS height minus sea-level height here (geoid undulation, metres). Left out of city.json, heights can be a few tens of metres off. */
const GEOID = AIRPORT?.geoidM ?? 0;

const st = { fiAfter: 0, fiFails: 0, lolAfter: 0, lolAt: 0, lolError: undefined as unknown, fiError: undefined as unknown };
const log = new RunwayLog();
/** hex → last time adsb.fi (which carries owners and privacy flags) showed it may be published */
const cleared = new Map<string, number>();
const typeTitle = (s: string) => s.replace(/(?<![\w-])([A-Z])([A-Z]{2,})(?![\w-])/g, (_, a, b) => a + b.toLowerCase()).replace(/\b(Airbus A)-(\d)/, '$1$2');

async function snapshot(ctx: AdapterContext): Promise<{ list: Ac[]; now: number; via: 'adsb.fi' | 'adsb.lol' } | undefined> {
  const prefer = ctx.secret('AIRCRAFT_PROVIDER'), t = Date.now();
  if (prefer !== 'adsb.lol' && t >= st.fiAfter) {
    try {
      const d = await ctx.json<any>(FI, { timeoutMs: 8000 });
      st.fiFails = 0; st.fiError = undefined;
      return { list: d.aircraft ?? d.ac ?? [], now: ts(d.now) ?? t, via: 'adsb.fi' };
    } catch (e) {
      // errors count toward adsb.fi's limit, so step back well below one request a second
      st.fiError = e; st.fiFails++;
      st.fiAfter = t + Math.max(e instanceof HttpError ? e.retryAfterMs ?? 0 : 0, Math.min(20e3 * 2 ** st.fiFails, 600e3));
    }
  }
  if (t >= st.lolAfter) {
    const key = ctx.secret('ADSB_LOL_API_KEY');
    st.lolAfter = t + aircraftInterval(key, ctx.secret('ADSB_LOL_TIER'));
    try {
      const d = await ctx.json<any>(LOL, { timeoutMs: 25e3, headers: key ? { 'x-api-key': key } : {} });
      const now = ts(d.now), list = d.ac ?? d.aircraft;
      if (!Array.isArray(list) || !now || Math.abs(Date.now() - now) > 60000) throw new Error('Invalid or stale adsb.lol snapshot');
      st.lolAt = Date.now();
      st.lolError = undefined;
      return { list, now, via: 'adsb.lol' };
    } catch (error) {
      st.lolError = error;
      if (error instanceof HttpError) {
        st.lolAfter = Math.max(st.lolAfter, Date.now() + (error.retryAfterMs ?? 0));
        // Schedule one actual retry. Never repeat a full Retry-After window on each idle tick.
        if (prefer === 'adsb.lol') throw new HttpError(error.status, LOL, st.lolAfter - Date.now());
      }
      throw error;
    }
  }
  // Between budgeted fallback polls there is nothing new to say; past that, admit the outage.
  if (prefer === 'adsb.lol' && st.lolError instanceof HttpError)
    throw new HttpError(st.lolError.status, LOL, st.lolAfter - t);
  if (t - st.lolAt < 200e3) return undefined;
  throw st.lolError ?? st.fiError ?? new Error('no aircraft provider available');
}

/** Aircraft around the city from community ADS-B receivers: adsb.fi, falling back to adsb.lol. */
export default defineAdapter({
  id: 'aircraft',
  intervalMs: 5000,
  minPollMs: ctx => ctx.secret('AIRCRAFT_PROVIDER') === 'adsb.lol'
    ? aircraftInterval(ctx.secret('ADSB_LOL_API_KEY'),ctx.secret('ADSB_LOL_TIER')) : 0,
  staleAfterMs: 60e3,
  optional: ['AIRCRAFT_PROVIDER', 'ADSB_LOL_API_KEY', 'ADSB_LOL_TIER'],
  async poll(ctx) {
    const snap = await snapshot(ctx); if (!snap) return;
    const { list, now, via } = snap, t0 = Date.now();
    for (const [h, t] of cleared) if (t0 - t > 24 * 3600e3) cleared.delete(h);
    // regional pressure setting, from what crews have dialled in, turns pressure altitude into height near the ground
    const qnhs = list.map((a) => a.nav_qnh).filter((q): q is number => !!q && q > 940 && q < 1060 && Math.abs(q - 1013.25) > 0.3).sort((a, b) => a - b);
    const qnh = qnhs.length >= 5 ? qnhs[qnhs.length >> 1] : 1013.25;
    const out: Entity[] = [], calls: string[] = []; let withheld = 0;
    for (const a of list) {
      if (a.lat == null || a.lon == null) continue;
      const ground = a.alt_baro === 'ground', age = a.seen_pos ?? 0;
      if (age > (ground ? 120 : 60)) continue;
      if (via === 'adsb.lol' ? withhold(a) || !(cleared.has(a.hex) || CARRIERS.has(a.flight?.slice(0, 3) ?? '') && AIRLINE.test(a.flight?.trim() ?? '')) : withhold(a)) { withheld++; cleared.delete(a.hex); continue; }
      if (via === 'adsb.fi') cleared.set(a.hex, t0);
      const t = now - age * 1000, call = a.flight?.trim() || undefined, airline = call && AIRLINE.test(call) ? call : undefined;
      const alt = ground ? (AIRPORT && distM(a.lat, a.lon, AIRPORT.lat, AIRPORT.lon) < 4000 ? AIRPORT.groundM ?? 0 : undefined)
        : a.alt_geom != null ? Math.max(0, a.alt_geom * FT - GEOID)
        : typeof a.alt_baro === 'number' ? Math.max(0, a.alt_baro * FT + (qnh - 1013.25) * 8.23) : undefined;
      const vr = (a.geom_rate ?? a.baro_rate) != null ? (a.geom_rate ?? a.baro_rate)! * FT / 60 : undefined;
      const gs = a.gs != null ? a.gs * MPS_PER_KNOT : undefined, heading = a.track ?? a.true_heading;
      let rw: { op: 'arr' | 'dep'; rwy: string } | undefined;
      const heli = isHeli(a);
      if (AIRPORT && !ground && !heli && alt != null && gs != null && a.track != null && vr != null && distM(a.lat, a.lon, AIRPORT.lat, AIRPORT.lon) < 20e3) {
        rw = classify({ lat: a.lat, lon: a.lon, alt, track: a.track, gs, vr });
        if (rw && airline) log.add(a.hex, rw.op, rw.rwy, t);
      }
      if (airline) calls.push(airline);
      const leg = airline ? route(airline, a.lat, a.lon, rw?.op) : undefined, name = airline && airlineName(airline);
      const typeName = a.desc ? typeTitle(a.desc) : undefined;
      out.push({
        id: 'aircraft:' + (airline ? a.hex : privateId(a.hex)), kind: heli ? 'helicopter' : 'aircraft', source: 'aircraft', basis: 'observed',
        // a registration used as a callsign identifies its owner, so private aircraft are described by type only
        label: airline ? (name ? `${name} ${AIRLINE.exec(airline)![2]}` : airline) : typeName ?? a.t ?? (heli ? 'Helicopter' : 'Private aircraft'),
        lat: a.lat, lon: a.lon, alt: alt == null ? undefined : Math.round(alt), heading: heading ?? undefined, speed: gs == null ? undefined : +gs.toFixed(1), t,
        expires: via === 'adsb.fi' ? t0 + 60e3 : Math.min(t + 240e3, st.lolAfter + 20e3),
        props: {
          callsign: airline, type: a.t, typeName, category: a.category, onGround: ground || undefined, vr: vr == null ? undefined : +vr.toFixed(1),
          squawk: a.squawk, airline: name, from: leg?.from, to: leg?.to, routeBasis: leg ? 'scheduled' : undefined,
          runway: rw?.rwy, phase: rw ? (rw.op === 'arr' ? `Landing runway ${rw.rwy}` : `Departing runway ${rw.rwy}`) : undefined, via,
        },
      });
    }
    ctx.setEntities(out);
    const low = out.filter((e) => inBounds(e.lat, e.lon, 0.2) && (e.alt ?? 0) < 3000).sort((x, y) => distM(x.lat, x.lon, HUB.lat, HUB.lon) - distM(y.lat, y.lon, HUB.lat, HUB.lon));
    warm(ctx, [...low.map((e) => e.props.callsign as string | undefined).filter((c): c is string => !!c), ...calls]);
    const s = log.summary();
    if (s.last) ctx.env('runways', { airport: AIRPORT?.iata, ...s, last: undefined }, s.last, 'estimated');
  },
});
