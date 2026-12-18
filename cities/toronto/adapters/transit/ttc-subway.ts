import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineAdapter, plain, type AdapterContext } from '../../../../server/src/core/adapter.ts';
import { tilesDir } from '../../../../server/src/core/load.ts';
import { toLat, toLon } from '../../../../shared/geo.ts';
import { inBounds, type Entity } from '../../../../shared/model.ts';
import transport from '../../static/transport.json' with { type: 'json' };
import { TTC_RAIL_LINES } from './ttc-stations.ts';

export interface SubwayLineConfig {
  line: string;
  kind: 'subway' | 'lightrail';
  cars: number;
  speedMps: number;
  mergeDistM: number;
  matchDistM: number;
  maxMinutes: number;
  originName: string;
  destName: string;
  targetSpacingM: number;
}

export const SUBWAY_LINES: Record<string, SubwayLineConfig> = {
  '1': {
    line: '1',
    kind: 'subway',
    cars: 6,
    speedMps: 8.9,
    mergeDistM: 750,
    matchDistM: 1200,
    maxMinutes: 12,
    originName: 'Finch',
    destName: 'Vaughan Metropolitan Centre',
    targetSpacingM: 5500,
  },
  '2': {
    line: '2',
    kind: 'subway',
    cars: 6,
    speedMps: 8.9,
    mergeDistM: 750,
    matchDistM: 1200,
    maxMinutes: 12,
    originName: 'Kipling',
    destName: 'Kennedy',
    targetSpacingM: 5200,
  },
  '4': {
    line: '4',
    kind: 'subway',
    cars: 4,
    speedMps: 9.4,
    mergeDistM: 700,
    matchDistM: 1100,
    maxMinutes: 12,
    originName: 'Sheppard-Yonge',
    destName: 'Don Mills',
    targetSpacingM: 5000,
  },
  '5': {
    line: '5',
    kind: 'lightrail',
    cars: 2,
    speedMps: 7.8,
    mergeDistM: 550,
    matchDistM: 900,
    maxMinutes: 12,
    originName: 'Mount Dennis',
    destName: 'Kennedy',
    targetSpacingM: 4800,
  },
  '6': {
    line: '6',
    kind: 'lightrail',
    cars: 2,
    speedMps: 6.1,
    mergeDistM: 450,
    matchDistM: 800,
    maxMinutes: 12,
    originName: 'Humber College',
    destName: 'Finch West',
    targetSpacingM: 3800,
  },
};

export interface StaticStation {
  name: string;
  at: number[];
  lines: string[];
  platforms?: string[];
}

export interface StationProj {
  id: string;
  name: string;
  s: number;
  platforms: string[];
  isInterchange: boolean;
}

export interface LineGeometry {
  line: string;
  pts: number[];
  cum: Float64Array;
  len: number;
  stations: StationProj[];
  probes: StationProj[];
}

export interface RawArrival {
  stationS: number;
  stationName: string;
  dir: 0 | 1;
  minutes: number;
  to: string;
}

export interface ArrivalCluster {
  line: string;
  dir: 0 | 1;
  s: number;
  nextStop: string;
  nextMin: number;
  to: string;
}

export interface TrackedTrain {
  id: string;
  line: string;
  dir: 0 | 1;
  s: number;
  speed: number;
  to: string;
  nextStop: string;
  nextMin: number;
  lastSeen: number;
}

export interface TrackerState {
  trains: Map<string, TrackedTrain[]>;
  lastTickAt: number;
  nextSeq: number;
}

const NTAS_URL = 'https://ntas.ttc.ca/api/ntas/get-next-train-time/';
const NTAS_CONCURRENCY = 2;
const NTAS_PAUSE_MS = 80;
const PROBE_BATCHES = 4;
const TRAIN_TTL_MS = 135_000;
const ENTITY_EXPIRES_MS = 120_000;

export function createTrackerState(): TrackerState {
  return { trains: new Map(), lastTickAt: 0, nextSeq: 1 };
}

export function polylineLength(pts: number[]): number {
  let len = 0;
  for (let i = 4; i < pts.length; i += 4) {
    len += Math.hypot(pts[i] - pts[i - 4], pts[i + 1] - pts[i - 3]);
  }
  return len;
}

export function reverseFlatPolyline(pts: number[]): number[] {
  const n = Math.floor(pts.length / 4);
  const out = new Array<number>(n * 4);
  for (let i = 0; i < n; i++) {
    const src = (n - 1 - i) * 4;
    const dst = i * 4;
    out[dst] = pts[src];
    out[dst + 1] = pts[src + 1];
    out[dst + 2] = pts[src + 2];
    out[dst + 3] = pts[src + 3];
  }
  return out;
}

export function computeCumDist(pts: number[]): Float64Array {
  const n = Math.floor(pts.length / 4);
  const cum = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    const a = (i - 1) * 4;
    const b = i * 4;
    cum[i] = cum[i - 1] + Math.hypot(pts[b] - pts[a], pts[b + 1] - pts[a + 1]);
  }
  return cum;
}

export function projectToPolyline(pts: number[], cum: Float64Array, x: number, z: number): { s: number; dist: number } {
  const n = cum.length;
  let bestDist2 = Infinity;
  let bestS = 0;
  for (let i = 0; i < n - 1; i++) {
    const a = i * 4;
    const b = a + 4;
    const ax = pts[a];
    const az = pts[a + 1];
    const dx = pts[b] - ax;
    const dz = pts[b + 1] - az;
    const l2 = dx * dx + dz * dz || 1;
    const u = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2));
    const ex = ax + dx * u - x;
    const ez = az + dz * u - z;
    const d2 = ex * ex + ez * ez;
    if (d2 < bestDist2) {
      bestDist2 = d2;
      bestS = cum[i] + Math.sqrt(l2) * u;
    }
  }
  return { s: bestS, dist: Math.sqrt(bestDist2) };
}

export function samplePolyline(
  pts: number[],
  cum: Float64Array,
  s: number,
): { x: number; z: number; y: number; tx: number; tz: number; u: number } {
  const n = cum.length;
  const total = cum[n - 1] ?? 0;
  const clamped = Math.min(total, Math.max(0, s));
  let a = 0;
  let b = n - 1;
  while (b - a > 1) {
    const m = (a + b) >> 1;
    if (cum[m] <= clamped) a = m;
    else b = m;
  }
  const segLen = cum[b] - cum[a] || 1;
  const t = (clamped - cum[a]) / segLen;
  const i = a * 4;
  const j = b * 4;
  const x = pts[i] + (pts[j] - pts[i]) * t;
  const z = pts[i + 1] + (pts[j + 1] - pts[i + 1]) * t;
  const y = pts[i + 2] === -1 || pts[j + 2] === -1 ? -1 : pts[i + 2] + (pts[j + 2] - pts[i + 2]) * t;
  const tx = (pts[j] - pts[i]) / segLen;
  const tz = (pts[j + 1] - pts[i + 1]) / segLen;
  const u = t < 0.5 ? pts[i + 3] : pts[j + 3];
  return { x, z, y, tx, tz, u };
}

export function selectProbeStations(stations: StationProj[], targetSpacingM: number): StationProj[] {
  if (stations.length <= 3) return [...stations];
  const pool = stations.slice(1, -1);
  const minS = pool[0].s;
  const maxS = pool[pool.length - 1].s;
  const span = Math.max(1, maxS - minS);
  if (stations.length <= 5 && span < targetSpacingM * 0.6) {
    const midS = (minS + maxS) / 2;
    let best = pool[Math.floor(pool.length / 2)];
    let bestScore = Infinity;
    for (const st of pool) {
      const score = Math.abs(st.s - midS) + (st.isInterchange ? 1200 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = st;
      }
    }
    return [best];
  }
  const steps = Math.max(1, Math.round(span / Math.max(1, targetSpacingM)));
  const selected = new Map<string, StationProj>();

  for (let i = 0; i <= steps; i++) {
    const target = minS + (span * i) / steps;
    let best: StationProj | null = null;
    let bestScore = Infinity;
    for (const st of pool) {
      // Strongly prefer non-interchange stations (2 platform codes vs 4) within 1.2 km of target spacing.
      const score = Math.abs(st.s - target) + (st.isInterchange ? 1200 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = st;
      }
    }
    if (best) selected.set(best.id, best);
  }

  return [...selected.values()].sort((a, b) => a.s - b.s);
}

export interface ScheduledProbe {
  line: string;
  station: StationProj;
}

export function buildInterleavedSchedule(geoms: Map<string, LineGeometry>): ScheduledProbe[] {
  const lists = [...geoms.entries()];
  const maxLen = lists.reduce((m, [, g]) => Math.max(m, g.probes.length), 0);
  const out: ScheduledProbe[] = [];
  for (let i = 0; i < maxLen; i++) {
    for (const [line, geom] of lists) {
      if (i < geom.probes.length) out.push({ line, station: geom.probes[i] });
    }
  }
  return out;
}

export function orientLine(
  branches: number[][],
  stations: Record<string, StaticStation>,
  cfg: SubwayLineConfig,
): LineGeometry | null {
  if (!branches?.length) return null;
  let longest = branches[0];
  let maxLen = polylineLength(longest);
  for (let i = 1; i < branches.length; i++) {
    const l = polylineLength(branches[i]);
    if (l > maxLen) {
      maxLen = l;
      longest = branches[i];
    }
  }
  if (longest.length < 8 || maxLen <= 0) return null;

  let pts = [...longest];
  let cum = computeCumDist(pts);

  const lineStations = Object.entries(stations).filter(
    ([id, st]) => !id.startsWith('GO-') && !id.startsWith('UP-') && (st.lines ?? []).includes(cfg.line),
  );
  const origin = lineStations.find(([, st]) => st.name === cfg.originName)?.[1];
  const dest = lineStations.find(([, st]) => st.name === cfg.destName)?.[1];

  let flip = false;
  if (origin && dest) {
    const origProj = projectToPolyline(pts, cum, origin.at[0], origin.at[1]);
    const destProj = projectToPolyline(pts, cum, dest.at[0], dest.at[1]);
    if (origProj.s > destProj.s) flip = true;
  } else if (origin) {
    const dStart = Math.hypot(origin.at[0] - pts[0], origin.at[1] - pts[1]);
    const last = pts.length - 4;
    const dEnd = Math.hypot(origin.at[0] - pts[last], origin.at[1] - pts[last + 1]);
    if (dEnd < dStart) flip = true;
  }

  if (flip) {
    pts = reverseFlatPolyline(pts);
    cum = computeCumDist(pts);
  }

  const len = cum[cum.length - 1];
  const projected: StationProj[] = lineStations
    .filter(([, st]) => (st.platforms?.length ?? 0) > 0)
    .map(([id, st]) => {
      const { s } = projectToPolyline(pts, cum, st.at[0], st.at[1]);
      return {
        id,
        name: st.name,
        s,
        platforms: st.platforms ?? [],
        isInterchange: (st.lines?.length ?? 0) > 1,
      };
    })
    .sort((a, b) => a.s - b.s);

  return {
    line: cfg.line,
    pts,
    cum,
    len,
    stations: projected,
    probes: selectProbeStations(projected, cfg.targetSpacingM),
  };
}

export function buildLineGeometry(
  shapesPath = join(tilesDir(), 'shapes.json'),
  stations = transport.stations as Record<string, StaticStation>,
): Map<string, LineGeometry> | null {
  let parsed: { rail?: Record<string, { lines?: number[][] }> };
  try {
    parsed = JSON.parse(readFileSync(shapesPath, 'utf8'));
  } catch {
    return null;
  }
  const rail = parsed?.rail;
  if (!rail) return null;

  const out = new Map<string, LineGeometry>();
  for (const [line, cfg] of Object.entries(SUBWAY_LINES)) {
    const entry = rail[line];
    if (!entry?.lines?.length) continue;
    const geom = orientLine(entry.lines, stations, cfg);
    if (geom) out.set(line, geom);
  }
  return out;
}

export function cleanDirectionText(text: string, fallback: string): string {
  const stripped = text.replace(/^(?:North|South|East|West)bound\s+to\s+/i, '').trim();
  return plain(stripped || text || fallback, 80);
}

export function clusterObservations(
  observations: RawArrival[],
  cfg: SubwayLineConfig,
  lineLen: number,
): Map<0 | 1, ArrivalCluster[]> {
  const byDir = new Map<0 | 1, ArrivalCluster[]>([
    [0, []],
    [1, []],
  ]);

  const candidatesByDir: Record<0 | 1, Array<{ s: number; minutes: number; stationName: string; to: string }>> = {
    0: [],
    1: [],
  };

  for (const obs of observations) {
    if (obs.dir !== 0 && obs.dir !== 1) continue;
    if (!Number.isInteger(obs.minutes) || obs.minutes < 0 || obs.minutes > cfg.maxMinutes) continue;
    const sgn = obs.dir === 0 ? 1 : -1;
    const sObs = obs.minutes === 0 ? obs.stationS - sgn * 60 : obs.stationS - sgn * (obs.minutes * 60 * cfg.speedMps);
    if (sObs < -200 || sObs > lineLen + 200) continue;
    candidatesByDir[obs.dir].push({
      s: Math.min(lineLen, Math.max(0, sObs)),
      minutes: obs.minutes,
      stationName: obs.stationName,
      to: obs.to,
    });
  }

  for (const dir of [0, 1] as const) {
    const list = candidatesByDir[dir].sort((a, b) => a.minutes - b.minutes || (dir === 0 ? a.s - b.s : b.s - a.s));
    const clusters: Array<ArrivalCluster & { sumW: number; sumWS: number }> = [];

    for (const c of list) {
      const w = 1 / (1 + c.minutes);
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < clusters.length; i++) {
        const d = Math.abs(clusters[i].s - c.s);
        if (d <= cfg.mergeDistM && d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        const cl = clusters[bestIdx];
        cl.sumW += w;
        cl.sumWS += w * c.s;
        cl.s = cl.sumWS / cl.sumW;
        if (c.minutes < cl.nextMin) {
          cl.nextMin = c.minutes;
          cl.nextStop = c.stationName;
          cl.to = c.to;
        }
      } else {
        clusters.push({
          line: cfg.line,
          dir,
          s: c.s,
          nextStop: c.stationName,
          nextMin: c.minutes,
          to: c.to,
          sumW: w,
          sumWS: w * c.s,
        });
      }
    }

    byDir.set(
      dir,
      clusters.map(({ line, dir: d, s, nextStop, nextMin, to }) => ({ line, dir: d, s, nextStop, nextMin, to })),
    );
  }

  return byDir;
}

export function stepTracker(
  state: TrackerState,
  clustersByLineDir: Map<string, ArrivalCluster[]>,
  geoms: Map<string, LineGeometry>,
  now: number,
): TrackedTrain[] {
  const dt = state.lastTickAt > 0 ? Math.min(45, Math.max(0, (now - state.lastTickAt) / 1000)) : 0;
  state.lastTickAt = now;
  const active: TrackedTrain[] = [];

  for (const [line, geom] of geoms) {
    const cfg = SUBWAY_LINES[line];
    if (!cfg) continue;

    for (const dir of [0, 1] as const) {
      const key = `${line}:${dir}`;
      const sgn = dir === 0 ? 1 : -1;
      const existing = state.trains.get(key) ?? [];
      const clusters = clustersByLineDir.get(key) ?? [];

      const prevS = existing.map((t) => t.s);
      const predS = existing.map((t) => t.s + sgn * cfg.speedMps * dt);

      const pairs: Array<{ ti: number; ci: number; dist: number }> = [];
      for (let ti = 0; ti < existing.length; ti++) {
        for (let ci = 0; ci < clusters.length; ci++) {
          const dist = Math.abs(clusters[ci].s - predS[ti]);
          if (dist <= cfg.matchDistM) pairs.push({ ti, ci, dist });
        }
      }
      pairs.sort((a, b) => a.dist - b.dist);

      const matchedT = new Set<number>();
      const matchedC = new Set<number>();
      const updatedS = [...predS];

      for (const { ti, ci } of pairs) {
        if (matchedT.has(ti) || matchedC.has(ci)) continue;
        matchedT.add(ti);
        matchedC.add(ci);
        const c = clusters[ci];
        const t = existing[ti];
        const pS = predS[ti];
        const delta = c.s - pS;
        if (delta * sgn > 0) {
          updatedS[ti] = pS + 0.45 * delta;
        } else {
          const slowed = pS + 0.35 * delta;
          updatedS[ti] = sgn > 0 ? Math.max(prevS[ti], slowed) : Math.min(prevS[ti], slowed);
        }
        t.to = c.to;
        t.nextStop = c.nextStop;
        t.nextMin = c.nextMin;
        t.lastSeen = now;
      }

      const nextList: TrackedTrain[] = [];
      for (let ti = 0; ti < existing.length; ti++) {
        const t = existing[ti];
        const s = updatedS[ti];
        if (now - t.lastSeen > TRAIN_TTL_MS) continue;
        if (sgn > 0 ? s >= geom.len : s <= 0) continue;
        t.s = Math.min(geom.len, Math.max(0, s));
        nextList.push(t);
      }

      for (let ci = 0; ci < clusters.length; ci++) {
        if (matchedC.has(ci)) continue;
        const c = clusters[ci];
        const nearExisting = nextList.some((t) => Math.abs(t.s - c.s) <= cfg.mergeDistM);
        if (nearExisting) continue;
        const clampedS = Math.min(geom.len, Math.max(0, c.s));
        if (sgn > 0 ? clampedS >= geom.len : clampedS <= 0) continue;
        nextList.push({
          id: `${line}-${dir}-${state.nextSeq++}`,
          line,
          dir,
          s: clampedS,
          speed: cfg.speedMps,
          to: c.to,
          nextStop: c.nextStop,
          nextMin: c.nextMin,
          lastSeen: now,
        });
      }

      state.trains.set(key, nextList);
      active.push(...nextList);
    }
  }

  return active;
}

export function trainsToEntities(
  trains: TrackedTrain[],
  geoms: Map<string, LineGeometry>,
  now: number,
): Entity[] {
  const out: Entity[] = [];
  for (const train of trains) {
    const geom = geoms.get(train.line);
    const cfg = SUBWAY_LINES[train.line];
    if (!geom || !cfg) continue;

    const pt = samplePolyline(geom.pts, geom.cum, train.s);
    const lat = toLat(pt.z);
    const lon = toLon(pt.x);
    if (!inBounds(lat, lon, 0.05)) continue;

    const sgn = train.dir === 0 ? 1 : -1;
    const heading = ((Math.atan2(pt.tx * sgn, -pt.tz * sgn) * 180) / Math.PI + 360) % 360;
    const info = TTC_RAIL_LINES[train.line];
    const lineName = info?.name ?? `Line ${train.line}`;

    out.push({
      id: `ttc-subway:${train.id}`,
      kind: cfg.kind,
      source: 'ttc-subway',
      basis: 'estimated',
      label: lineName,
      lat,
      lon,
      heading,
      speed: cfg.speedMps,
      t: now,
      expires: now + ENTITY_EXPIRES_MS,
      props: {
        route: train.line,
        routeName: lineName,
        agency: 'TTC',
        color: info?.color ?? '#3a3f45',
        dir: train.dir,
        cars: cfg.cars,
        to: train.to,
        stop: train.nextStop,
        status: train.nextMin === 0 ? 'INCOMING_AT' : 'IN_TRANSIT_TO',
      },
    });
  }
  return out;
}

export function parseNtasRowsForLine(
  raw: unknown,
  station: StationProj,
  line: string,
  maxMinutes: number,
): RawArrival[] {
  if (!Array.isArray(raw)) return [];
  const lineName = TTC_RAIL_LINES[line]?.name ?? `Line ${line}`;
  const out: RawArrival[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (String(row.line ?? '').trim() !== line) continue;
    const rawDir = String(row.direction ?? '').trim();
    if (rawDir !== '0' && rawDir !== '1') continue;
    const dir = Number(rawDir) as 0 | 1;
    const to = cleanDirectionText(String(row.directionText ?? ''), lineName);
    for (const part of String(row.nextTrains ?? '').split(',')) {
      const s = part.trim();
      if (!/^\d+$/.test(s)) continue;
      const m = Number(s);
      if (!Number.isInteger(m) || m < 0 || m > maxMinutes) continue;
      out.push({ stationS: station.s, stationName: station.name, dir, minutes: m, to });
    }
  }
  return out;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  pauseMs: number,
  signal: AbortSignal | undefined,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i]);
      if (pauseMs > 0 && idx < items.length && !signal?.aborted) {
        await new Promise((r) => setTimeout(r, pauseMs));
      }
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

let cachedGeoms: Map<string, LineGeometry> | null | undefined;
let cachedSchedule: ScheduledProbe[] = [];
const tracker = createTrackerState();
let pollCount = 0;

/** Live estimated TTC subway & LRT train positions interpolated from NTAS countdowns. */
export default defineAdapter({
  id: 'ttc-subway',
  intervalMs: 15_000,
  staleAfterMs: 120_000,
  async poll(ctx: AdapterContext) {
    if (cachedGeoms === undefined) {
      cachedGeoms = buildLineGeometry();
      cachedSchedule = cachedGeoms ? buildInterleavedSchedule(cachedGeoms) : [];
    }
    const geoms = cachedGeoms;
    if (!geoms || geoms.size === 0 || !cachedSchedule.length) {
      ctx.setEntities([]);
      return;
    }

    const batch = pollCount % PROBE_BATCHES;
    pollCount++;

    const platformRequests = new Map<string, { code: string; refs: Array<{ line: string; station: StationProj }> }>();
    for (let i = batch; i < cachedSchedule.length; i += PROBE_BATCHES) {
      const { line, station } = cachedSchedule[i];
      for (const code of station.platforms) {
        let entry = platformRequests.get(code);
        if (!entry) {
          entry = { code, refs: [] };
          platformRequests.set(code, entry);
        }
        entry.refs.push({ line, station });
      }
    }

    const reqList = [...platformRequests.values()];
    if (!reqList.length) {
      ctx.setEntities([]);
      return;
    }

    let okCount = 0;
    const rawByLine = new Map<string, RawArrival[]>();
    for (const line of geoms.keys()) rawByLine.set(line, []);

    const settled = await mapLimit(reqList, NTAS_CONCURRENCY, NTAS_PAUSE_MS, ctx.signal, async (req) => {
      try {
        const data = await ctx.json<unknown>(`${NTAS_URL}${encodeURIComponent(req.code)}`, { timeoutMs: 8000 });
        return { ok: true as const, req, data };
      } catch {
        return { ok: false as const, req, data: null };
      }
    });

    for (const res of settled) {
      if (!res.ok) continue;
      okCount++;
      for (const { line, station } of res.req.refs) {
        const cfg = SUBWAY_LINES[line];
        if (!cfg) continue;
        rawByLine.get(line)!.push(...parseNtasRowsForLine(res.data, station, line, cfg.maxMinutes));
      }
    }

    if (okCount === 0) {
      throw new Error('All TTC NTAS requests failed');
    }

    const clustersByLineDir = new Map<string, ArrivalCluster[]>();
    for (const [line, geom] of geoms) {
      const cfg = SUBWAY_LINES[line];
      const byDir = clusterObservations(rawByLine.get(line) ?? [], cfg, geom.len);
      clustersByLineDir.set(`${line}:0`, byDir.get(0) ?? []);
      clustersByLineDir.set(`${line}:1`, byDir.get(1) ?? []);
    }

    const now = Date.now();
    const trains = stepTracker(tracker, clustersByLineDir, geoms, now);
    ctx.setEntities(trainsToEntities(trains, geoms, now));
  },
});
