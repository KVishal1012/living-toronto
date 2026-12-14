import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { localTime } from '../../../server/src/core/adapter.ts';
import { ROOT } from '../../../server/src/core/load.ts';
import { check } from '../../../shared/city.ts';
import { Intelligence } from '../../../server/src/intel/engine.ts';
import { Store } from '../../../server/src/core/store.ts';
import type { CityEvent, Entity } from '../../../shared/model.ts';
import { summarizeWaterLevel } from '../adapters/water/lake-ontario.ts';
import { parseEcccAlerts } from '../adapters/env/alerts.ts';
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
});
