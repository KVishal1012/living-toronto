import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { localTime } from '../../../server/src/core/adapter.ts';
import { ROOT, tilesCity, tilesDir } from '../../../server/src/core/load.ts';
import { decodeTile } from '../../../web/src/engine/codec.ts';
import { check } from '../../../shared/city.ts';
import { Intelligence } from '../../../server/src/intel/engine.ts';
import { Store } from '../../../server/src/core/store.ts';
import type { CityEvent, Entity } from '../../../shared/model.ts';
import { summarizeWaterLevel } from '../adapters/water/lake-ontario.ts';
import { parseEcccAlerts } from '../adapters/env/alerts.ts';
import { parseSwobStations } from '../adapters/env/stations.ts';
import { parseTtcAlerts } from '../adapters/transit/ttc-alerts.ts';
import { parseRoadRestrictions } from '../adapters/roads/restrictions.ts';
import { RULES } from '../rules.ts';

describe('toronto config', () => {
  it('validates cities/toronto/city.json and uses metric units', () => {
    const raw = JSON.parse(readFileSync(join(ROOT, 'cities/toronto/city.json'), 'utf8'));
    const city = check(raw, 'toronto');
    expect(city.tz).toBe('America/Toronto');
    expect(city.units).toBe('metric');
    expect(city.airport?.icao).toBe('CYYZ');
  });

  it('parses local Toronto times across EST and EDT', () => {
    expect(localTime('2026-12-14 18:00')).toBe(Date.parse('2026-12-14T18:00:00-05:00'));
    expect(localTime('2026-07-01 12:30')).toBe(Date.parse('2026-07-01T12:30:00-04:00'));
  });
});

describe('toronto adapters', () => {
  it('summarizes CHS IWLS Toronto Harbour water levels relative to Chart Datum', () => {
    const t0 = Date.parse('2026-12-14T22:00:00Z');
    const s = summarizeWaterLevel([
      { eventDate: new Date(t0).toISOString(), value: 0.5 },
      { eventDate: new Date(t0 + 45 * 60e3).toISOString(), value: 0.505 },
    ]);
    expect(s).not.toBeNull();
    expect(s!.levelCdM).toBe(0.505);
    expect(s!.levelIgld85M).toBe(74.705);
    expect(s!.levelMsl).toBeCloseTo(-0.095, 3);
    expect(s!.trend).toBe('steady');
    const rising = summarizeWaterLevel([
      { eventDate: new Date(t0).toISOString(), value: 0.5 },
      { eventDate: new Date(t0 + 45 * 60e3).toISOString(), value: 0.55 },
    ]);
    expect(rising!.trend).toBe('rising');
  });

  it('parses active ECCC alerts and ignores ended alerts', () => {
    const now = Date.parse('2026-12-14T23:00:00Z');
    const ev = parseEcccAlerts(
      {
        features: [
          {
            properties: {
              feature_id: 'on-1',
              alert_code: 'SWS',
              alert_type: 'statement',
              alert_name_en: 'special weather statement',
              status_en: 'active',
              feature_name_en: 'City of Toronto',
              publication_datetime: '2026-12-14T21:00:00Z',
              validity_datetime: '2026-12-14T21:00:00Z',
              expiration_datetime: '2026-12-15T04:00:00Z',
              alert_text_en: 'Snowfall expected overnight.',
              risk_colour_en: 'yellow',
            },
            geometry: {
              type: 'Polygon',
              coordinates: [[[-79.5, 43.6], [-79.3, 43.6], [-79.3, 43.7], [-79.5, 43.7], [-79.5, 43.6]]],
            },
          },
          {
            properties: {
              feature_id: 'on-2',
              alert_code: 'BZW',
              alert_type: 'warning',
              alert_name_en: 'blizzard warning',
              status_en: 'ended',
              feature_name_en: 'Old Alert',
              publication_datetime: '2026-12-14T10:00:00Z',
              expiration_datetime: '2026-12-15T04:00:00Z',
            },
          },
        ],
      },
      now,
    );
    expect(ev.length).toBe(1);
    expect(ev[0].title).toMatch(/^Special weather statement/);
    expect(ev[0].severity).toBe(1);
    expect(ev[0].lat).toBeCloseTo(43.65, 1);
  });

  it('parses TTC live route alerts and elevator outages with station coordinates', () => {
    const now = Date.parse('2026-12-14T23:00:00Z');
    const ev = parseTtcAlerts(
      {
        routes: [
          {
            id: '100',
            route: '1',
            routeType: 'Subway',
            alertType: 'Emergency',
            headerText: 'Line 1: No service between Bloor-Yonge and Union due to signal issue.',
            stopStart: 'Bloor-Yonge',
            stopEnd: 'Union',
            lastUpdated: '2026-12-14T22:55:00Z',
            activePeriod: { start: '2026-12-14T22:50:00Z', end: '0001-01-01T00:00:00Z' },
          },
        ],
        accessibility: [
          {
            id: '200',
            route: '2',
            accessibility: 'Elevator',
            headerText: 'Lansdowne: Elevator 7B3L out of service.',
            lastUpdated: '2026-12-14T22:00:00Z',
            activePeriod: { start: '2026-12-14T20:00:00Z', end: '0001-01-01T00:00:00Z' },
            elevatorCode: '7B3L',
          },
        ],
      },
      now,
    );
    expect(ev.length).toBe(2);
    expect(ev[0].kind).toBe('transit-alert');
    expect(ev[0].severity).toBe(2);
    expect(ev[0].lat).toBeCloseTo(43.67, 1);
    expect(ev[1].kind).toBe('elevator-outage');
    expect(ev[1].lat).toBeCloseTo(43.659, 2);
  });

  it('parses active Toronto road restrictions sorted by road class and impact', () => {
    const now = Date.parse('2026-12-14T23:00:00Z');
    const ev = parseRoadRestrictions(
      {
        Closure: [
          {
            id: '1',
            road: 'Side St',
            name: 'Side St closed',
            latitude: '43.65',
            longitude: '-79.38',
            roadClass: 'Local Road',
            type: 'ROAD_CLOSED',
            currImpact: 'Low',
            expired: 0,
            startTime: String(now - 3600e3),
            endTime: String(now + 3600e3),
            lastUpdated: String(now - 600e3),
          },
          {
            id: '2',
            road: 'Gardiner Expy',
            name: 'Gardiner Expy lane closure',
            latitude: '43.639',
            longitude: '-79.385',
            roadClass: 'Expressway',
            type: 'ROAD_CLOSED',
            currImpact: 'High',
            expired: 0,
            startTime: String(now - 3600e3),
            endTime: String(now + 3600e3),
            lastUpdated: String(now - 300e3),
            geoPolyline: '[-79.385,43.639],[-79.380,43.640]',
          },
          {
            id: '3',
            road: 'Old Rd',
            name: 'Expired closure',
            latitude: '43.65',
            longitude: '-79.38',
            expired: 1,
          },
        ],
      },
      now,
    );
    expect(ev.length).toBe(2);
    expect(ev[0].id).toBe('toronto-roads:2');
    expect(ev[0].severity).toBe(2);
    expect(Array.isArray(ev[0].props.path)).toBe(true);
  });

  it('parses latest ECCC SWOB weather stations per site', () => {
    const now = Date.parse('2026-12-15T00:15:00Z');
    const out = parseSwobStations(
      {
        features: [
          {
            geometry: { type: 'Point', coordinates: [-79.395, 43.665] },
            properties: {
              'stn_nam-value': 'TORONTO CITY',
              'date_tm-value': '2026-12-15T00:10:00Z',
              air_temp: 4.9,
              rel_hum: 93,
              stn_pres: 986.0,
            },
          },
          {
            geometry: { type: 'Point', coordinates: [-79.395, 43.665] },
            properties: {
              'stn_nam-value': 'TORONTO CITY',
              'date_tm-value': '2026-12-15T00:05:00Z',
              air_temp: 4.5,
            },
          },
        ],
      },
      now,
    );
    expect(out.length).toBe(1);
    expect(out[0].kind).toBe('sensor');
    expect((out[0].props.readings as any[])[0].value).toBe(4.9);
  });

  it('has Toronto neighbourhood boundaries in areas.geojson', () => {
    const f = join(ROOT, 'cities/toronto/areas.geojson');
    expect(existsSync(f)).toBe(true);
    const g = JSON.parse(readFileSync(f, 'utf8'));
    expect(g.features.length).toBeGreaterThan(100);
    expect(g.features.every((x: any) => typeof x.properties?.name === 'string' && x.properties.name.length > 0)).toBe(true);
  });
});

describe('toronto intelligence rules', () => {
  const now = Date.now();
  const run = (f: (s: Store) => void) => {
    const s = new Store();
    f(s);
    new Intelligence(s, null, RULES).tick(now);
    return [...s.observations.values()];
  };

  it('correlates active ECCC weather alert with wind gusts', () => {
    const ev: CityEvent = {
      id: 'eccc-alerts:1',
      kind: 'weather-alert',
      source: 'eccc-alerts',
      title: 'Winter storm warning',
      place: 'City of Toronto',
      t: now - 600e3,
      end: now + 3600e3,
      severity: 2,
      basis: 'observed',
      props: {},
    };
    const obs = run((s) => {
      s.setEnv({ key: 'weather', value: { gustMps: 18, snowMmH: 3, text: 'Snow' }, t: now, source: 'weather-now', basis: 'observed' });
      s.putEvent(ev);
    });
    const alertObs = obs.find((o) => o.id === 'eccc:eccc-alerts:1');
    expect(alertObs).toBeDefined();
    expect(alertObs!.certainty).toBe('correlation');
  });

  it('detects a cluster of empty Bike Share Toronto docks', () => {
    const obs = run((s) => {
      for (let i = 0; i < 110; i++) {
        const e: Entity = {
          id: `bikeshare-toronto:${i}`,
          kind: 'bikeshare',
          source: 'bikeshare-toronto',
          label: `King St / Bay St ${i}`,
          lat: i < 7 ? 43.648 + i * 0.0005 : 43.67 + i * 0.0002,
          lon: -79.38,
          t: now,
          basis: 'observed',
          props: { bikes: i < 7 ? 0 : 8, docks: 12, capacity: 15 },
        };
        s.putEntity(e);
      }
    });
    expect(obs.some((o) => o.id === 'bikeshare-empty')).toBe(true);
  });

  it('surfaces high-severity TTC subway alerts and major closures in wet weather', () => {
    const obs = run((s) => {
      s.setEnv({ key: 'weather', value: { precipMmH: 4, text: 'Rain' }, t: now, source: 'weather-now', basis: 'observed' });
      s.putEvent({
        id: 'ttc-alerts:r-1',
        kind: 'transit-alert',
        source: 'ttc-alerts',
        title: 'Line 1: Suspension at Union',
        t: now,
        severity: 2,
        basis: 'observed',
        props: {},
      });
      s.putEvent({
        id: 'toronto-roads:1',
        kind: 'road-closure',
        source: 'toronto-roads',
        title: 'Gardiner Expy closed',
        lat: 43.64,
        lon: -79.38,
        t: now,
        severity: 2,
        basis: 'observed',
        props: {},
      });
    });
    expect(obs.some((o) => o.id === 'ttc-sub:ttc-alerts:r-1')).toBe(true);
    expect(obs.some((o) => o.id === 'major-closures-wx')).toBe(true);
  });
});

const city = tilesDir();
describe.skipIf(!existsSync(city + '/meta.json') || tilesCity() !== 'toronto')('baked toronto skyline', () => {
  it('includes CN Tower at full 553 m height and downtown supertalls above 200 m', () => {
    const z = gunzipSync(readFileSync(city + '/b/-1_-2.bin.gz'));
    const { head, s } = decodeTile(z.buffer.slice(z.byteOffset, z.byteOffset + z.byteLength) as ArrayBuffer);
    expect(head.names).toContain('CN Tower');
    const idx = head.names.indexOf('CN Tower');
    const info: Int16Array = s.info;
    let found = false;
    for (let i = 0; i < info.length; i += 7) {
      if (info[i + 6] === idx) {
        const heightM = (info[i + 5] - info[i + 4]) / 4;
        expect(heightM).toBeGreaterThan(500);
        found = true;
      }
    }
    expect(found).toBe(true);
    const z2 = gunzipSync(readFileSync(city + '/b/0_-1.bin.gz'));
    const { s: s2 } = decodeTile(z2.buffer.slice(z2.byteOffset, z2.byteOffset + z2.byteLength) as ArrayBuffer);
    let maxFin = 0;
    for (let i = 0; i < s2.info.length; i += 7) maxFin = Math.max(maxFin, (s2.info[i + 5] - s2.info[i + 4]) / 4);
    expect(maxFin).toBeGreaterThan(200);
  });
});
