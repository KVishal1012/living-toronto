import { describe, expect, it, vi } from 'vitest';
import type { AdapterContext } from '../../../server/src/core/adapter.ts';
import network from '../static/transport.json';
import { parseNtasResponse, stopPredictions } from '../adapters/transit/_predictions.ts';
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
