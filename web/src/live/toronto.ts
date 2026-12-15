import type { CityEvent } from '../../../shared/model.ts';

interface Check {
  name: string; model: number; result: string;
  candidate?: number; reference?: number; overlap?: number;
}
declare const __HEIGHT_AUDIT__: { version: string; checks: Record<string, Check> };
const audit = __HEIGHT_AUDIT__;
const checks = audit.checks;

export function heightNote(version: string, id: string | undefined, name: string, metres: number) {
  const check = id?.startsWith('b') && version === audit.version ? checks[id.slice(1)] : undefined;
  if (!check || check.name !== name || check.model !== metres)
    return 'Model height may be estimated. No feature-level comparison is available for this record.';
  if (check.result === 'parametric') return 'Custom CN Tower geometry. The design height is 553.3 m.';
  if (check.result === 'unresolved') return 'No unique footprint comparison. Treat the model height as approximate.';
  const match = 'Toronto 2026 massing candidate ' + check.candidate + ' · ' + Math.round(check.overlap! * 100) + '% footprint overlap (intersection over union).';
  if (check.result === 'ambiguous') return 'Uncertain building match. ' + match;
  return (check.result === 'review' ? 'Height conflict. Check the underlying components. ' : 'Similar heights in the model and massing data. ')
    + match + ' Candidate height ' + check.reference + ' m. Both datasets contribute to this model.';
}

export function routeAlerts(events: Iterable<CityEvent>, line: string, now: number) {
  return [...events].filter(e => e.source === 'ttc-alerts' && e.kind === 'transit-alert'
    && String(e.props.route) === line && (e.start == null || e.start <= now)
    && (e.end == null || e.end > now) && (e.expires == null || e.expires > now));
}

// Frame the route using the rig's 20-degree vertical field of view.
export function routeView(paths: { p: Float32Array }[], aspect: number) {
  let west = Infinity, east = -Infinity, north = Infinity, south = -Infinity;
  for (const { p } of paths) for (let i = 0; i + 3 < p.length; i += 4) {
    west = Math.min(west, p[i]); east = Math.max(east, p[i]);
    north = Math.min(north, p[i + 1]); south = Math.max(south, p[i + 1]);
  }
  if (!Number.isFinite(west + east + north + south) || !(aspect > 0)) return;
  const span = Math.max(south - north, (east - west) / aspect);
  return { x: (east + west) / 2, z: (north + south) / 2, dist: Math.min(130000, Math.max(1500, 3.5 * span)), tilt: 76, az: 0 };
}

// The pinned archive has a second glass extrusion through the segmented stadium
// roof. Remove only that primitive in the three LODs. Keep vertex and record IDs
// stable for building picks, audit data and any future year buffers.
export function stadiumRoof(version: string, key: string, s: {
  a: Uint8Array; i: Uint16Array | Uint32Array; info?: Int16Array;
}) {
  if (!audit.version || version !== audit.version || !['b-1_-2', 'm-1_-2', 'l-1_-1'].includes(key)) return;
  const duplicate = (i: number) => s.a[i * 4] === 5 && s.a[i * 4 + 1] === 28 && s.a[i * 4 + 2] === 94;
  let next = 0;
  for (let i = 0; i < s.i.length; i += 3) {
    if (duplicate(s.i[i]) && duplicate(s.i[i + 1]) && duplicate(s.i[i + 2])) continue;
    for (let k = 0; k < 3; k++) s.i[next++] = s.i[i + k];
  }
  s.i = s.i.subarray(0, next);
  // Leave an empty, unpickable slot where the duplicate bounding box was.
  if (key === 'b-1_-2' && s.info) s.info.fill(0, 118 * 7, 119 * 7);
}

export interface Transport {
  routes: Record<string, string>;
  regional: Record<string, { name: string; color: string; paths: number[][] }>;
  stations: Record<string, { name: string; at: [number, number]; lines: string[]; entrances: [string, number, number][]; platforms?: string[] }>;
  sources: Record<string, { start: string; end: string; version: string }>;
}

export function islandFerry(label: string) {
  // Only match named municipal vessels. A generic AIS passenger class also includes tours.
  return /^(?:(?:mv|ms|ferry) )?(?:ongiara|sam mcbride|william inglis|thomas rennie)$/i.test(
    label.replace(/[.\/]/g, '').trim().replace(/\s+/g, ' '));
}

export interface CnTowerLightsEnv {
  date: string;
  title: string;
  colorText: string;
  colors: string[];
  standard: boolean;
  dim?: boolean;
  rainbow?: boolean;
  next?: {
    date: string;
    title: string;
    colorText: string;
    colors: string[];
  } | null;
  url?: string;
}

type Rgb = [number, number, number];
const DEFAULT_PALETTE: { c0: Rgb; c1: Rgb; c2: Rgb; mode: number } = {
  c0: [0.12, 0.34, 0.84],
  c1: [0.62, 0.73, 1.0],
  c2: [0.72, 0.87, 1.0],
  mode: 0,
};

function parseHexRgb(hex: string): Rgb | null {
  const s = hex.trim();
  const full = /^#([0-9a-f]{3})$/i.exec(s);
  const h = full ? `#${full[1][0]}${full[1][0]}${full[1][1]}${full[1][1]}${full[1][2]}${full[1][2]}` : s;
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(h);
  if (!m) return null;
  const r = parseInt(m[1], 16) / 255;
  const g = parseInt(m[2], 16) / 255;
  const b = parseInt(m[3], 16) / 255;
  if (r < 0.05 && g < 0.05 && b < 0.05) return [0.06, 0.06, 0.08];
  return [r, g, b];
}

export function cnTowerPalette(lights: CnTowerLightsEnv | undefined): { c0: Rgb; c1: Rgb; c2: Rgb; mode: number } {
  if (!lights) return DEFAULT_PALETTE;
  if (lights.rainbow) return { c0: [0.9, 0.2, 0.2], c1: [0.2, 0.8, 0.3], c2: [0.2, 0.5, 1.0], mode: 2 };
  if (lights.dim) return { c0: [0.25, 0.25, 0.28], c1: [0.25, 0.25, 0.28], c2: [0.35, 0.35, 0.38], mode: 3 };
  const cols = (lights.colors ?? []).map(parseHexRgb).filter((c): c is Rgb => c != null);
  if (!cols.length) return { ...DEFAULT_PALETTE, mode: 1 };
  if (cols.length === 1) {
    const [a] = cols;
    const c2: Rgb = [a[0] * 0.65 + 0.35, a[1] * 0.65 + 0.35, a[2] * 0.65 + 0.35];
    return { c0: a, c1: a, c2, mode: 1 };
  }
  if (cols.length === 2) return { c0: cols[0], c1: cols[1], c2: cols[0], mode: 1 };
  return { c0: cols[0], c1: cols[1], c2: cols[2], mode: 1 };
}

export function historicalRoute(id: string, label: string, stored?: string) {
  if (stored) return stored;
  return id.startsWith('transit-ttc:') ? /^(?:Route )?(\d{1,3}[A-Z]?)\b/i.exec(label)?.[1] : undefined;
}
