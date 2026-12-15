import { defineAdapter, ts } from '../../../../server/src/core/adapter.ts';
import { readings } from '../../../../server/src/adapters/env/_readings.ts';
import { BOUNDS, inBounds, type Entity } from '../../../../shared/model.ts';

const URL = `https://api.weather.gc.ca/collections/swob-realtime/items?f=json&limit=60&bbox=${BOUNDS.west},${BOUNDS.south},${BOUNDS.east},${BOUNDS.north}&sortby=-date_tm-value`;

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

function titleStation(raw: string): string {
  return raw
    .replace(/\bTORONTO CITY\b/i, 'Toronto City')
    .replace(/\bCR-23\b/i, 'Hwy 404/401')
    .trim()
    .replace(/\b([A-Z]{2,})\b/g, (w) => w[0] + w.slice(1).toLowerCase());
}

export function parseSwobStations(fc: any, now = Date.now()): Entity[] {
  const best = new Map<string, { t: number; f: any }>();
  for (const f of fc?.features ?? []) {
    const p = f?.properties;
    const g = f?.geometry?.coordinates;
    if (!p || !Array.isArray(g) || g.length < 2) continue;
    const [lon, lat] = g;
    if (!inBounds(lat, lon)) continue;
    const t = ts(p['date_tm-value'] ?? p.obs_date_tm);
    if (!t || now - t > 3 * 3600e3) continue;
    const name = String(p['stn_nam-value'] ?? p['icao_stn_id-value'] ?? '').trim();
    if (!name) continue;
    const prev = best.get(name);
    if (!prev || t > prev.t) best.set(name, { t, f });
  }

  const out: Entity[] = [];
  for (const [rawName, { t, f }] of best) {
    const p = f.properties;
    const [lon, lat] = f.geometry.coordinates;
    const icao = p['icao_stn_id-value'] ? String(p['icao_stn_id-value']) : undefined;
    const wndSpd = num(p.wnd_spd_10m_avg_10m) ?? num(p.avg_wnd_spd_pcpn_gag_pst10mts);
    const wndDir = num(p.wnd_dir_10m_avg_10m);
    const gust = num(p.max_wnd_spd_10m_pst10mts);
    const rd = readings([
      ['Air', num(p.air_temp), '°C'],
      ['Dew point', num(p.dwpt_temp), '°C'],
      ['Humidity', num(p.rel_hum), '%'],
      ['Wind', wndSpd, 'km/h'],
      ['Gust', gust, 'km/h'],
      ['Wind from', wndDir, '°'],
      ['Pressure', num(p.stn_pres), 'hPa'],
    ]);
    if (!rd.length) continue;

    out.push({
      id: `eccc-stations:${icao ?? rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      kind: 'sensor',
      source: 'eccc-stations',
      basis: 'observed',
      label: `${titleStation(rawName)} weather station`,
      lat,
      lon,
      t,
      expires: now + 45 * 60e3,
      props: {
        readings: rd,
        status: icao ? `ECCC / ${icao}` : 'ECCC SWOB',
        url: 'https://weather.gc.ca/city/pages/on-143_metric_e.html',
      },
    });
  }
  return out;
}

/** Real-time surface weather stations around Toronto from ECCC MSC GeoMet SWOB-realtime. */
export default defineAdapter({
  id: 'eccc-stations',
  intervalMs: 10 * 60e3,
  staleAfterMs: 45 * 60e3,
  async poll(ctx) {
    const fc = await ctx.json<any>(URL, { headers: { accept: 'application/geo+json, application/json' } });
    const out = parseSwobStations(fc);
    if (!out.length) throw new Error('no recent ECCC SWOB station observations');
    ctx.setEntities(out);
  },
});
