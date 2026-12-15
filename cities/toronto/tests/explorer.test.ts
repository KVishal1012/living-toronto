import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tilesCity, tilesDir } from '../../../server/src/core/load.ts';
import { decodeTile } from '../../../web/src/engine/codec.ts';
import { heightNote, routeAlerts, routeView, stadiumRoof } from '../../../web/src/live/toronto.ts';
import { ttcExpiry } from '../adapters/transit/ttc.ts';
import { parseTtcAlerts } from '../adapters/transit/ttc-alerts.ts';

it('caps position age even on repeated successful TTC polls', () => {
  const now = 200000;
  expect(ttcExpiry(now, now)).toBe(now + 90000);
  expect(ttcExpiry(now - 119000, now)).toBe(now + 1000);
  expect(ttcExpiry(now - 120000, now)).toBeNull();
  expect(ttcExpiry(now + 61000, now)).toBeNull();
  expect(ttcExpiry(NaN, now)).toBeNull();
});

it('matches current TTC alerts to one route without prefix collisions', () => {
  const now = Date.now();
  const routes = [1, 11, 2].map(route => ({ id: route, route, headerText: 'Delay' }));
  const events = parseTtcAlerts({ routes }, now);
  expect(routeAlerts(events, '1', now)).toHaveLength(1);
  expect(routeAlerts(events, '1', now + 7200001)).toHaveLength(0);
  expect(routeAlerts([{ ...events[0], start: now + 1 }], '1', now)).toHaveLength(0);
});

it('frames east-west lines farther out on phones', () => {
  const lines = [{ p: new Float32Array([-6000, 40, 80, 0, 8000, 140, 90, 0]) }];
  const mobile = routeView(lines, .5)!;
  expect(mobile.x).toBe(1000);
  expect(mobile.z).toBe(90);
  expect(mobile.dist).toBeGreaterThan(routeView(lines, 1.5)!.dist);
  expect(routeView([], 1)).toBeUndefined();
});

it('does not associate stale or unrelated building checks with a pick', () => {
  expect(heightNote('bbfa9d42e2', 'b0_0:172', '', 180)).toContain('Height conflict');
  expect(heightNote('bbfa9d42e2', 'b-1_0:14', 'Toronto City Hall', 100.5)).toContain('3786');
  expect(heightNote('newer', 'b0_0:172', '', 180)).toContain('No feature-level');
  expect(heightNote('bbfa9d42e2', 'b0_0:172', 'Another', 180)).toContain('No feature-level');
});

const pinned = tilesCity() === 'toronto' && JSON.parse(readFileSync(tilesDir() + '/meta.json', 'utf8')).v === 'bbfa9d42e2';
describe.skipIf(!pinned)('Rogers Centre', () => {
  it.each(['b/-1_-2', 'm/-1_-2', 'l/-1_-1'])('removes only the overlapping glass extrusion in %s', file => {
    const data = gunzipSync(readFileSync(tilesDir() + '/' + file + '.bin.gz'));
    const { s } = decodeTile(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
    const key = file.replace('/', '');
    const indices = s.i.slice();
    stadiumRoof('other', key, s as any);
    expect(s.i.length).toBe(indices.length);
    const retained = indices.filter((i: number) => s.a[4*i] !== 5 || s.a[4*i+1] !== 28 || s.a[4*i+2] !== 94);
    stadiumRoof('bbfa9d42e2', key, s as any);
    expect(s.i.length).toBeLessThan(indices.length);
    expect(Buffer.from(s.i.buffer, s.i.byteOffset, s.i.byteLength).equals(Buffer.from(retained.buffer))).toBe(true);
    if (s.info) expect(s.info[118*7+5]).toBe(0);
  });
});

import { historicalRoute, islandFerry } from '../../../web/src/live/toronto.ts';
import { landmarkTrim } from '../../../web/src/engine/toronto-detail.ts';
import network from '../static/transport.json';

it('recognizes named ferries and keeps TTC routes from old and new frames', () => {
  expect(islandFerry('Mv Ongiara')).toBe(true);
  expect(islandFerry('M.V. River Gambler')).toBe(false);
  expect(historicalRoute('transit-ttc:22', '501 Queen')).toBe('501');
  expect(historicalRoute('transit-ttc:22', '501 Queen', '504')).toBe('504');
  expect(historicalRoute('other:22', '501')).toBeUndefined();
});
it('links subway entrances and regional alignments to local station positions', () => {
  const stations = Object.values(network.stations);
  expect(stations.some(s=>s.name==='Union' && s.entrances.length>0)).toBe(true);
  for (const [id,r] of Object.entries(network.regional)) {
    expect(stations.some(s=>(s.lines as string[]).includes(id))).toBe(true);
    for (const p of r.paths) {
      expect(p.length % 2).toBe(0);
      expect(p.length).toBeGreaterThanOrEqual(4);
      expect(p.every(n=>Number.isFinite(n) && Math.abs(n)<24000)).toBe(true);
    }
  }
});
it('adds indexed landmark trim only for the matching tile revision', () => {
  for (const [key,z] of [['b-1_-2',1500],['b-1_0',-500]] as const) {
    expect(landmarkTrim('other',key,-500,z)).toBeUndefined();
    const mesh = landmarkTrim('bbfa9d42e2',key,-500,z)!;
    expect(mesh.p.length).toBe(mesh.a.length);
    expect(Math.max(...mesh.i)).toBeLessThan(mesh.p.length/4);
    expect(mesh.i.length%3).toBe(0);
  }
});
