import { plain, type AdapterContext } from '../../../../server/src/core/adapter.ts';
import type { Basis } from '../../../../shared/model.ts';
import transport from '../../static/transport.json' with { type: 'json' };
import { TTC_RAIL_LINES } from './ttc-stations.ts';

export interface Prediction {
  route: string;
  name: string;
  color: string;
  headsign: string;
  dir: number;
  minutes: number | null;
  t: number | null;
  status: string;
  basis: Basis;
}

const NTAS_URL = 'https://ntas.ttc.ca/api/ntas/get-next-train-time/';

/** Parse one TTC NTAS platform JSON array into normalized arrival predictions. */
export function parseNtasResponse(raw: unknown, now = Date.now()): Prediction[] {
  if (!Array.isArray(raw)) return [];
  const out: Prediction[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const line = String(row.line ?? '').trim();
    if (!line) continue;
    const info = TTC_RAIL_LINES[line];
    const route = `Line ${line}`;
    const name = info?.name ?? route;
    const color = info?.color ?? '#888888';
    const headsign = plain(String(row.directionText || route), 80);
    const dir = Number(row.direction) || 0;
    for (const part of String(row.nextTrains ?? '').split(',')) {
      const s = part.trim();
      if (!/^\d+$/.test(s)) continue;
      const m = Number(s);
      if (!Number.isInteger(m) || m < 0 || m > 180) continue;
      out.push({
        route,
        name,
        color,
        headsign,
        dir,
        minutes: m,
        t: now + m * 60e3,
        status: m === 0 ? 'Arriving' : '',
        basis: 'estimated',
      });
    }
  }
  return out;
}

/** Fetch next-train predictions across all platforms of one TTC rail station. */
export async function stopPredictions(
  ctx: Pick<AdapterContext, 'json'>,
  stopId: string,
  limit = 12,
  now = Date.now(),
): Promise<Prediction[]> {
  if (!/^[\w.-]{1,40}$/.test(stopId)) throw new Error('bad stop id');
  const stations = transport.stations as Record<string, { lines?: string[]; platforms?: string[] }>;
  const station = stations[stopId];
  const platforms = station?.platforms?.length
    ? station.platforms
    : /^\d{4,6}$/.test(stopId)
      ? [stopId]
      : [];
  if (!platforms.length) return [];

  const results = await Promise.allSettled(
    platforms.map((code) => ctx.json<unknown>(`${NTAS_URL}${encodeURIComponent(code)}`, { timeoutMs: 8000 })),
  );

  const multiLine = (station?.lines?.length ?? 0) > 1;
  const seen = new Set<string>();
  const merged: Prediction[] = [];
  for (const res of results) {
    if (res.status !== 'fulfilled') continue;
    for (const pred of parseNtasResponse(res.value, now)) {
      const headsign = multiLine && !pred.headsign.startsWith(pred.route)
        ? `${pred.route} · ${pred.headsign}`
        : pred.headsign;
      const key = `${pred.route}|${headsign}|${pred.minutes}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({ ...pred, headsign });
    }
  }

  return merged
    .sort((a, b) => (a.minutes ?? 999) - (b.minutes ?? 999) || a.route.localeCompare(b.route))
    .slice(0, limit);
}

/** Engine /api/predictions hook for TTC rail stations. */
export const PREDICTIONS = {
  adapter: 'ttc-stations',
  run: (ctx: AdapterContext, stop: string) => stopPredictions(ctx, stop),
};
