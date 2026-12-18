import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, tilesDir } from '../../../server/src/core/load.ts';
import type { AdapterContext } from '../../../server/src/core/adapter.ts';
import { Intelligence } from '../../../server/src/intel/engine.ts';
import { Store } from '../../../server/src/core/store.ts';
import type { Entity } from '../../../shared/model.ts';
import { RULES } from '../rules.ts';
import network from '../static/transport.json';
import { parseNtasResponse, stopPredictions } from '../adapters/transit/_predictions.ts';
import {
  buildLineGeometry,
  cleanDirectionText,
  clusterObservations,
  createTrackerState,
  orientLine,
  selectProbeStations,
  stepTracker,
  SUBWAY_LINES,
  type StaticStation,
} from '../adapters/transit/ttc-subway.ts';
import { activeCnTowerLighting, parseCnTowerSchedule } from '../adapters/culture/cn-tower-lights.ts';
import { cnTowerPalette } from '../../../web/src/live/toronto.ts';

describe('TTC rail stations and NTAS predictions', () => {
  it('includes non-empty platform codes for every TTC rail station in transport.json', () => {
    const ttc = Object.entries(network.stations).filter(([id]) => !id.startsWith('GO-') && !id.startsWith('UP-'));
    expect(ttc.length).toBeGreaterThanOrEqual(100);
    for (const [, st] of ttc) {
      expect((st as any).platforms?.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('parses NTAS payloads with arriving trains and line colors for Lines 1, 2, 4, 5 and 6', () => {
    const now = Date.UTC(2026, 11, 15, 23, 0, 0);
    const preds = parseNtasResponse(
      [
        { line: '1', direction: '1', nextTrains: '0, 3, 7', directionText: 'Northbound to Finch', stopCode: '13863' },
        { line: '2', direction: '0', nextTrains: '2, bad, 999', directionText: 'Eastbound to Kennedy', stopCode: '13756' },
        { line: '4', direction: '0', nextTrains: '4', directionText: 'Eastbound to Don Mills', stopCode: '13862' },
        { line: '5', direction: '0', nextTrains: '5', directionText: 'Eastbound to Kennedy', stopCode: '16067' },
        { line: '6', direction: '0', nextTrains: '6', directionText: 'Eastbound to Finch West', stopCode: '16289' },
      ],
      now,
    );
    expect(preds.map((p) => [p.route, p.minutes, p.status, p.color])).toEqual([
      ['Line 1', 0, 'Arriving', '#F8C300'],
      ['Line 1', 3, '', '#F8C300'],
      ['Line 1', 7, '', '#F8C300'],
      ['Line 2', 2, '', '#00923F'],
      ['Line 4', 4, '', '#A21A68'],
      ['Line 5', 5, '', '#FF8200'],
      ['Line 6', 6, '', '#808285'],
    ]);
    expect(parseNtasResponse(null, now)).toEqual([]);
  });

  it('merges interchange platforms with line prefixes and survives partial fetch failures', async () => {
    const now = Date.UTC(2026, 11, 15, 23, 0, 0);
    const json = vi.fn(async (url: string) => {
      if (url.endsWith('/13863')) {
        return [{ line: '1', direction: '1', nextTrains: '1, 4', directionText: 'Northbound to Finch', stopCode: '13863' }];
      }
      if (url.endsWith('/13755')) {
        return [{ line: '2', direction: '1', nextTrains: '0, 4', directionText: 'Westbound to Kipling', stopCode: '13755' }];
      }
      if (url.endsWith('/13756')) {
        throw new Error('timeout');
      }
      return [];
    });

    const ctx = { json } as unknown as Pick<AdapterContext, 'json'>;
    const bloorYonge = await stopPredictions(ctx, '14572', 12, now);
    expect(json).toHaveBeenCalledTimes(4);
    expect(bloorYonge.map((p) => [p.headsign, p.minutes])).toEqual([
      ['Line 2 · Westbound to Kipling', 0],
      ['Line 1 · Northbound to Finch', 1],
      ['Line 1 · Northbound to Finch', 4],
      ['Line 2 · Westbound to Kipling', 4],
    ]);

    await expect(stopPredictions(ctx, '../bad', 12, now)).rejects.toThrow('bad stop id');
  });
});

describe('CN Tower lighting schedule and shader palette', () => {
  const sampleHtml = `
    <article class="node--type-lighting-event">
      <div class="date"><span class="month">Dec</span><span class="day">15</span></div>
      <span class="field--name-title">Winter &amp; Charity Night</span>
      <div class="field--name-field-colors">Blue and White</div>
      <div class="colour-bar"><svg><rect fill="#0000ff"/><rect fill="#ffffff"/><rect id="grey-border" fill="#D0D2D9"/></svg></div>
    </article>
    <article class="node--type-lighting-event">
      <div class="date"><span class="month">Dec</span><span class="day">15</span></div>
      <span class="field--name-title">Special Dim Tribute</span>
      <div class="field--name-field-colors">Dim</div>
      <div class="colour-bar"><svg><rect fill="#9B9B9B"/></svg></div>
    </article>
    <article class="node--type-lighting-event">
      <div class="date"><span class="month">Dec</span><span class="day">31</span></div>
      <span class="field--name-title">New Year&#039;s Eve</span>
      <div class="field--name-field-colors">Rainbow</div>
      <div class="colour-bar"><svg><rect fill=#e40303/><rect fill=#ff8c00/><rect fill=#ffed00/></svg></div>
    </article>
    <article class="node--type-lighting-event">
      <div class="date"><span class="month">Jan</span><span class="day">02</span></div>
      <span class="field--name-title">New Year&#039;s Gold</span>
      <div class="field--name-field-colors">Gold</div>
      <div class="colour-bar"><svg></svg></div>
    </article>
  `;

  it('parses colours while ignoring grey-border and resolving year rollover cleanly', () => {
    const nowDec = Date.parse('2026-12-15T20:00:00-05:00');
    const entries = parseCnTowerSchedule(sampleHtml, nowDec);
    expect(entries).toHaveLength(4);
    expect(entries[0]).toMatchObject({
      date: '2026-12-15',
      title: 'Winter & Charity Night',
      colors: ['#0000ff', '#ffffff'],
      dim: false,
      rainbow: false,
    });
    expect(entries[0].colors).not.toContain('#d0d2d9');
    expect(entries[1]).toMatchObject({ dim: true, colors: ['#9b9b9b'] });
    expect(entries[2]).toMatchObject({
      date: '2026-12-31',
      title: 'New Year’s Eve',
      rainbow: true,
      colors: ['#e40303', '#ff8c00', '#ffed00'],
    });
    expect(entries[3]).toMatchObject({ date: '2027-01-02', colors: ['#d4af37'] });

    const activeDec15 = activeCnTowerLighting(entries, nowDec);
    expect(activeDec15.standard).toBe(false);
    expect(activeDec15.title).toBe('Winter & Charity Night · Special Dim Tribute');
    expect(activeDec15.colorText).toBe('Blue and White / Dim');
    expect(activeDec15.dim).toBe(false);
    expect(activeDec15.next?.date).toBe('2026-12-31');

    const nowDec16 = Date.parse('2026-12-16T20:00:00-05:00');
    const standard = activeCnTowerLighting(entries, nowDec16);
    expect(standard.standard).toBe(true);
    expect(standard.colors).toEqual(['#d7172f', '#ffffff', '#d7172f']);
    expect(standard.next?.date).toBe('2026-12-31');
  });

  it('maps lighting themes into WebGL palette uniforms', () => {
    expect(cnTowerPalette(undefined).mode).toBe(0);
    expect(cnTowerPalette({ date: '2026-12-31', title: 'NYE', colorText: 'Rainbow', colors: [], standard: false, rainbow: true }).mode).toBe(2);
    expect(cnTowerPalette({ date: '2026-12-08', title: 'Memorial', colorText: 'Dim', colors: ['#9b9b9b'], standard: false, dim: true }).mode).toBe(3);

    const one = cnTowerPalette({ date: '2026-12-15', title: 'Purple', colorText: 'Purple', colors: ['#8c35de'], standard: false });
    expect(one.mode).toBe(1);
    expect(one.c0).toEqual(one.c1);
    expect(one.c2[0]).toBeGreaterThan(one.c0[0]);

    const two = cnTowerPalette({ date: '2026-12-15', title: 'Blue & White', colorText: 'Blue and White', colors: ['#0000ff', '#ffffff'], standard: false });
    expect(two.mode).toBe(1);
    expect(two.c0).toEqual([0, 0, 1]);
    expect(two.c1).toEqual([1, 1, 1]);
    expect(two.c2).toEqual([0, 0, 1]);

    const three = cnTowerPalette({ date: '2026-12-26', title: 'Kwanzaa', colorText: 'Red, Black and Green', colors: ['#cc0000', '#000000', '#70ad47'], standard: false });
    expect(three.mode).toBe(1);
    expect(three.c1).toEqual([0.06, 0.06, 0.08]);
  });
});

describe('enriched Toronto City Activity rules', () => {
  const now = Date.parse('2026-12-15T20:00:00-05:00');
  const run = (f: (s: Store) => void) => {
    const s = new Store();
    f(s);
    new Intelligence(s, null, RULES).tick(now);
    return [...s.observations.values()];
  };

  it('emits special and standard CN Tower lighting observations', () => {
    const special = run((s) => {
      s.setEnv({
        key: 'cnTowerLights',
        value: { date: '2026-12-25', title: 'Christmas Day', colorText: 'Red, White and Green', colors: ['#cc0000', '#ffffff', '#70ad47'], standard: false },
        t: now,
        source: 'cn-tower-lights',
        basis: 'scheduled',
      });
    });
    expect(special.find((o) => o.id === 'cn-tower:2026-12-25')?.text).toBe(
      'CN Tower is scheduled in Red, White and Green tonight for Christmas Day.',
    );

    const standard = run((s) => {
      s.setEnv({
        key: 'cnTowerLights',
        value: {
          date: '2026-12-15',
          title: 'Standard nightly lighting',
          colorText: 'Red and White (standard)',
          colors: ['#d7172f', '#ffffff'],
          standard: true,
          next: { date: '2026-12-21', title: 'First Day of Winter', colorText: 'Blue and White', colors: ['#0000ff', '#ffffff'] },
        },
        t: now,
        source: 'cn-tower-lights',
        basis: 'scheduled',
      });
    });
    expect(standard.find((o) => o.id === 'cn-tower:2026-12-15')?.text).toBe(
      'CN Tower is in standard Red and White lighting tonight; next special lighting: First Day of Winter (2026-12-21).',
    );
  });

  it('surfaces TTC fleet pulse, harbour vessels, dry road closures, bikeshare pulse, air summary, and calm lake reading', () => {
    const obs = run((s) => {
      for (let i = 0; i < 60; i++) {
        const e: Entity = {
          id: `transit-ttc:${i}`,
          kind: i < 10 ? 'lightrail' : 'bus',
          source: 'transit-ttc',
          label: `${i}`,
          lat: 43.65,
          lon: -79.38,
          t: now - 30e3,
          basis: 'observed',
          props: { occupancy: i < 2 ? 'standing room only' : 'many seats available' },
        };
        s.putEntity(e);
      }

      for (let i = 0; i < 3; i++) {
        s.putEntity({
          id: `openwaters:v${i}`,
          kind: 'vessel',
          source: 'openwaters',
          label: i === 0 ? 'Sam McBride' : `Boat ${i}`,
          lat: 43.635,
          lon: -79.38,
          speed: i < 2 ? 4 : 0,
          t: now,
          basis: 'observed',
          props: {},
        });
      }

      for (let i = 0; i < 105; i++) {
        s.putEntity({
          id: `bikeshare-toronto:${i}`,
          kind: 'bikeshare',
          source: 'bikeshare-toronto',
          label: `Dock ${i}`,
          lat: 43.65,
          lon: -79.38,
          t: now,
          basis: 'observed',
          props: { bikes: 5, ebikes: 1, capacity: 15 },
        });
      }

      for (let i = 0; i < 6; i++) {
        s.putEntity({
          id: `aircraft:${i}`,
          kind: 'aircraft',
          source: 'aircraft',
          label: `ACA${i}`,
          lat: i < 2 ? 43.63 : 43.68,
          lon: i < 2 ? -79.4 : -79.63,
          alt: 500,
          t: now,
          basis: 'observed',
          props: { vr: i === 0 ? -3 : 0, type: 'A320' },
        });
      }

      s.setEnv({ key: 'tide', value: { levelM: 0.51, rateMPerH: 0.01, trend: 'steady' }, t: now, source: 'water-toronto', basis: 'observed' });
      s.putEvent({
        id: 'toronto-roads:1',
        kind: 'road-closure',
        source: 'toronto-roads',
        title: 'Queen St W construction closure',
        lat: 43.65,
        lon: -79.38,
        t: now,
        severity: 2,
        basis: 'observed',
        props: {},
      });
    });

    expect(obs.find((o) => o.id.startsWith('ttc-fleet:'))?.text).toContain('60 TTC vehicles live: 10 streetcars and 50 buses, 2 crowded.');
    expect(obs.find((o) => o.id === 'ferry:openwaters:v0')?.text).toBe('Toronto Island ferry Sam McBride is crossing Toronto Harbour.');
    expect(obs.find((o) => o.id === 'harbour-activity')?.text).toBe('3 vessels reporting on Toronto Harbour and Lake Ontario, 2 underway.');
    expect(obs.find((o) => o.id === 'major-closures')?.text).toBe('1 major road closure active, including Queen St W construction closure.');
    expect(obs.find((o) => o.id === 'bikeshare-pulse')?.text).toBe('Bike Share Toronto: 525 bikes available (105 e-bikes) across 105 stations.');
    expect(obs.find((o) => o.id === 'toronto-air')?.text).toBe('6 aircraft tracked around Toronto (2 near Billy Bishop), 1 descending.');
    expect(obs.find((o) => o.id === 'lake-now')?.text).toBe('Lake Ontario is 0.51 m above Chart Datum at Toronto Harbour (steady).');
  });
});

describe('Lake Ontario shore mask and social media assets', () => {
  it('ships non-empty lake-shore mask, social.jpg, and poster.jpg in static/', () => {
    const staticDir = join(ROOT, 'cities/toronto/static');
    for (const rel of ['lake-shore.png', 'lake-shore.json', 'media/social.jpg', 'media/poster.jpg']) {
      expect(statSync(join(staticDir, rel)).size).toBeGreaterThan(0);
    }
    const meta = JSON.parse(readFileSync(join(staticDir, 'lake-shore.json'), 'utf8'));
    expect(meta.x0).toBe(-24000);
    expect(meta.z0).toBe(-21000);
    expect(meta.w).toBe(46000);
    expect(meta.h).toBe(34000);
    expect(meta.nw).toBeGreaterThan(1000);
    expect(meta.nh).toBeGreaterThan(1000);
  });
});

describe('TTC subway and LRT estimation adapter', () => {
  it('picks the longest branch, orients origin->dest, and prefers non-interchange probes', () => {
    const shortTurn = [0, 0, -1, 0, 2000, 0, -1, 0];
    const reversedFull = [10000, 0, -1, 0, 5000, 0, -1, 0, 0, 0, -1, 0];
    const stations: Record<string, StaticStation> = {
      s0: { name: 'Humber College', at: [0, 0], lines: ['6'], platforms: ['1'] },
      s1: { name: 'Midtown Transfer', at: [2550, 0], lines: ['1', '6'], platforms: ['2', '3', '4', '5'] },
      s2: { name: 'Midtown Local', at: [2500, 0], lines: ['6'], platforms: ['6', '7'] },
      s3: { name: 'East Local', at: [7500, 0], lines: ['6'], platforms: ['8', '9'] },
      s4: { name: 'Finch West', at: [10000, 0], lines: ['1', '6'], platforms: ['10', '11'] },
    };

    const geom = orientLine([shortTurn, reversedFull], stations, SUBWAY_LINES['6'])!;
    expect(geom).not.toBeNull();
    expect(geom.len).toBeCloseTo(10000, 1);
    const hum = geom.stations.find((s) => s.name === 'Humber College')!;
    const fin = geom.stations.find((s) => s.name === 'Finch West')!;
    expect(hum.s).toBeLessThan(fin.s);

    const probes = selectProbeStations(geom.stations, 5000);
    expect(probes.some((s) => s.name === 'Midtown Local')).toBe(true);
    expect(probes.some((s) => s.name === 'Midtown Transfer')).toBe(false);

    if (existsSync(join(tilesDir(), 'shapes.json'))) {
      const real = buildLineGeometry()!;
      expect([...real.keys()].sort()).toEqual(['1', '2', '4', '5', '6']);
      expect(real.get('6')!.len).toBeGreaterThan(9000);
      let totalPlatforms = 0;
      for (const [line, g] of real) {
        const cfg = SUBWAY_LINES[line];
        const orig = g.stations.find((s) => s.name === cfg.originName)!;
        const dest = g.stations.find((s) => s.name === cfg.destName)!;
        expect(orig.s).toBeLessThan(dest.s);
        totalPlatforms += g.probes.reduce((s, p) => s + p.platforms.length, 0);
      }
      expect(totalPlatforms).toBeLessThanOrEqual(46);
    }
  });

  it('clusters multi-station NTAS arrival reports with higher weight on imminent arrivals', () => {
    const cfg = SUBWAY_LINES['2']; // 8.9 m/s, maxMinutes 12, mergeDistM 750
    // Suppose a dir=0 train is at s ~ 3940 m (s=4000-60 at A, 4 min from B@6076 -> 6076 - 2136 = 3940 m)
    const obs = [
      { stationS: 4000, stationName: 'Station A', dir: 0 as const, minutes: 0, to: cleanDirectionText('Eastbound to Kennedy', 'Line 2') },
      { stationS: 6076, stationName: 'Station B', dir: 0 as const, minutes: 4, to: cleanDirectionText('Eastbound to Kennedy', 'Line 2') },
      // Ignored: beyond maxMinutes and behind line origin
      { stationS: 4000, stationName: 'Station A', dir: 0 as const, minutes: 15, to: 'Kennedy' },
      { stationS: 200, stationName: 'Start', dir: 0 as const, minutes: 2, to: 'Kennedy' },
    ];
    const clustered = clusterObservations(obs, cfg, 26000);
    const dir0 = clustered.get(0)!;
    expect(dir0).toHaveLength(1);
    expect(dir0[0]).toMatchObject({ nextStop: 'Station A', nextMin: 0, to: 'Kennedy' });

    // Weight check: m=0 has weight 1.0, m=4 has weight 0.2. Place m=4 report +500m shifted -> weighted mean shifted ~83m, not 250m.
    const biased = clusterObservations(
      [
        { stationS: 4060, stationName: 'Station A', dir: 0 as const, minutes: 0, to: 'Kennedy' }, // sObs = 4000
        { stationS: 6636, stationName: 'Station B', dir: 0 as const, minutes: 4, to: 'Kennedy' }, // sObs = 4500
      ],
      cfg,
      26000,
    ).get(0)!;
    expect(biased).toHaveLength(1);
    expect(biased[0].s).toBeCloseTo((4000 * 1 + 4500 * 0.2) / 1.2, 1);
  });

  it('tracks trains monotonically without backward jitter and expires stale or past-terminus trains', () => {
    const geom = orientLine(
      [[0, 0, -1, 1, 10000, 0, -1, 1]],
      {
        a: { name: 'Finch', at: [0, 0], lines: ['1'], platforms: ['1', '2'] },
        b: { name: 'Vaughan Metropolitan Centre', at: [10000, 0], lines: ['1'], platforms: ['3', '4'] },
      },
      SUBWAY_LINES['1'],
    )!;
    const geoms = new Map([['1', geom]]);
    const state = createTrackerState();
    const t0 = 1_700_000_000_000;

    // Tick 1: spawn one dir=0 train at s=3000 and one dir=1 train at s=8000
    let active = stepTracker(
      state,
      new Map([
        ['1:0', [{ line: '1', dir: 0, s: 3000, nextStop: 'Mid', nextMin: 2, to: 'Vaughan' }]],
        ['1:1', [{ line: '1', dir: 1, s: 8000, nextStop: 'Mid', nextMin: 2, to: 'Finch' }]],
      ]),
      geoms,
      t0,
    );
    expect(active).toHaveLength(2);
    const id0 = active.find((t) => t.dir === 0)!.id;

    // Tick 2 (+10s): report quantizes behind sPred (3089m) at 3020m; must never move below prevS (3000m)
    active = stepTracker(
      state,
      new Map([['1:0', [{ line: '1', dir: 0, s: 2950, nextStop: 'Mid', nextMin: 2, to: 'Vaughan' }]]]),
      geoms,
      t0 + 10_000,
    );
    const train0 = active.find((t) => t.id === id0)!;
    expect(train0).toBeDefined();
    expect(train0.s).toBeGreaterThanOrEqual(3000);

    // Unmatched observation nearby within mergeDistM does not spawn a duplicate
    active = stepTracker(
      state,
      new Map([['1:0', [
        { line: '1', dir: 0, s: train0.s + 10, nextStop: 'Mid', nextMin: 1, to: 'Vaughan' },
        { line: '1', dir: 0, s: train0.s + 300, nextStop: 'Mid2', nextMin: 2, to: 'Vaughan' },
      ]]]),
      geoms,
      t0 + 20_000,
    );
    expect(active.filter((t) => t.dir === 0)).toHaveLength(1);

    // Expired dir=1 train (>135s without update) and past-terminus dir=0 train are dropped cleanly
    const sPast = stepTracker(
      state,
      new Map([['1:0', [{ line: '1', dir: 0, s: 9980, nextStop: 'End', nextMin: 0, to: 'Vaughan' }]]]),
      geoms,
      t0 + 150_000,
    );
    expect(sPast.find((t) => t.dir === 1)).toBeUndefined();
    train0.s = 9995;
    const afterEnd = stepTracker(state, new Map(), geoms, t0 + 160_000);
    expect(afterEnd.find((t) => t.id === id0)).toBeUndefined();
  });

  it('registers ttc-subway in cities/toronto/registry/sources.json', () => {
    const sources = JSON.parse(readFileSync(join(ROOT, 'cities/toronto/registry/sources.json'), 'utf8')) as Array<{ id: string; adapter: string }>;
    const rec = sources.find((s) => s.id === 'ttc-subway');
    expect(rec).toBeDefined();
    expect(rec!.adapter).toBe('cities/toronto/adapters/transit/ttc-subway.ts');
  });
});
