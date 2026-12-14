import { defineAdapter, ts } from '../../../../server/src/core/adapter.ts';
import { inBounds, type Entity } from '../../../../shared/model.ts';

const BASE = 'https://tor.publicbikesystem.net/ube/gbfs/v1/en';
type StationInfo = [id: string, name: string, lat: number, lon: number, capacity: number];
let info: StationInfo[] | undefined;
let infoAt = 0;

/** Bike Share Toronto docks (GBFS v1). Regenerates roughly once a minute. */
export default defineAdapter({
  id: 'bikeshare-toronto',
  intervalMs: 60e3,
  async poll(ctx) {
    if (!info || Date.now() - infoAt > 6 * 3600e3) {
      const d = await ctx.json<any>(`${BASE}/station_information.json`);
      info = (d.data?.stations ?? []).map((s: any): StationInfo => [s.station_id, s.name, s.lat, s.lon, s.capacity]);
      infoAt = Date.now();
    }
    const s = await ctx.json<any>(`${BASE}/station_status.json`);
    const by = new Map<string, any>((s.data?.stations ?? []).map((x: any) => [x.station_id, x]));
    const feed = ts(s.last_updated) ?? Date.now();
    const out: Entity[] = [];
    for (const [id, name, lat, lon, capacity] of info!) {
      const x = by.get(id);
      if (!x || !x.is_installed || !lat || !inBounds(lat, lon)) continue;
      const ebikes = x.num_bikes_available_types?.ebike ?? x.num_ebikes_available ?? 0;
      const t = x.last_reported > 1e9 ? ts(x.last_reported)! : feed;
      const out0 = !x.is_renting && !x.is_returning;
      out.push({
        id: 'bikeshare-toronto:' + id,
        kind: 'bikeshare',
        source: 'bikeshare-toronto',
        label: name,
        lat,
        lon,
        t,
        basis: 'observed',
        expires: Date.now() + 15 * 60e3,
        props: {
          bikes: x.num_bikes_available ?? 0,
          ebikes,
          docks: x.num_docks_available ?? 0,
          capacity,
          status: out0 ? 'Out of service' : !x.is_renting ? 'Returns only' : !x.is_returning ? 'Rentals only' : undefined,
          url: 'https://bikesharetoronto.com/',
        },
      });
    }
    if (!out.length) throw new Error('no Bike Share Toronto stations in feed');
    ctx.setEntities(out);
  },
});
