import { defineAdapter } from '../../../../server/src/core/adapter.ts';
import { userAgent } from '../../../../server/src/core/http.ts';
import { inBounds, type Entity } from '../../../../shared/model.ts';

const GEOJSON_URL =
  'https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset/a3309088-5fd4-4d34-8297-77c8301840ac/resource/4a568300-c7f8-496d-b150-dff6f5dc6d4f/download/traffic-camera-list-4326.geojson';
const PAGE_URL =
  'https://www.toronto.ca/services-payments/streets-parking-transportation/traffic-management/traffic-cameras/';

interface CamRow {
  id: string;
  label: string;
  lat: number;
  lon: number;
  image: string;
}

/** City of Toronto RESCU traffic cameras (open data GeoJSON + live JPEG still URLs). */
export default defineAdapter({
  id: 'toronto-cameras',
  intervalMs: 10 * 60e3,
  async poll(ctx) {
    let cams = ctx.cacheGet<CamRow[]>('cams');
    if (!cams) {
      const fc = await ctx.json<any>(GEOJSON_URL, { timeoutMs: 30e3 });
      cams = [];
      for (const f of fc?.features ?? []) {
        const p = f?.properties;
        const g = f?.geometry;
        if (!p?.IMAGEURL || !g) continue;
        const pt = g.type === 'MultiPoint' ? g.coordinates?.[0] : g.type === 'Point' ? g.coordinates : undefined;
        if (!pt || pt.length < 2) continue;
        const [lon, lat] = pt;
        if (!inBounds(lat, lon)) continue;
        const main = String(p.MAINROAD ?? '').trim();
        const cross = String(p.CROSSROAD ?? '').trim();
        const label = [main, cross].filter(Boolean).join(' & ') || `Camera ${p.REC_ID ?? p._id}`;
        cams.push({
          id: String(p.REC_ID ?? p._id),
          label: toTitle(label),
          lat,
          lon,
          image: String(p.IMAGEURL),
        });
      }
      if (cams.length) ctx.cacheSet('cams', cams, 24 * 3600e3);
    }
    if (!cams.length) throw new Error('no Toronto traffic cameras in bounds');

    // Verify the live RESCU camera host is responding and inspect freshness from one sample frame.
    const probe = await fetch(cams[0].image, {
      method: 'HEAD',
      headers: { 'user-agent': userAgent() },
      signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(15e3)]),
    });
    if (!probe.ok) throw new Error(`camera host HTTP ${probe.status}`);
    const lm = Date.parse(probe.headers.get('last-modified') ?? '');
    const t = Number.isFinite(lm) ? lm : Date.now();
    const now = Date.now();

    const out: Entity[] = cams.map((c) => ({
      id: `toronto-cameras:${c.id}`,
      kind: 'camera',
      source: 'toronto-cameras',
      basis: 'observed',
      label: c.label,
      lat: c.lat,
      lon: c.lon,
      t,
      expires: now + 45 * 60e3,
      props: {
        image: c.image,
        attribution: 'City of Toronto Transportation Services',
        status: 'Live traffic camera still',
        url: PAGE_URL,
      },
    }));
    ctx.setEntities(out);
  },
});

const toTitle = (s: string) =>
  s
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\b(St|Rd|Ave|Blvd|Dr|Pkwy|Expy|Hwy)\b/g, (m) => m);
