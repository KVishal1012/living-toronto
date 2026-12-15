import { defineAdapter } from '../../../../server/src/core/adapter.ts';
import type { Entity } from '../../../../shared/model.ts';

interface VenueDef {
  key: string;
  name: string;
  lat: number;
  lon: number;
  capacity?: number;
  kind: string;
  url: string;
}

const VENUES: VenueDef[] = [
  { key: 'rogers-centre', name: 'Rogers Centre', lat: 43.6414, lon: -79.3894, capacity: 41500, kind: 'stadium', url: 'https://www.mlb.com/bluejays/ballpark' },
  { key: 'scotiabank-arena', name: 'Scotiabank Arena', lat: 43.6435, lon: -79.3791, capacity: 19800, kind: 'arena', url: 'https://www.scotiabankarena.com/' },
  { key: 'bmo-field', name: 'BMO Field', lat: 43.6332, lon: -79.4186, capacity: 30000, kind: 'stadium', url: 'https://www.bmofield.com/' },
  { key: 'cn-tower', name: 'CN Tower', lat: 43.6426, lon: -79.3871, kind: 'landmark', url: 'https://www.cntower.ca/' },
  { key: 'budweiser-stage', name: 'Budweiser Stage', lat: 43.6291, lon: -79.415, capacity: 16000, kind: 'amphitheatre', url: 'https://www.livenation.com/' },
  { key: 'coca-cola-coliseum', name: 'Coca-Cola Coliseum', lat: 43.6361, lon: -79.4146, capacity: 7779, kind: 'arena', url: 'https://www.coca-colacoliseum.com/' },
  { key: 'roy-thomson-hall', name: 'Roy Thomson Hall', lat: 43.6466, lon: -79.3864, capacity: 2630, kind: 'concert hall', url: 'https://roythomsonhall.mhrth.com/' },
  { key: 'massey-hall', name: 'Massey Hall', lat: 43.6541, lon: -79.3791, capacity: 2752, kind: 'concert hall', url: 'https://masseyhall.mhrth.com/' },
  { key: 'four-seasons-centre', name: 'Four Seasons Centre', lat: 43.6507, lon: -79.3858, capacity: 2071, kind: 'opera house', url: 'https://www.coc.ca/' },
  { key: 'meridian-hall', name: 'Meridian Hall', lat: 43.6467, lon: -79.3758, capacity: 3191, kind: 'theatre', url: 'https://tolive.com/' },
  { key: 'royal-ontario-museum', name: 'Royal Ontario Museum', lat: 43.6677, lon: -79.3948, kind: 'museum', url: 'https://www.rom.on.ca/' },
  { key: 'art-gallery-of-ontario', name: 'Art Gallery of Ontario', lat: 43.6536, lon: -79.3925, kind: 'museum', url: 'https://ago.ca/' },
];

/** Major Toronto stadiums, concert halls, museums and landmarks. */
export default defineAdapter({
  id: 'toronto-venues',
  intervalMs: 24 * 3600e3,
  async poll(ctx) {
    const t = Date.now();
    const out: Entity[] = VENUES.map((v) => ({
      id: `venues:${v.key}`,
      kind: 'venue',
      source: 'toronto-venues',
      basis: 'observed',
      label: v.name,
      lat: v.lat,
      lon: v.lon,
      t,
      props: {
        venue: v.key,
        type: v.kind,
        ...(v.capacity ? { capacity: v.capacity } : {}),
        url: v.url,
      },
    }));
    ctx.setEntities(out);
  },
});
