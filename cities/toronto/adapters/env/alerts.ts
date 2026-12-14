import { defineAdapter, ts, plain } from '../../../../server/src/core/adapter.ts';
import { inBounds, type CityEvent } from '../../../../shared/model.ts';
import { BOUNDS } from '../../../../shared/model.ts';

const URL = `https://api.weather.gc.ca/collections/weather-alerts/items?f=json&limit=50&bbox=${BOUNDS.west},${BOUNDS.south},${BOUNDS.east},${BOUNDS.north}`;
const CIVIL = /amber|civil|evacuation|test|administrative/i;

const sentence = (s: string) => (s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s);
const clock = (t: number) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto',
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: false,
  }).format(t);

export function parseEcccAlerts(fc: any, now = Date.now()): CityEvent[] {
  const ev: CityEvent[] = [];
  const seen = new Set<string>();
  for (const f of fc?.features ?? []) {
    const p = f?.properties;
    if (!p) continue;
    const status = String(p.status_en ?? '').toLowerCase();
    const name = String(p.alert_name_en ?? p.alert_short_name_en ?? '').trim();
    if (!name || status === 'ended' || status === 'cancelled' || CIVIL.test(name)) continue;

    const end = ts(p.event_end_datetime) ?? ts(p.expiration_datetime);
    if (end && end < now) continue;
    const start = ts(p.validity_datetime) ?? ts(p.publication_datetime);
    const where = plain(p.feature_name_en ?? 'Toronto', 120);
    const key = `${name}|${where}|${start ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const risk = String(p.risk_colour_en ?? '').toLowerCase();
    const kindType = String(p.alert_type ?? '').toLowerCase();
    let sev: 0 | 1 | 2 | 3 = 1;
    if (risk === 'red' || /tornado|blizzard|ice storm|hurricane|extreme/i.test(name)) sev = 3;
    else if (kindType === 'warning' || risk === 'orange') sev = 2;
    else if (kindType === 'advisory' || kindType === 'statement') sev = 1;

    const ring: [number, number][] | undefined =
      f.geometry?.type === 'Polygon'
        ? f.geometry.coordinates[0]?.map(([x, y]: number[]) => [y, x])
        : f.geometry?.type === 'MultiPolygon'
          ? f.geometry.coordinates[0]?.[0]?.map(([x, y]: number[]) => [y, x])
          : undefined;
    const c =
      ring && ring.length
        ? ring.reduce((s, q) => [s[0] + q[0] / ring.length, s[1] + q[1] / ring.length], [0, 0])
        : undefined;

    const id = `eccc-alerts:${p.feature_id ?? 'area'}-${p.alert_code ?? 'wx'}-${start ?? now}`;
    ev.push({
      id,
      kind: /air quality/i.test(name) ? 'air-quality' : 'weather-alert',
      source: 'eccc-alerts',
      title:
        sentence(name) +
        (start && start > now + 3600e3 ? ` from ${clock(start)}` : '') +
        (end ? ` until ${clock(end)}` : ''),
      detail: plain(String(p.alert_text_en ?? '').replace(/\n+/g, ' '), 700) || undefined,
      ...(c && inBounds(c[0], c[1], 0.35) ? { lat: c[0], lon: c[1] } : {}),
      place: where || undefined,
      t: ts(p.publication_datetime) ?? now,
      start,
      end,
      severity: sev,
      basis: 'observed',
      url: 'https://weather.gc.ca/warnings/index_e.html',
      expires: end ?? ts(p.expiration_datetime) ?? now + 6 * 3600e3,
      props: {
        event: name,
        type: p.alert_type,
        risk: p.risk_colour_en ?? undefined,
        code: p.alert_code,
        ...(ring ? { polygon: ring } : {}),
      },
    });
  }
  return ev;
}

/** Active weather alerts from Environment and Climate Change Canada (MSC GeoMet OGC API). */
export default defineAdapter({
  id: 'eccc-alerts',
  intervalMs: 2 * 60e3,
  staleAfterMs: 12 * 60e3,
  async poll(ctx) {
    const fc = await ctx.json(URL, { headers: { accept: 'application/geo+json, application/json' } });
    ctx.setEvents(parseEcccAlerts(fc));
  },
});
