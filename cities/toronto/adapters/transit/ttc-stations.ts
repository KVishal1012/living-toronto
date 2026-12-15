import { defineAdapter } from '../../../../server/src/core/adapter.ts';
import { toLat, toLon } from '../../../../shared/geo.ts';
import { inBounds, type Entity } from '../../../../shared/model.ts';
import transport from '../../static/transport.json' with { type: 'json' };

export const TTC_RAIL_LINES: Record<string, { name: string; color: string }> = {
  '1': { name: 'Line 1 Yonge-University', color: '#F8C300' },
  '2': { name: 'Line 2 Bloor-Danforth', color: '#00923F' },
  '4': { name: 'Line 4 Sheppard', color: '#A21A68' },
  '5': { name: 'Line 5 Eglinton', color: '#FF8200' },
  '6': { name: 'Line 6 Finch West', color: '#808285' },
};

interface StaticStation {
  name: string;
  at: number[];
  lines: string[];
  platforms?: string[];
}

/** TTC subway and LRT stations from baked static GTFS data, backing live NTAS arrivals. */
export default defineAdapter({
  id: 'ttc-stations',
  intervalMs: 3 * 3600e3,
  async poll(ctx) {
    const t = Date.now();
    const out: Entity[] = [];
    for (const [id, s] of Object.entries(transport.stations as Record<string, StaticStation>)) {
      if (id.startsWith('GO-') || id.startsWith('UP-')) continue;
      const lat = toLat(s.at[1]);
      const lon = toLon(s.at[0]);
      if (!inBounds(lat, lon)) continue;
      const lines = s.lines ?? [];
      out.push({
        id: `ttc-stations:${id}`,
        kind: 'station',
        source: 'ttc-stations',
        basis: 'observed',
        label: s.name,
        lat,
        lon,
        t,
        props: {
          stopId: id,
          lines,
          names: lines.map((l) => TTC_RAIL_LINES[l]?.name ?? `Line ${l}`),
          colors: lines.map((l) => TTC_RAIL_LINES[l]?.color ?? '#3a3f45'),
          color: TTC_RAIL_LINES[lines[0]]?.color ?? '#3a3f45',
          platforms: s.platforms ?? [],
        },
      });
    }
    ctx.setEntities(out);
  },
});
