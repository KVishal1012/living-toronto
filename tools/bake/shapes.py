"""Transit lines with elevation, from the GTFS files the city lists in bake.json -> city/shapes.json

bake.json:  "gtfs": ["https://.../gtfs.zip", ...]   (tools/bake/world.sh downloads them to .geo/<city>/misc/gtfs_<n>.zip)
Rail, metro and tram routes are keyed by route_id, buses by their short name: a vehicle feed that reports the same
route_id has its trains drawn on these lines."""
import sys, os, re, math, json, csv, io, zipfile, gzip, pickle, collections, numpy as np, shapely
from shapely.geometry import box
from shapely import STRtree
from scipy import ndimage
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from geo import *

GEO, OUT = sys.argv[1:3]
_h = gzip.open(OUT + '/height.bin.gz').read()
if _h[:4] == b'LBH2':
    _n = GH * GW
    _z = np.frombuffer(_h, 'u1', _n, 4).astype('i4') | (np.frombuffer(_h, 'u1', _n, 4 + _n).astype('i4') << 8)
    _d = ((_z >> 1) ^ -(_z & 1)).astype('i2').astype('i4')
    HG = np.cumsum(np.cumsum(_d).astype('i2').astype('i4').reshape(GH, GW), axis=1).astype('i2') / 16
else:
    HG = np.frombuffer(_h, '<i2').reshape(GH, GW) / 16

def height(x, n):
    fx = np.clip((np.asarray(x) - GX0) / CELL, 0, GW - 1.001)
    fn = np.clip((np.asarray(n) - GN0) / CELL, 0, GH - 1.001)
    i, j = fx.astype(int), fn.astype(int); a, b = fx - i, fn - j
    return (HG[j, i] * (1 - a) + HG[j, i + 1] * a) * (1 - b) + (HG[j + 1, i] * (1 - a) + HG[j + 1, i + 1] * a) * b

LIMIT = box(X0 - 2000, N0 - 2000, X1 + 2000, N1 + 2000)
rail, bus = {}, {}

tunnel_geoms = []
osm_pkl = os.path.join(GEO, 'osm', 'layers.pkl')
if os.path.exists(osm_pkl):
    try:
        _L = pickle.load(open(osm_pkl, 'rb'))
        tunnel_geoms = [r[0] for r in _L.get('rail', []) if r[3]]
    except Exception:
        tunnel_geoms = []
tunnel_tree = STRtree(tunnel_geoms) if tunnel_geoms else None

def densify_long(pts, max_step=25.0):
    out = [pts[0]]
    for a, b in zip(pts[:-1], pts[1:]):
        L = float(np.hypot(b[0] - a[0], b[1] - a[1]))
        if L > max_step:
            n = int(math.ceil(L / max_step))
            for k in range(1, n):
                out.append(a + (b - a) * (k / n))
        out.append(b)
    return np.asarray(out)

def tunnel_flags(coords_x_n):
    if not tunnel_tree:
        return np.zeros(len(coords_x_n), int)
    u = np.zeros(len(coords_x_n), int)
    for idx, (px, pn) in enumerate(coords_x_n):
        pt = shapely.Point(float(px), float(pn))
        hits = tunnel_tree.query(pt.buffer(18.0), predicate='intersects')
        if len(hits):
            u[idx] = 1
    return u

def clip_ls(g):
    r = shapely.intersection(g, LIMIT)
    for p in shapely.get_parts(r):
        if p.geom_type == 'LineString' and p.length > 80:
            yield p
        elif p.geom_type in ('MultiLineString', 'GeometryCollection'):
            yield from clip_ls(p)

# GTFS route_type (basic and extended) -> how the line is drawn. Ferries and cable cars are left to their positions.
def kind(t):
    t = int(t or 3)
    if t in (0, 5, 12) or 900 <= t < 1000: return 'lightrail'
    if t == 1 or 400 <= t < 500: return 'subway'
    if t == 2 or 100 <= t < 200: return 'commuter'
    if t in (3, 11) or 200 <= t < 300 or 700 <= t < 900: return 'bus'
    return None
DEFAULT = dict(lightrail='#2a9d5c', subway='#d1495b', commuter='#7a5ea8')

def load_gtfs(zip_path):
    if not os.path.exists(zip_path): return
    z = zipfile.ZipFile(zip_path)
    if 'shapes.txt' not in z.namelist(): print('no shapes.txt in', zip_path, flush=True); return
    rd = lambda f: csv.DictReader(io.TextIOWrapper(z.open(f), 'utf-8-sig'))
    routes = {r['route_id']: r for r in rd('routes.txt')}
    # pick up to 2 representative shapes per (route_short_name, direction_id)
    by_rd = collections.defaultdict(collections.Counter)
    for t in rd('trips.txt'):
        sid = t.get('shape_id')
        if not sid or t['route_id'] not in routes: continue
        r = routes[t['route_id']]
        if not kind(r.get('route_type')): continue
        key = (r.get('route_short_name') or r.get('route_long_name') or t['route_id'], t.get('direction_id') or '0', t['route_id'])
        by_rd[key][sid] += 1
    want = collections.defaultdict(list)
    for (rname, d, rid), cnt in by_rd.items():
        mode = kind(routes[rid].get('route_type'))
        limit = len(cnt) if mode == 'lightrail' else (4 if mode == 'bus' else 1)
        for sid, _ in cnt.most_common(limit):
            want[sid].append((rname, int(d) if d.isdigit() else 0, rid))

    pts = collections.defaultdict(list)
    for r in rd('shapes.txt'):
        sid = r['shape_id']
        if sid in want:
            pts[sid].append((int(r['shape_pt_sequence']), float(r['shape_pt_lon']), float(r['shape_pt_lat'])))

    seen = collections.defaultdict(list)
    for sid, v in pts.items():
        if len(v) < 2: continue
        a = np.array(sorted(v))
        # quick bbox reject in degrees
        if a[:, 1].max() < W - 0.05 or a[:, 1].min() > E + 0.05 or a[:, 2].max() < S - 0.05 or a[:, 2].min() > N + 0.05:
            continue
        x, n = fwd(a[:, 1], a[:, 2])
        raw = shapely.LineString(np.column_stack([x, n]))
        for seg in clip_ls(raw):
            for rname, d, rid in want[sid]:
                r = routes[rid]; mode = kind(r.get('route_type'))
                simp = 0.8 if mode == 'lightrail' else (1.5 if mode == 'bus' else 4.0)
                g = seg.simplify(simp)
                dedup_d = 25 if mode == 'lightrail' else 40
                max_branches = 16 if mode == 'lightrail' else (4 if mode == 'bus' else 3)
                if any(g.hausdorff_distance(o) < dedup_d for o in seen[rname, d]) or len(seen[rname, d]) >= max_branches:
                    continue
                seen[rname, d].append(g)
                if mode == 'lightrail':
                    p = densify_long(shapely.get_coordinates(g)[:, :2], 25.0)
                    uu = tunnel_flags(p)
                    yy = np.full(len(p), -1.0)
                    col = '#' + r['route_color'] if re.fullmatch(r'[0-9A-Fa-f]{6}', r.get('route_color') or '') else DEFAULT[mode]
                    R = rail.setdefault(rid, dict(color=col, name=r.get('route_long_name') or r.get('route_short_name') or rid, type=mode, lines=[]))
                    R['lines'].append([round(float(val), 1) if idx < 3 else int(val) for row in zip(p[:, 0], -p[:, 1], yy, uu) for idx, val in enumerate(row)])
                elif mode != 'bus':
                    m = max(2, int(g.length / 40) + 1)
                    p = shapely.get_coordinates(shapely.line_interpolate_point(g, np.linspace(0, g.length, m)))
                    yy = ndimage.gaussian_filter1d(height(p[:, 0], p[:, 1]) + 0.4, 1.5, mode='nearest')
                    uu = tunnel_flags(p)
                    col = '#' + r['route_color'] if re.fullmatch(r'[0-9A-Fa-f]{6}', r.get('route_color') or '') else DEFAULT[mode]
                    R = rail.setdefault(rid, dict(color=col, name=r.get('route_long_name') or r.get('route_short_name') or rid, type=mode, lines=[]))
                    R['lines'].append([round(float(val), 1) if idx < 3 else int(val) for row in zip(p[:, 0], -p[:, 1], yy, uu) for idx, val in enumerate(row)])
                else:
                    coords = shapely.get_coordinates(g)
                    L_ = []
                    for cx, cy in coords:
                        L_ += [int(round(cx)), int(round(-cy)), -1]
                    bus.setdefault(rname, []).append([d] + L_)

import glob
for f in sorted(glob.glob(GEO + '/misc/gtfs_*.zip')): load_gtfs(f)

json.dump(dict(rail=rail, bus=bus), open(OUT + '/shapes.json', 'w'), separators=(',', ':'))
print('shapes baked:', len(rail), 'rail routes,', len(bus), 'bus routes', flush=True)
