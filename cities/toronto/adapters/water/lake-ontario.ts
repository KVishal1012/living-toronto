import { defineAdapter, ts } from '../../../../server/src/core/adapter.ts';
import { readings } from '../../../../server/src/adapters/env/_readings.ts';

/**
 * Lake Ontario water level at Toronto Harbour (CHS/DFO IWLS station 13320).
 * IWLS reports official water levels (`wlo`) in metres above Chart Datum (74.2 m IGLD85 at Toronto).
 * Normal Lake Ontario mean is ~0.60 m above Chart Datum, so `levelMsl` reports the anomaly relative
 * to that reference level in metres, keeping the rendered harbour surface aligned with the shore.
 */
const STATION_CODE = '13320';
const STATION_UUID = '5cebf1e43d0f4a073c4bc3e5';
const AT = { lat: 43.639771, lon: -79.380286 };
const CHART_DATUM_IGLD85_M = 74.2;
const MEAN_ABOVE_CD_M = 0.6;
const API = `https://api-iwls.dfo-mpo.gc.ca/api/v1/stations/${STATION_UUID}/data`;

export interface IwlsPoint {
  eventDate: string;
  value: number;
}

export function summarizeWaterLevel(rows: IwlsPoint[]) {
  const parsed = rows
    .map((r) => ({ t: ts(r.eventDate), v: Number(r.value) }))
    .filter((r): r is { t: number; v: number } => r.t != null && Number.isFinite(r.v))
    .sort((a, b) => a.t - b.t);
  const last = parsed.at(-1);
  if (!last) return null;
  const before = [...parsed].reverse().find((r) => last.t - r.t >= 30 * 60e3);
  const rate = before ? (last.v - before.v) / ((last.t - before.t) / 3600e3) : 0;
  const trend = Math.abs(rate) < 0.02 ? 'steady' : rate > 0 ? 'rising' : 'falling';
  const levelMsl = +(last.v - MEAN_ABOVE_CD_M).toFixed(3);
  return {
    t: last.t,
    levelCdM: +last.v.toFixed(3),
    levelIgld85M: +(CHART_DATUM_IGLD85_M + last.v).toFixed(3),
    levelMsl,
    rateMPerH: +rate.toFixed(3),
    trend,
  };
}

export default defineAdapter({
  id: 'water-toronto',
  intervalMs: 6 * 60e3,
  staleAfterMs: 45 * 60e3,
  async poll(ctx) {
    const now = Date.now();
    const from = new Date(now - 3 * 3600e3).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const to = new Date(now + 5 * 60e3).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const rows = await ctx.json<IwlsPoint[]>(`${API}?time-series-code=wlo&from=${from}&to=${to}`);
    const sum = summarizeWaterLevel(Array.isArray(rows) ? rows : []);
    if (!sum) throw new Error('no Lake Ontario water level observations');

    ctx.env(
      'tide',
      {
        levelM: sum.levelCdM,
        levelMsl: sum.levelMsl,
        trend: sum.trend,
        rateMPerH: sum.rateMPerH,
        datum: 'Chart Datum',
        station: `CHS ${STATION_CODE} Toronto`,
      },
      sum.t,
    );

    ctx.setEntities([
      {
        id: `water-toronto:${STATION_CODE}`,
        kind: 'gauge',
        source: 'water-toronto',
        basis: 'observed',
        label: 'Toronto Harbour water gauge',
        ...AT,
        t: sum.t,
        props: {
          readings: readings([
            ['Water level', sum.levelCdM, 'm above Chart Datum'],
            ['Elevation', sum.levelIgld85M, 'm IGLD85'],
            ['Change', sum.rateMPerH, 'm/h'],
          ]),
          status: sum.trend,
          url: `https://www.tides.gc.ca/en/stations/${STATION_CODE}`,
        },
      },
    ]);
  },
});
