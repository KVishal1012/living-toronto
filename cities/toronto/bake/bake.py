"""Bake Toronto into quantized binary tiles with accurate skyscraper heights, 2026 City of Toronto
3D Massing heights, OSM 3D building:parts (dome/pyramidal/skillion roofs), and a multi-part 553.3 m CN Tower.
"""
import sys, os, json, struct, pickle, gzip, math, time, collections, traceback, re
import numpy as np, shapely, mapbox_earcut as earcut
from shapely.geometry import box, Polygon
from shapely import STRtree
from scipy import ndimage
from rasterio.features import rasterize
from rasterio.transform import Affine
from multiprocessing import Pool
from geo import *

GEO, OUT = sys.argv[1], sys.argv[2]
BAKE = json.load(open(os.path.join(CITY_DIR, 'bake.json'), encoding='utf8')) if os.path.exists(os.path.join(CITY_DIR, 'bake.json')) else {}
ONLY = sys.argv[3] if len(sys.argv) > 3 else ''
Q = 16.0
for d in 'gfbmlt':
    os.makedirs(f'{OUT}/{d}', exist_ok=True)
MAT = {k: i for i, k in enumerate(['land', 'park', 'wood', 'grass', 'pitch', 'cemetery', 'golf', 'beach', 'wetland', 'rock', 'residential', 'commercial', 'industrial', 'campus', 'railyard', 'construction', 'parking', 'plaza', 'aerodrome', 'apron', 'pier', 'seawall', 'track', 'playground', 'scrub', 'reserve', 'pool', 'sidewalk', 'footpath', 'service', 'street', 'avenue', 'highway', 'runway', 'taxiway', 'rail', 'breakwater', 'water', 'deckside', 'busway', 'concourse'])}
t0 = time.time()
def log(*a): print(f'[{time.time() - t0:6.1f}]', *a, flush=True)

# ------------------------------------------------------------------ inputs
L = pickle.load(open(GEO + '/osm/layers.pkl', 'rb'))
import duckdb
con = duckdb.connect()
ov = con.execute(f"select subtype, class, name, is_salt, wkb from '{GEO}/overture/water.parquet' where subtype not in ('physical','human_made')").fetchall()
ocean = [to_local(shapely.from_wkb(bytes(r[4]))) for r in ov if r[0] == 'ocean' or (r[0] == 'lake' and r[2] == 'Lake Ontario')]
ocean = [g if g.is_valid else g.buffer(0) for g in ocean]
inland = [(g, n) for g, w, n, s, td in L['water'] if g.area > 200 and w not in ('wastewater',)]
big_ocean = shapely.union_all(ocean) if ocean else Polygon()
shapely.prepare(big_ocean)
piers = [g for g, k, fl in L['pier'] if fl != 'yes' and g.area > 20]
log('water', len(ocean), len(inland), 'piers', len(piers))

if ONLY == 'ground' and os.path.exists(f'{OUT}/height.bin.gz'):
    _h = gzip.open(f'{OUT}/height.bin.gz', 'rb').read()
    if _h[:4] == b'LBH2':
        _n = GH * GW
        _z = np.frombuffer(_h, 'u1', _n, 4).astype('i4') | (np.frombuffer(_h, 'u1', _n, 4 + _n).astype('i4') << 8)
        _d = ((_z >> 1) ^ -(_z & 1)).astype('i2').astype('i4')
        HG = (np.cumsum(np.cumsum(_d).astype('i2').astype('i4').reshape(GH, GW), axis=1).astype('i2') / Q).astype('f4')
    else:
        HG = (np.frombuffer(_h, '<i2').reshape(GH, GW) / Q).astype('f4')
else:
    dtm = np.load(GEO + '/ras/dtm10f.npy'); H10, W10 = dtm.shape; N_END = (TY1 + 1) * TILE
    T10 = Affine(10, 0, GX0, 0, -10, N_END)
    wet_geoms = [g for g in ocean + [g for g, _ in inland] if not g.is_empty]
    wet = rasterize([(g, 1) for g in wet_geoms], out_shape=dtm.shape, transform=T10, dtype='u1', all_touched=True).astype(bool) if wet_geoms else np.zeros(dtm.shape, bool)
    pier_r = rasterize([(g, 1) for g in piers], out_shape=dtm.shape, transform=T10, dtype='u1').astype(bool) if piers else np.zeros_like(wet)
    wet &= ~pier_r
    dtm[pier_r & (dtm < 2.2)] = 2.6
    if wet.any() and (~wet).any():
        idx = ndimage.distance_transform_edt(wet, return_distances=False, return_indices=True)
        land10 = dtm[idx[0], idx[1]]
    else:
        land10 = dtm.copy()
    land10 = ndimage.gaussian_filter(land10, 0.9)
    land10 = np.maximum(land10, 1.15)
    gx = GX0 + np.arange(GW) * CELL; gn = GN0 + np.arange(GH) * CELL
    HG = ndimage.map_coordinates(land10, np.meshgrid((N_END - gn) / 10 - .5, (gx - GX0) / 10 - .5, indexing='ij'), order=1, mode='nearest').astype('f4')
    HG = np.round(HG * Q) / Q
LOWG = ndimage.minimum_filter(ndimage.gaussian_filter(HG, 1), 13); LOWG = ndimage.gaussian_filter(LOWG, 4)
log('height grid', HG.shape, float(HG.min()), float(HG.max()))
def bil(G, x, n):
    fx = np.clip((np.asarray(x) - GX0) / CELL, 0, GW - 1.001); fn = np.clip((np.asarray(n) - GN0) / CELL, 0, GH - 1.001)
    i, j = fx.astype(int), fn.astype(int); a, b = fx - i, fn - j
    return (G[j, i] * (1 - a) + G[j, i + 1] * a) * (1 - b) + (G[j + 1, i] * (1 - a) + G[j + 1, i + 1] * a) * b
def height(x, n): return bil(HG, x, n)

def water_level(g):
    b = shapely.get_coordinates(g.exterior if g.geom_type == 'Polygon' else g.geoms[0].exterior); h = height(b[:, 0], b[:, 1]) if len(b) else np.array([2.])
    p10, p60 = np.percentile(h, [8, 60]); return float(p10), float(p60)
FRESH = ('Lake', 'Pond', 'Reservoir', 'Lough', 'Loch', 'Lac ', 'Lago') + tuple(BAKE.get('fresh', []))
def fresh(n): return any(k in (n or '') for k in FRESH)
W_ITEMS = []
for g, n in inland:
    for p in shapely.get_parts(g):
        lo, hi = water_level(p); tidal = False
        if not big_ocean.is_empty and lo < 2.2 and p.area > 3000 and p.distance(big_ocean) < 15:
            tidal = p.buffer(10).intersection(big_ocean).area > 20
        lvl = None if (hi - lo > 5 and p.area > 60000) else max(0.6, lo - 0.5)
        W_ITEMS.append((p, lvl, tidal and not fresh(n), n))
names_w = [w[3] for w in W_ITEMS if w[2]]; log('tidal inland polys', len(names_w), [x for x in names_w if x][:20])
wt_geo = [w[0] for w in W_ITEMS]
ocean_parts = [p for g in ocean for p in shapely.get_parts(g)]
wt_tree, oc_tree, pier_tree = STRtree(wt_geo), STRtree(ocean_parts), STRtree(piers)
area_order = ['residential', 'commercial', 'industrial', 'campus', 'aerodrome', 'railyard', 'cemetery', 'reserve', 'park', 'golf', 'wetland', 'wood', 'scrub', 'grass', 'beach', 'rock', 'construction', 'parking', 'apron', 'plaza', 'track', 'pitch', 'playground', 'pool']
AREAS = sorted([(p, c) for g, c, n, s in L['area'] for p in shapely.get_parts(g) if p.geom_type == 'Polygon' and p.area > 20], key=lambda a: (area_order.index(a[1]), -a[0].area))
ar_tree = STRtree([a[0] for a in AREAS])
log('areas', len(AREAS))

# ------------------------------------------------------------------ roads
WIDTH = {0: 3.7, 1: 3.6, 2: 3.5, 3: 3.4, 4: 3.2, 5: 3.0, 6: 2.8, 7: 3.0, 8: 2.0, 9: 2.4}
DEFL = {0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 1, 7: 2, 8: 1, 9: 1}
def lanes(s, d):
    try: return max(1, min(6, int(float(s.split(';')[0]))))
    except Exception: return d
ROADS = []
for g, c, link, br, tn, ly, name, ln, ow, svc, ref, sw, hw, ms, lit in L['road']:
    if tn: continue
    one = ow in ('yes', '1', '-1')
    d = 1 if link else (DEFL[c] if (not one or c in (0,)) else max(1, DEFL[c] - (1 if c > 3 else 0)))
    n = lanes(ln, d); w = n * WIDTH[c]
    if c == 5: w = max(w, 4.8 if one else 6.4); w += 1.4 if not one else 1.8
    if c in (2, 3, 4) and not link: w += 1.4
    if c == 0 or c == 1: w += 2.0
    if c == 6: w = 3.0 if svc in ('driveway', 'parking_aisle', 'alley', 'drive-through') else 4.2
    if c == 8: w = 2.4 if hw in ('cycleway',) else 1.8
    if c == 7: w = 5.0
    mat = {0: 'highway', 1: 'highway', 2: 'avenue', 3: 'avenue', 4: 'street', 5: 'street', 6: 'service', 7: 'plaza', 8: 'footpath', 9: 'footpath'}[c]
    if hw == 'busway': mat = 'busway'
    try: lyr = int(float(ly))
    except Exception: lyr = 0
    if hw == 'footway' and g.length < 4: continue
    ROADS.append((g, c, MAT[mat], w, br, lyr, one, n, name, link, lit))
rd_tree = STRtree([r[0] for r in ROADS])
RAILS = [(g, k, br, tn, n, s) for g, k, br, tn, ly, n, s, u in L['rail'] if not tn]
rl_tree = STRtree([r[0] for r in RAILS])
RUN = [(g, k, (float(w) if w.replace('.', '').isdigit() else (45 if k == 'runway' else 22))) for g, k, r, w in L['runway']]
rn_tree = STRtree([r[0] for r in RUN])
log('roads', len(ROADS), 'rails', len(RAILS), 'runways', len(RUN))

def _bridge_clearance(tag, item):
    if tag == 't':
        return 4.2
    cl, lyr = item[1], max(1, item[5])
    return min(9.0, max(5.2, lyr * 4.5)) if cl <= 1 else min(6.0, max(3.6, lyr * 3.0))

_BR_ITEMS = []
for i, r in enumerate(ROADS):
    if r[4]:
        _BR_ITEMS.append(('r', i, r[0], _bridge_clearance('r', r)))
for i, r in enumerate(RAILS):
    if r[2]:
        _BR_ITEMS.append(('t', i, r[0], _bridge_clearance('t', r)))

_EP_GRID = collections.defaultdict(list)
_BR_EPS = {}
for tag, i, g, H in _BR_ITEMS:
    coords = shapely.get_coordinates(g)[:, :2]
    if len(coords) < 2:
        continue
    e0, e1 = coords[0], coords[-1]
    _BR_EPS[(tag, i)] = (e0, e1, H)
    for ep in (e0, e1):
        _EP_GRID[(int(round(ep[0] / 2.5)), int(round(ep[1] / 2.5)))].append((tag, i, ep, H))

def _endpoint_profile(tag, i, ep, H):
    cx, cy = int(round(ep[0] / 2.5)), int(round(ep[1] / 2.5))
    cluster = []
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for ot, oi, oep, oH in _EP_GRID.get((cx + dx, cy + dy), ()):
                if math.hypot(oep[0] - ep[0], oep[1] - ep[1]) <= 3.0:
                    cluster.append((ot, oi, oep, oH))
    connected = any((ot, oi) != (tag, i) for ot, oi, _, _ in cluster)
    if connected:
        deck_z = float(np.mean([float(height(oep[0], oep[1])) + oH for _, _, oep, oH in cluster]))
        return True, deck_z
    return False, float(height(ep[0], ep[1])) + 0.05

PROF = {}
for tag, i, g, H in _BR_ITEMS:
    if (tag, i) not in _BR_EPS:
        continue
    e0, e1, _ = _BR_EPS[(tag, i)]
    ll = g.length
    m = max(2, int(math.ceil(ll / 8)) + 1)
    s = np.linspace(0, ll, m)
    p = shapely.get_coordinates(shapely.line_interpolate_point(g, s))[:, :2]
    base_z = height(p[:, 0], p[:, 1])
    z = base_z + H
    conn0, z0_pin = _endpoint_profile(tag, i, e0, H)
    conn1, z1_pin = _endpoint_profile(tag, i, e1, H)
    ramp = min(ll * 0.4, 38.0)
    if ramp > 0.1:
        if not conn0:
            t0_r = np.clip(s / ramp, 0.0, 1.0)
            b0 = t0_r * t0_r * (3.0 - 2.0 * t0_r)
            z = z0_pin * (1.0 - b0) + z * b0
        if not conn1:
            t1_r = np.clip((ll - s) / ramp, 0.0, 1.0)
            b1 = t1_r * t1_r * (3.0 - 2.0 * t1_r)
            z = z1_pin * (1.0 - b1) + z * b1
    z[0], z[-1] = z0_pin, z1_pin
    for _ in range(2):
        if len(z) > 2:
            z[1:-1] = 0.25 * z[:-2] + 0.5 * z[1:-1] + 0.25 * z[2:]
    z[0], z[-1] = z0_pin, z1_pin
    PROF[(tag, i)] = [s, p, z, shapely.LineString(p)]
log('bridges', sum(1 for k in PROF if k[0] == 'r'), sum(1 for k in PROF if k[0] == 't'))

# ------------------------------------------------------------------ mesh helpers
class Mesh:
    def __init__(s): s.v = []; s.a = []; s.i = []; s.n = 0
    def add(s, xyz, attr, idx):
        s.v.append(xyz); s.a.append(attr); s.i.append(np.asarray(idx, 'i8').reshape(-1) + s.n); s.n += len(xyz)
    def arrays(s, ox, on):
        if not s.n: return None
        v = np.concatenate(s.v); a = np.concatenate(s.a); i = np.concatenate(s.i).astype('u4')
        p = np.empty((len(v), 4), 'i2'); p[:, 0] = np.clip(np.round((v[:, 0] - ox) * Q), -32767, 32767); p[:, 1] = np.clip(np.round(v[:, 2] * Q), -32767, 32767)
        p[:, 2] = np.clip(np.round(-(v[:, 1] - on) * Q), -32767, 32767); p[:, 3] = np.clip(v[:, 3], -32767, 32767)
        return p, a.astype('u1'), i
def write(path, head, secs):
    body = b''; tab = {}
    for k, a in secs.items():
        if a is None: continue
        b = np.ascontiguousarray(a).tobytes(); tab[k] = [len(body), a.size, a.dtype.str[1:], int(a.shape[-1]) if a.ndim > 1 else 1]; body += b + b'\0' * (-len(b) % 4)
    h = json.dumps({**head, 's': tab}, separators=(',', ':'), ensure_ascii=True).encode(); h += b' ' * (-len(h) % 4)
    d = struct.pack('<4sI', b'LBT1', len(h)) + h + body
    with open(path + '.gz', 'wb') as f: f.write(gzip.compress(d, 6))
def secs(prefix, mesh, ox, on):
    r = mesh.arrays(ox, on)
    if r is None: return {}
    p, a, i = r
    if len(p) < 65536: i = i.astype('u2')
    return {prefix + 'p': p, prefix + 'a': a, prefix + 'i': i}
def tri_poly(p):
    ext = np.asarray(p.exterior.coords)[:-1, :2]; rings = [ext] + [np.asarray(r.coords)[:-1, :2] for r in p.interiors]
    v = np.concatenate(rings); e = np.cumsum([len(r) for r in rings]).astype('u4')
    return v, earcut.triangulate_float64(v, e).reshape(-1, 3)
def polys(g):
    if g is None or g.is_empty: return
    for p in shapely.get_parts(g):
        if p.geom_type == 'Polygon' and p.area > 0.05: yield p
        elif p.geom_type == 'GeometryCollection': yield from polys(p)
def grid_cells(x0, n0, size, k):
    s = size / k; i, j = np.meshgrid(np.arange(k), np.arange(k)); i, j = i.ravel(), j.ravel()
    return shapely.box(x0 + i * s, n0 + j * s, x0 + (i + 1) * s, n0 + (j + 1) * s)
def drape(mesh, g, cells, ctree, mat, hf, rnd=0):
    for p in polys(g):
        hit = ctree.query(p, predicate='intersects')
        if not len(hit): continue
        shapely.prepare(p)
        full = shapely.contains_properly(p, cells[hit])
        for c in hit[full]:
            v = shapely.get_coordinates(cells[c])[:4]; z = hf(v[:, 0], v[:, 1])
            mesh.add(np.column_stack([v, z, np.zeros(4)]), np.tile([mat, 128, 0, rnd], (4, 1)), [0, 1, 2, 0, 2, 3])
        for q in shapely.intersection(p, cells[hit[~full]]):
            for r in polys(q):
                try: v, t = tri_poly(r)
                except Exception: continue
                if not len(t): continue
                A = v[t]; cr = (A[:, 1, 0] - A[:, 0, 0]) * (A[:, 2, 1] - A[:, 0, 1]) - (A[:, 1, 1] - A[:, 0, 1]) * (A[:, 2, 0] - A[:, 0, 0])
                t = np.where((cr < 0)[:, None], t[:, ::-1], t)
                mesh.add(np.column_stack([v, hf(v[:, 0], v[:, 1]), np.zeros(len(v))]), np.tile([mat, 128, 0, rnd], (len(v), 1)), t)
def densify(c, step):
    d = np.hypot(*np.diff(c, axis=0).T); n = np.maximum(1, np.ceil(d / step).astype(int)); out = [c[0]]
    for k in range(len(d)):
        for j in range(1, n[k] + 1): out.append(c[k] + (c[k + 1] - c[k]) * (j / n[k]))
    return np.asarray(out)
def ribbon(mesh, c, w, mat, z, info=0, cap=True, along0=0.0, skirt=0.0, skmat=None, hf=None, lift=0.0, cap_start=True, cap_end=True):
    if len(c) < 2: return
    d = np.diff(c, axis=0); ln = np.hypot(d[:, 0], d[:, 1])
    ok = ln > (0.35 if len(c) > 2 else 0.02)
    if not ok.all():
        keep = np.concatenate([[True], ok[:-1], [True]]) if len(c) > 2 else np.concatenate([[True], ok])
        c, z = c[keep], z[keep]
        if len(c) < 2: return
        d = np.diff(c, axis=0); ln = np.hypot(d[:, 0], d[:, 1])
        ok2 = ln > 0.02
        if not ok2.all():
            keep2 = np.concatenate([[True], ok2]); c, z = c[keep2], z[keep2]
            if len(c) < 2: return
            d = np.diff(c, axis=0); ln = np.hypot(d[:, 0], d[:, 1])
    u = d / ln[:, None]; nrm = np.column_stack([-u[:, 1], u[:, 0]]); a = np.vstack([nrm[:1], nrm]); b = np.vstack([nrm, nrm[-1:]])
    m = a + b; ml = np.hypot(m[:, 0], m[:, 1]); m = np.where(ml[:, None] < 0.3, b, m / np.maximum(ml, 1e-6)[:, None])
    k = np.clip(1 / np.maximum((m * b).sum(1), 0.55), 1, 1.45)[:, None]; hw = w / 2
    l, r = c + m * hw * k, c - m * hw * k; s = along0 + np.concatenate([[0], np.cumsum(ln)]); sv = np.mod(s, 8000) * 4
    if s[-1] - s[0] < 8000 and sv[-1] < sv[0]: sv = s * 4 - (s[0] // 8000) * 32000
    N = len(c); w8 = min(255, int(round(w * 4)))
    if hf is not None and not skirt:
        zl = hf(l[:, 0], l[:, 1]) + lift
        zr = hf(r[:, 0], r[:, 1]) + lift
    else:
        zl = zr = z
    v = np.empty((2 * N, 4)); v[0::2, :2] = l; v[1::2, :2] = r; v[0::2, 2] = zl; v[1::2, 2] = zr; v[0::2, 3] = v[1::2, 3] = sv
    at = np.empty((2 * N, 4)); at[:] = [mat, 0, w8, info]; at[0::2, 1] = 0; at[1::2, 1] = 255
    i = np.arange(N - 1) * 2; idx = np.column_stack([i + 1, i + 3, i, i, i + 3, i + 2])
    mesh.add(v, at, idx)
    if cap:
        for e, sg, do_cap in ((0, -1, cap_start), (N - 1, 1, cap_end)):
            if not do_cap: continue
            dirv = u[0 if e == 0 else -1] * sg; nv = np.array([-dirv[1], dirv[0]]); th = np.linspace(0, math.pi, 5)
            pts = c[e] + hw * (np.outer(np.cos(th), nv) * -1 + np.outer(np.sin(th), dirv))
            cz = (hf(pts[:, 0], pts[:, 1]) + lift) if (hf is not None and not skirt) else np.full(5, z[e])
            V = np.column_stack([pts, cz, np.full(5, sv[e])])
            ac = np.tile([mat, 128, w8, info], (5, 1)); ac[:, 1] = np.clip(127.5 - 127.5 * np.cos(th) * 1, 0, 255)
            mesh.add(V, ac, [0, 1, 2, 0, 2, 3, 0, 3, 4])
    if skirt:
        for side, sg in ((l, 1), (r, -1)):
            V = np.empty((2 * N, 4)); V[0::2, :2] = V[1::2, :2] = side; V[0::2, 2] = z + (0.75 if skmat is not None else 0); V[1::2, 2] = z - skirt; V[:, 3] = 0
            A = np.tile([skmat if skmat is not None else MAT['deckside'], 128, 0, 0], (2 * N, 1)); j = np.arange(N - 1) * 2
            I = np.column_stack([j, j + 1, j + 2, j + 1, j + 3, j + 2]) if sg > 0 else np.column_stack([j, j + 2, j + 1, j + 1, j + 2, j + 3]); mesh.add(V, A, I)
        V = np.empty((2 * N, 4)); V[0::2, :2] = l; V[1::2, :2] = r; V[0::2, 2] = V[1::2, 2] = z - skirt; V[:, 3] = 0
        mesh.add(V, np.tile([MAT['deckside'], 128, 0, 0], (2 * N, 1)), np.column_stack([i, i + 3, i + 1, i, i + 2, i + 3]))
def clip_lines(g, bx):
    r = shapely.intersection(g, bx)
    for p in shapely.get_parts(r):
        if p.geom_type == 'LineString' and p.length > 0.1: yield p
        elif p.geom_type in ('MultiLineString', 'GeometryCollection'): yield from clip_lines(p, bx)
def land_water(bx, simp=0):
    oc = shapely.union_all([shapely.intersection(ocean_parts[k], bx) for k in oc_tree.query(bx, predicate='intersects')] or [Polygon()])
    wt, tid = [], []
    for k in wt_tree.query(bx, predicate='intersects'):
        q = shapely.intersection(wt_geo[k], bx)
        if q.is_empty: continue
        (tid if W_ITEMS[k][2] else wt).append((q, k))
    oc = shapely.union_all([oc] + [q for q, _ in tid]); inl = shapely.union_all([q for q, _ in wt] or [Polygon()])
    pr = shapely.union_all([shapely.intersection(piers[k], bx) for k in pier_tree.query(bx, predicate='intersects')] or [Polygon()])
    if simp: oc, inl = oc.simplify(simp), inl.simplify(simp); oc = oc if oc.is_valid else oc.buffer(0); inl = inl if inl.is_valid else inl.buffer(0)
    land = bx.difference(oc).difference(inl)
    return land, oc, inl, wt, pr
def skirt_edges(mesh, g, bx, hf, depth, mat):
    x0, n0, x1, n1 = bx.bounds
    for p in polys(g):
        for r in [p.exterior] + list(p.interiors):
            c = np.asarray(shapely.geometry.polygon.orient(Polygon(r)).exterior.coords)[:, :2]
            if r is not p.exterior: c = c[::-1]
            m = (c[1:] + c[:-1]) / 2; e = 0.02
            on = (abs(m[:, 0] - x0) < e) | (abs(m[:, 0] - x1) < e) | (abs(m[:, 1] - n0) < e) | (abs(m[:, 1] - n1) < e)
            k = np.where(~on)[0]
            if not len(k): continue
            a, b = c[k], c[k + 1]; za, zb = hf(a[:, 0], a[:, 1]), hf(b[:, 0], b[:, 1]); n = len(k); V = np.empty((4 * n, 4)); V[:, 3] = 0
            V[0::4] = np.column_stack([a, za, 0 * za]); V[1::4] = np.column_stack([b, zb, 0 * zb]); V[2::4] = np.column_stack([a, za - depth, 0 * za]); V[3::4] = np.column_stack([b, zb - depth, 0 * zb])
            o = np.arange(n) * 4; mesh.add(V, np.tile([mat, 128, 0, 0], (4 * n, 1)), np.column_stack([o, o + 2, o + 1, o + 1, o + 2, o + 3]))

def ground_tile(tx, ty):
    x0, n0 = tx * TILE, ty * TILE; bx = box(x0, n0, x0 + TILE, n0 + TILE)
    if not bx.intersects(LIMIT): return None
    land, oc, inl, wt, pr = land_water(bx)
    hasland = not land.is_empty and land.area > 1 or pr.area > 1
    if not hasland and inl.area < 1: return None
    cells = grid_cells(x0, n0, TILE, 32); ct = STRtree(cells)
    base, ov_, st, wa = Mesh(), Mesh(), Mesh(), Mesh()
    drape(base, land, cells, ct, MAT['land'], height)
    skirt_edges(base, land, bx, height, 7, MAT['seawall'])
    po = pr.difference(land).buffer(0)
    pz = lambda x, n: np.maximum(height(x, n), 2.5)
    if not po.is_empty: drape(base, po, cells, ct, MAT['pier'], pz); skirt_edges(base, po, bx, pz, 1.6, MAT['pier'])
    for q, k in wt:
        lvl = W_ITEMS[k][1]; hf = (lambda x, n, l=lvl: np.full(np.shape(x), l)) if lvl is not None else (lambda x, n: np.maximum(bil(LOWG, x, n) - 0.4, 0.75))
        drape(wa, q.buffer(0), cells, ct, MAT['water'], hf)
    seen_land = land if land.area < TILE * TILE - 1 else None
    byc = collections.defaultdict(list)
    for k in ar_tree.query(bx, predicate='intersects'): byc[AREAS[k][1]].append(k)
    for c in area_order:
        for k in sorted(byc.get(c, [])):
            q = shapely.intersection(AREAS[k][0], bx)
            if seen_land is not None and not q.is_empty: q = shapely.intersection(q, seen_land)
            drape(ov_, q, cells, ct, MAT[c], height, rnd=k % 256)
    rk = [k for k in rd_tree.query(bx.buffer(20), predicate='intersects')]
    surf = sorted([k for k in rk if not ROADS[k][4]], key=lambda k: (-ROADS[k][1], k))
    def on_edge(pt):
        return (abs(pt[0] - x0) < 0.05 or abs(pt[0] - (x0 + TILE)) < 0.05 or
                abs(pt[1] - n0) < 0.05 or abs(pt[1] - (n0 + TILE)) < 0.05)
    def pieces(k):
        g = ROADS[k][0]
        for p in clip_lines(g, bx.buffer(0.01)):
            c = densify(shapely.get_coordinates(p)[:, :2], 8); s0 = float(shapely.line_locate_point(g, shapely.points(c[0]))); yield c, s0, not on_edge(c[0]), not on_edge(c[-1])
    P = {k: list(pieces(k)) for k in surf}
    for k in surf:
        _, cl, mat, w, _, _, one, nl, _, link, _ = ROADS[k]
        if cl in (2, 3, 4, 5) and not link:
            for c, s0, cs, ce in P[k]: ribbon(ov_, c, w + (3.6 if cl < 5 else 2.6), MAT['sidewalk'], height(c[:, 0], c[:, 1]) + 0.02, hf=height, lift=0.02, cap_start=cs, cap_end=ce)
    for k in surf:
        _, cl, mat, w, _, _, one, nl, _, link, _ = ROADS[k]; info = min(nl, 15) | (16 if one else 0) | (32 if link else 0)
        for c, s0, cs, ce in P[k]: ribbon(ov_, c, w, mat, height(c[:, 0], c[:, 1]) + 0.05, info, along0=s0, hf=height, lift=0.05, cap_start=cs, cap_end=ce)
    for k in rn_tree.query(bx.buffer(40), predicate='intersects'):
        g, kd, w = RUN[k]
        if kd == 'taxiway':
            for p in clip_lines(g, bx): c = densify(shapely.get_coordinates(p)[:, :2], 8); ribbon(ov_, c, w, MAT['taxiway'], height(c[:, 0], c[:, 1]) + 0.04, hf=height, lift=0.04)
    for k in rn_tree.query(bx.buffer(40), predicate='intersects'):
        g, kd, w = RUN[k]
        if kd == 'runway':
            for p in clip_lines(g, bx): c = densify(shapely.get_coordinates(p)[:, :2], 8); ribbon(ov_, c, max(w, 30), MAT['runway'], height(c[:, 0], c[:, 1]) + 0.04, 0, cap=False, along0=float(shapely.line_locate_point(g, shapely.points(c[0]))), hf=height, lift=0.04)
    for k in rl_tree.query(bx, predicate='intersects'):
        g, kd, br, tn, nm, sv = RAILS[k]
        if br: continue
        for p in clip_lines(g, bx): c = densify(shapely.get_coordinates(p)[:, :2], 8); ribbon(ov_, c, 3.0, MAT['rail'], height(c[:, 0], c[:, 1]) + 0.08, 1 if kd in ('light_rail', 'tram') else 0, cap=False, along0=float(shapely.line_locate_point(g, shapely.points(c[0]))), hf=height, lift=0.08)
    for tag, arr, tree in (('r', ROADS, rd_tree), ('t', RAILS, rl_tree)):
        for k in tree.query(bx, predicate='intersects'):
            if (tag, k) not in PROF: continue
            s, p, z, g_br = PROF[(tag, k)]
            if tag == 'r': w, mat, info = ROADS[k][3], ROADS[k][2], min(ROADS[k][7], 15) | (16 if ROADS[k][6] else 0); cl = ROADS[k][1]
            else: w, mat, info, cl = 3.6, MAT['rail'], 0, 2
            sw_ = cl in (2, 3, 4, 5) and tag == 'r'
            for cp in clip_lines(g_br, bx.buffer(0.01)):
                pc = densify(shapely.get_coordinates(cp)[:, :2], 8)
                ds = [float(shapely.line_locate_point(g_br, shapely.points(q))) for q in pc]
                pz = np.interp(ds, s, z)
                ribbon(st, pc, w + (2.4 if sw_ else 0.8), MAT['sidewalk'] if sw_ else MAT['deckside'], pz - 0.06, cap=False, skirt=1.2 if cl < 6 else 0.5, skmat=MAT['deckside'] if cl < 6 else None)
                ribbon(st, pc, w, mat, pz + 0.05, info, cap=False)
    S_ = {**secs('b', base, x0 + 500, n0 + 500), **secs('o', ov_, x0 + 500, n0 + 500), **secs('s', st, x0 + 500, n0 + 500), **secs('w', wa, x0 + 500, n0 + 500)}
    if not S_: return None
    write(f'{OUT}/g/{tx}_{ty}.bin', {}, S_)
    return (tx, ty, base.n, ov_.n, st.n)

def far_tile(tx, ty):
    SZ = 4000; x0, n0 = tx * SZ, ty * SZ; bx = box(x0, n0, x0 + SZ, n0 + SZ)
    if not bx.intersects(LIMIT): return None
    bx = bx.intersection(LIMIT)
    land, oc, inl, wt, pr = land_water(bx, 6)
    if land.is_empty and inl.is_empty: return None
    cells = grid_cells(x0, n0, SZ, 32); ct = STRtree(cells); base, ov_, wa = Mesh(), Mesh(), Mesh()
    drape(base, land, cells, ct, MAT['land'], height); skirt_edges(base, land, bx, height, 7, MAT['seawall'])
    for q, k in wt:
        if q.area < 3000: continue
        lvl = W_ITEMS[k][1]; hf = (lambda x, n, l=lvl: np.full(np.shape(x), l)) if lvl is not None else (lambda x, n: np.maximum(bil(LOWG, x, n) - 0.4, 0.75))
        drape(wa, q.simplify(5).buffer(0), cells, ct, MAT['water'], hf)
    byc = collections.defaultdict(list)
    for k in ar_tree.query(bx, predicate='intersects'):
        if AREAS[k][0].area > 4000 and AREAS[k][1] not in ('parking', 'pitch', 'track', 'playground', 'pool') or AREAS[k][0].area > 15000: byc[AREAS[k][1]].append(k)
    for c in area_order:
        for k in byc.get(c, []):
            g = AREAS[k][0].simplify(8); q = shapely.intersection(g if g.is_valid else g.buffer(0), bx); q = shapely.intersection(q, land); drape(ov_, q, cells, ct, MAT[c], height, rnd=k % 256)
    for k in sorted(rd_tree.query(bx, predicate='intersects'), key=lambda k: -ROADS[k][1]):
        g, cl, mat, w, br, ly, one, nl, _, link, _ = ROADS[k]
        if cl > 4: continue
        for p in clip_lines(g.simplify(4), bx):
            c = densify(shapely.get_coordinates(p)[:, :2], 125); z = height(c[:, 0], c[:, 1])
            if ('r', k) in PROF: s, pp, zz, _ = PROF[('r', k)]; z = np.maximum(z, np.interp([shapely.line_locate_point(g, shapely.points(q)) for q in c], s, zz))
            ribbon(ov_, c, w + (2.5 if cl < 4 else 1.0), mat, z, min(nl, 15) | (16 if one else 0), cap=False)
    for k in rl_tree.query(bx, predicate='intersects'):
        if RAILS[k][0].length < 40 or RAILS[k][5]: continue
        for p in clip_lines(RAILS[k][0].simplify(4), bx): c = densify(shapely.get_coordinates(p)[:, :2], 125); ribbon(ov_, c, 4, MAT['rail'], height(c[:, 0], c[:, 1]), 0, cap=False)
    for k in rn_tree.query(bx, predicate='intersects'):
        g, kd, w = RUN[k]
        for p in clip_lines(g, bx): c = densify(shapely.get_coordinates(p)[:, :2], 24 if False else 125); ribbon(ov_, c, w, MAT[kd], height(c[:, 0], c[:, 1]), 0, cap=False)
    S_ = {**secs('b', base, x0 + 2000, n0 + 2000), **secs('o', ov_, x0 + 2000, n0 + 2000), **secs('w', wa, x0 + 2000, n0 + 2000)}
    if not S_: return None
    write(f'{OUT}/f/{tx}_{ty}.bin', {}, S_)
    return (tx, ty, base.n, ov_.n)

# ------------------------------------------------------------------ buildings, massing 2026, OSM 3D parts & CN Tower
LIMIT = box(X0, N0, X1, N1)
STY = {k: i for i, k in enumerate(['wood', 'brick', 'brownstone', 'stone', 'concrete', 'glass', 'industrial', 'civic', 'structure', 'modern'])}
areas_path = os.path.join(CITY_DIR, 'areas.geojson')
HOODS = []
if os.path.exists(areas_path):
    for f in json.load(open(areas_path, encoding='utf8'))['features']:
        g = to_local(shapely.geometry.shape(f['geometry'])); g = g if g.is_valid else g.buffer(0)
        HOODS.append((f['properties'].get('name') or '?', g))
else:
    HOODS.append((CITY['name'], shapely.Point(0, 0).buffer(2500)))
HTREE = STRtree([g for _, g in HOODS])
TOWNS = set(BAKE.get('dense') or [n for n, _ in HOODS])

def parse_num(s):
    m = re.search(r'[\d.]+', str(s or ''))
    return float(m.group(0)) if m else None

# Exact CN Tower anchor (exclude Overture/OSM boxes within 34 m so parametric 553.3 m CN Tower renders cleanly)
CN_X, CN_N = (float(v) for v in fwd(-79.387057, 43.642566))
CN_TX, CN_TY = int(math.floor(CN_X / TILE)), int(math.floor(CN_N / TILE))

OB = []
OTREE = None
PARTS = []
PTREE = None
MASS_H = np.zeros(0, 'f4')
MTREE = None
EXTRA_MASS = []
rows = []
bg = np.array([], dtype=object)
cent = np.zeros((0, 2))
BYT = collections.defaultdict(list)
BAREA = np.zeros(0)
EXTRA_BYT = collections.defaultdict(list)
def merc_to_local(mx, my):
    lon = np.asarray(mx) * (180.0 / 20037508.34)
    lat = (2.0 * np.arctan(np.exp(np.asarray(my) * (math.pi / 20037508.34))) - math.pi / 2.0) * (180.0 / math.pi)
    return fwd(lon, lat)

if ONLY != 'ground':
    # OSM buildings lookup
    for g, btype, nm, ht, lv, rs in L.get('osm_building', []):
        h = parse_num(ht)
        fl = parse_num(lv)
        if h is None and fl: h = fl * 3.2 + 1.2
        OB.append((g, g.representative_point(), btype or '', nm or '', h, fl, rs or ''))
    OTREE = STRtree([x[1] for x in OB]) if OB else None

    # OSM 3D building:parts
    for g, tags in L.get('part', []):
        if tags.get('building:part') in ('no', 'steps'): continue
        h = parse_num(tags.get('height'))
        fl = parse_num(tags.get('building:levels'))
        if h is None and fl: h = fl * 3.3 + 1.0
        if not h or h < 1.5 or h > 600: continue
        mh = parse_num(tags.get('min_height'))
        mfl = parse_num(tags.get('building:min_level'))
        if mh is None and mfl: mh = mfl * 3.3
        mh = float(np.clip(mh or 0.0, 0.0, h - 0.5))
        rh = parse_num(tags.get('roof:height')) or 0.0
        rs = (tags.get('roof:shape') or '').lower()
        rd = parse_num(tags.get('roof:direction')) or 0.0
        mat = (tags.get('building:material') or '').lower()
        col = (tags.get('building:colour') or '').lower()
        for p in polys(g):
            pt = p.representative_point()
            if math.hypot(pt.x - CN_X, pt.y - CN_N) < 36.0: continue
            PARTS.append((p, pt, float(h), float(mh), float(rh), rs, float(rd), mat, col))
    PTREE = STRtree([x[1] for x in PARTS]) if PARTS else None

    # City of Toronto 2026 3D Massing heights (EPSG:3857 -> local)
    mass_pq = os.path.join(GEO, 'misc', 'massing_2026.parquet')
    if os.path.exists(mass_pq):
        mr = con.execute(f"select height, mx, my, wkb, max_area from '{mass_pq}'").fetchall()
        if mr:
            m_h = np.array([r[0] for r in mr], 'f4')
            m_mx = np.array([r[1] for r in mr], 'f8')
            m_my = np.array([r[2] for r in mr], 'f8')
            m_x, m_n = merc_to_local(m_mx, m_my)
            in_f = (m_x >= X0 - 50) & (m_x <= X1 + 50) & (m_n >= N0 - 50) & (m_n <= N1 + 50)
            idx_f = np.where(in_f)[0]
            MASS_H = m_h[idx_f]
            m_x_f, m_n_f = m_x[idx_f], m_n[idx_f]
            MTREE = STRtree(shapely.points(m_x_f, m_n_f))
            EXTRA_MASS = [(int(i), float(m_x_f[j]), float(m_n_f[j]), float(MASS_H[j]), float(mr[int(i)][4]), mr[int(i)][3]) for j, i in enumerate(idx_f) if mr[int(i)][4] > 50 and MASS_H[j] > 16]
            log('massing 2026 loaded', len(MASS_H), 'tall extras candidates', len(EXTRA_MASS))

    rows = con.execute(f"select height, num_floors, min_height, roof_shape, subtype, class, has_parts, name, wkb from '{GEO}/overture/building.parquet'").fetchall()
    bg = shapely.from_wkb([bytes(r[8]) for r in rows]) if rows else np.array([], dtype=object)
    if len(bg):
        bg = shapely.transform(bg, lambda c: np.column_stack(fwd(c[:, 0], c[:, 1])))
    cent = shapely.get_coordinates(shapely.centroid(bg)) if len(bg) else np.zeros((0, 2))
    bt = np.floor(cent / TILE).astype(int) if len(bg) else np.zeros((0, 2), int)
    for k, (a, b) in enumerate(bt): BYT[(int(a), int(b))].append(k)
    BAREA = shapely.area(bg) if len(bg) else np.zeros(0)

    # Add 2026 Massing tall buildings missing from Overture
    if EXTRA_MASS and len(cent):
        ov_pt_tree = STRtree(shapely.points(cent[:, 0], cent[:, 1]))
        for orig_i, mx_, mn_, mh_, ma_, mwkb in EXTRA_MASS:
            if math.hypot(mx_ - CN_X, mn_ - CN_N) < 36.0: continue
            if len(ov_pt_tree.query(shapely.Point(mx_, mn_).buffer(18.0), predicate='intersects')): continue
            g = shapely.from_wkb(bytes(mwkb))
            g = shapely.transform(g, lambda c: np.column_stack(merc_to_local(c[:, 0], c[:, 1])))
            if not g.is_valid: g = g.buffer(0)
            if g.is_empty or g.area < 40: continue
            tx_, ty_ = int(math.floor(mx_ / TILE)), int(math.floor(mn_ / TILE))
            EXTRA_BYT[(tx_, ty_)].append((g, mx_, mn_, mh_))
    log('overture buildings', len(rows), 'osm buildings', len(OB), 'osm parts', len(PARTS), 'massing extras', sum(len(v) for v in EXTRA_BYT.values()))

def hood_at(x, n):
    r = HTREE.query(shapely.points(x, n), predicate='within'); return HOODS[r[0]][0] if len(r) else ''

def style(hood, h, area, cls, sub, rnd):
    if cls in ('industrial', 'warehouse', 'factory', 'hangar', 'farm_auxiliary', 'barn', 'cowshed', 'shed') or sub == 'industrial' or sub == 'agricultural': return 'industrial'
    if cls in ('church', 'cathedral', 'chapel', 'abbey', 'castle', 'civic', 'government', 'library', 'museum', 'courthouse', 'university', 'college', 'school', 'hospital', 'public', 'train_station') or sub in ('civic', 'religious', 'education', 'medical'):
        return 'stone' if cls in ('church', 'cathedral', 'chapel', 'abbey', 'castle', 'courthouse', 'museum') else ('modern' if h > 16 and rnd < .4 else 'civic')
    if h > 60: return 'glass' if rnd < .65 else ('modern' if rnd < .88 else 'stone')
    if h > 22: return 'modern' if rnd < .5 else ('glass' if rnd < .8 else 'stone')
    if hood in TOWNS:
        if area > 1200 and h < 13: return 'industrial' if rnd < .4 else 'modern'
        if h > 11: return 'stone' if rnd < .45 else ('brick' if rnd < .75 else 'modern')
        return 'wood' if rnd < .55 else ('stone' if rnd < .82 else 'brick')
    if area > 900 and h < 11: return 'industrial' if rnd < .7 else 'concrete'
    if h < 12 and area < 450: return 'wood' if rnd < .88 else 'stone'
    return 'stone' if rnd < .5 else ('modern' if rnd < .8 else 'brick')

def part_style(mat, col, default_sty, default_tint):
    if mat == 'glass' or col in ('blue', 'darkblue', 'teal', 'cyan'): return 'glass', (2 if col in ('black', 'darkblue', 'darkgray', 'darkgrey') else 0)
    if mat in ('brick',): return 'brick', 0
    if mat in ('stone', 'limestone', 'granite', 'sandstone'): return 'stone', 0
    if mat == 'concrete': return 'concrete', (9 if col in ('white', 'lightgrey', 'lightgray') else 0)
    if mat in ('metal', 'steel') or col in ('white', 'silver', 'lightgrey'): return 'structure', (9 if col == 'white' else 0)
    if mat == 'wood': return 'wood', 0
    return default_sty, default_tint

LANDMARKS = [(re.compile(p, re.I), sty, tint) for p, sty, tint in BAKE.get('landmarks', [])]
def landmark(nm):
    for rx, sty, tint in LANDMARKS:
        if rx.search(nm or ''): return sty, tint
    return None

def rnd01(x, n): return (math.sin(x * 12.9898 + n * 78.233) * 43758.5453) % 1.0
class BMesh:
    def __init__(s): s.p = []; s.a = []; s.i = []; s.n = 0
    def add(s, v, base, sty, rnd, idx, top, ox, on, tint=0):
        q = np.empty((len(v), 4), 'i2'); q[:, 0] = np.clip(np.round((v[:, 0] - ox) * Q), -32767, 32767); q[:, 1] = np.clip(np.round(v[:, 2] * Q), -32767, 32767)
        q[:, 2] = np.clip(np.round(-(v[:, 1] - on) * Q), -32767, 32767); q[:, 3] = np.clip(np.round((v[:, 2] - base) * 8), -32767, 32767)
        a = np.tile(np.array([sty, int(rnd * 255), min(255, int(round(top - base))), tint], 'u1'), (len(v), 1))
        s.p.append(q); s.a.append(a); s.i.append(np.asarray(idx, 'i8').reshape(-1) + s.n); s.n += len(v)
    def secs(s, pre=''):
        if not s.n: return {}
        i = np.concatenate(s.i).astype('u4'); i = i.astype('u2') if s.n < 65536 else i
        return {pre + 'p': np.concatenate(s.p), pre + 'a': np.concatenate(s.a), pre + 'i': i}

def extrude(p, z0, z1, below=4.0):
    ext = [np.asarray(shapely.geometry.polygon.orient(p).exterior.coords)[:-1, :2]] + [np.asarray(r.coords)[:-1, :2] for r in shapely.geometry.polygon.orient(p).interiors]
    V, I, n = [], [], 0
    for r in ext:
        k = len(r); V.append(np.column_stack([r, np.full(k, z0 - below)])); V.append(np.column_stack([r, np.full(k, z1)])); j = (np.arange(k) + 1) % k; a = np.arange(k)
        I.append(np.column_stack([n + a, n + j, n + k + a, n + j, n + k + j, n + k + a])); n += 2 * k
    v = np.concatenate(ext); t = earcut.triangulate_float64(v, np.cumsum([len(r) for r in ext]).astype('u4')).reshape(-1, 3)
    if len(t):
        A = v[t]; cr = (A[:, 1, 0] - A[:, 0, 0]) * (A[:, 2, 1] - A[:, 0, 1]) - (A[:, 1, 1] - A[:, 0, 1]) * (A[:, 2, 0] - A[:, 0, 0]); t = np.where((cr < 0)[:, None], t[:, ::-1], t)
        V.append(np.column_stack([v, np.full(len(v), z1)])); I.append(t + n)
    return np.concatenate(V), np.concatenate([x.reshape(-1) for x in I])

def dome_mesh(p, z_eave, z_top, rings=5):
    r = np.asarray(shapely.geometry.polygon.orient(p).exterior.coords)[:-1, :2]
    k = len(r)
    if k < 3 or z_top <= z_eave: return np.zeros((0, 3)), np.zeros(0, 'i8')
    c = np.array([p.centroid.x, p.centroid.y])
    V, I = [], []
    phis = np.linspace(0, math.pi / 2.0, rings + 1)[:-1]
    for phi in phis:
        pts = c + (r - c) * math.cos(phi)
        V.append(np.column_stack([pts, np.full(k, z_eave + (z_top - z_eave) * math.sin(phi))]))
    for ri in range(rings - 1):
        b0, b1 = ri * k, (ri + 1) * k
        a = np.arange(k); j = (a + 1) % k
        I.append(np.column_stack([b0 + a, b0 + j, b1 + a, b0 + j, b1 + j, b1 + a]).reshape(-1))
    apex = len(V) * k
    V.append(np.array([[c[0], c[1], z_top]]))
    b0 = (rings - 1) * k; a = np.arange(k); j = (a + 1) % k
    I.append(np.column_stack([b0 + a, b0 + j, np.full(k, apex)]).reshape(-1))
    return np.concatenate(V), np.concatenate(I)

def pyramid_mesh(p, z_eave, z_top):
    return dome_mesh(p, z_eave, z_top, rings=1)

def skillion_mesh(p, z0_abs, z_eave, z_top, dir_deg, below=0.0):
    ext = [np.asarray(shapely.geometry.polygon.orient(p).exterior.coords)[:-1, :2]]
    r = ext[0]; k = len(r)
    if k < 3: return extrude(p, z0_abs, z_top, below)
    rad = math.radians(dir_deg)
    u = np.array([math.sin(rad), math.cos(rad)])
    proj = r @ u
    lo, hi = proj.min(), proj.max()
    t_vals = (proj - lo) / max(hi - lo, 1e-3)
    zs = z_top - t_vals * (z_top - z_eave)
    V = np.vstack([np.column_stack([r, np.full(k, z0_abs - below)]), np.column_stack([r, zs])])
    a = np.arange(k); j = (a + 1) % k
    I = [np.column_stack([a, j, k + a, j, k + j, k + a]).reshape(-1)]
    tri = earcut.triangulate_float64(r, np.array([k], 'u4')).reshape(-1, 3)
    if len(tri):
        A = r[tri]; cr = (A[:, 1, 0] - A[:, 0, 0]) * (A[:, 2, 1] - A[:, 0, 1]) - (A[:, 1, 1] - A[:, 0, 1]) * (A[:, 2, 0] - A[:, 0, 0])
        tri = np.where((cr < 0)[:, None], tri[:, ::-1], tri)
        I.append((tri + k).reshape(-1))
    return V, np.concatenate(I)

def cyl_frustum(cx, cy, z_bot, z_top, r_bot, r_top, sides=24, rot_deg=0.0, cap_top=True, cap_bot=False):
    th = np.linspace(0, 2 * math.pi, sides, endpoint=False) + math.radians(rot_deg)
    cs, sn = np.cos(th), np.sin(th)
    vb = np.column_stack([cx + r_bot * cs, cy + r_bot * sn, np.full(sides, z_bot)])
    vt = np.column_stack([cx + r_top * cs, cy + r_top * sn, np.full(sides, z_top)])
    V = [vb, vt]
    a = np.arange(sides); j = (a + 1) % sides
    I = [np.column_stack([a, j, sides + a, j, sides + j, sides + a]).reshape(-1)]
    if cap_top and r_top > 0.05:
        cidx = len(V) * sides
        V.append(np.array([[cx, cy, z_top]]))
        I.append(np.column_stack([sides + a, sides + j, np.full(sides, cidx)]).reshape(-1))
    if cap_bot and r_bot > 0.05:
        cidx = sum(len(x) for x in V)
        V.append(np.array([[cx, cy, z_bot]]))
        I.append(np.column_stack([j, a, np.full(sides, cidx)]).reshape(-1))
    return np.concatenate(V), np.concatenate(I)

def fin_leg(cx, cy, angle_deg, z_bot, z_top, r_in_b, r_out_b, w_b, r_in_t, r_out_t, w_t):
    rad = math.radians(angle_deg)
    dx, dy = math.sin(rad), math.cos(rad)
    px, py = -dy, dx
    def quad(ri, ro, w, z):
        return np.array([
            [cx + dx * ri - px * (w * 0.5), cy + dy * ri - py * (w * 0.5), z],
            [cx + dx * ro - px * (w * 0.42), cy + dy * ro - py * (w * 0.42), z],
            [cx + dx * ro + px * (w * 0.42), cy + dy * ro + py * (w * 0.42), z],
            [cx + dx * ri + px * (w * 0.5), cy + dy * ri + py * (w * 0.5), z],
        ])
    vb = quad(r_in_b, r_out_b, w_b, z_bot)
    vt = quad(r_in_t, r_out_t, w_t, z_top)
    V = np.vstack([vb, vt])
    I = np.array([
        0, 1, 4, 1, 5, 4,
        1, 2, 5, 2, 6, 5,
        2, 3, 6, 3, 7, 6,
        3, 0, 7, 0, 4, 7,
        4, 5, 6, 4, 6, 7,
    ], 'i8')
    return V, I

def emit_cn_tower(B, M, tall, rec, ox, on):
    z0 = float(height(CN_X, CN_N))
    def push(v, idx, sty_name, top_rel, tint=0, mid_lod=True):
        s_i = STY[sty_name]
        B.add(v, z0, s_i, 0.25, idx, z0 + top_rel, ox, on, tint)
        if mid_lod:
            M.add(v, z0, s_i, 0.25, idx, z0 + top_rel, ox, on, tint)
            tall.append((v, z0, s_i, 0.25, idx, z0 + top_rel, 4000.0, tint))

    # 1. Base podium
    v, i = cyl_frustum(CN_X, CN_N, z0 - 4.0, z0 + 16.0, 25.0, 23.0, sides=12, rot_deg=15.0)
    push(v, i, 'concrete', 16.0, tint=9, mid_lod=True)

    # 2. Central hexagonal concrete shaft (0 -> 446.5 m)
    v, i = cyl_frustum(CN_X, CN_N, z0 - 2.0, z0 + 335.0, 10.8, 7.6, sides=6, rot_deg=15.0, cap_top=False)
    push(v, i, 'structure', 335.0, tint=9, mid_lod=True)
    v, i = cyl_frustum(CN_X, CN_N, z0 + 373.0, z0 + 446.5, 7.2, 5.4, sides=12, rot_deg=0.0, cap_top=False)
    push(v, i, 'structure', 446.5, tint=9, mid_lod=True)

    # 3. Three Y-shaped tapered concrete buttress fins (45, 165, 285 deg)
    for ang in (45.0, 165.0, 285.0):
        v, i = fin_leg(CN_X, CN_N, ang, z0 - 2.0, z0 + 335.0, 5.0, 27.5, 9.2, 3.0, 9.5, 4.6)
        push(v, i, 'structure', 335.0, tint=9, mid_lod=True)

    # 4. Main Observation Pod (335 -> 373 m): flared white radome + glass LookOut/360 ring + sloped roof
    v, i = cyl_frustum(CN_X, CN_N, z0 + 335.0, z0 + 342.5, 9.2, 27.0, sides=24, cap_top=False, cap_bot=True)
    push(v, i, 'structure', 342.5, tint=9, mid_lod=True)
    v, i = cyl_frustum(CN_X, CN_N, z0 + 342.5, z0 + 358.5, 27.0, 26.2, sides=24, cap_top=False)
    push(v, i, 'glass', 358.5, tint=2, mid_lod=True)
    v, i = cyl_frustum(CN_X, CN_N, z0 + 358.5, z0 + 364.0, 26.2, 18.5, sides=24, cap_top=True)
    push(v, i, 'structure', 364.0, tint=9, mid_lod=True)
    v, i = cyl_frustum(CN_X, CN_N, z0 + 364.0, z0 + 373.0, 18.5, 7.4, sides=24, cap_top=True)
    push(v, i, 'structure', 373.0, tint=9, mid_lod=True)

    # 5. SkyPod (446.5 -> 460 m)
    v, i = cyl_frustum(CN_X, CN_N, z0 + 446.5, z0 + 448.5, 5.4, 9.6, sides=16, cap_top=False, cap_bot=True)
    push(v, i, 'structure', 448.5, tint=9, mid_lod=True)
    v, i = cyl_frustum(CN_X, CN_N, z0 + 448.5, z0 + 454.5, 9.6, 9.6, sides=16, cap_top=False)
    push(v, i, 'glass', 454.5, tint=2, mid_lod=True)
    v, i = cyl_frustum(CN_X, CN_N, z0 + 454.5, z0 + 460.0, 9.6, 4.0, sides=16, cap_top=True)
    push(v, i, 'structure', 460.0, tint=9, mid_lod=True)

    # 6. Broadcast Antenna Spire (460 -> 553.3 m, illuminated top beacon)
    v, i = cyl_frustum(CN_X, CN_N, z0 + 460.0, z0 + 506.0, 3.8, 2.0, sides=12, cap_top=False)
    push(v, i, 'structure', 506.0, tint=9, mid_lod=True)
    v, i = cyl_frustum(CN_X, CN_N, z0 + 506.0, z0 + 553.3, 2.0, 0.55, sides=12, cap_top=True)
    push(v, i, 'structure', 553.3, tint=6, mid_lod=True)

    rec(CN_X - 28.0, CN_N - 28.0, CN_X + 28.0, CN_N + 28.0, z0, z0 + 553.3, 'CN Tower')

def obb(p):
    r = shapely.minimum_rotated_rectangle(p)
    if r.geom_type != 'Polygon': return None
    c = np.asarray(shapely.geometry.polygon.orient(r).exterior.coords)[:4, :2]; a, b = np.hypot(*(c[1] - c[0])), np.hypot(*(c[2] - c[1]))
    if a < b: c = np.roll(c, -1, axis=0); a, b = b, a
    return c, a, b, r.area
def gable(c, z0, eave, ridge, hip, below=4.0):
    m1, m2 = (c[1] + c[2]) / 2, (c[3] + c[0]) / 2; d = m2 - m1; m1, m2 = m1 + d * hip, m2 - d * hip
    V = np.array([[*q, z0 - below] for q in c] + [[*q, eave] for q in c] + [[*m1, ridge], [*m2, ridge]])
    I = []
    for k in range(4): j = (k + 1) % 4; I += [k, j, 4 + k, j, 4 + j, 4 + k]
    I += [4, 5, 8, 4, 8, 9, 6, 7, 9, 6, 9, 8, 5, 6, 8, 7, 4, 9]
    return V, np.array(I)

# Index OSM tree nodes & lamps by tile
OSM_TREES = collections.defaultdict(list)
for x, y, lt, ht in L.get('tree', []):
    h = parse_num(ht) or (7.5 + rnd01(x, y) * 6.5)
    OSM_TREES[(int(x // TILE), int(y // TILE))].append((x, y, float(np.clip(h, 3.0, 26.0))))

LIGHTS = collections.defaultdict(list)
for x, y in L.get('lamp', []):
    LIGHTS[(int(x // TILE), int(y // TILE))].append((x, y))
for g, cl, mat, w, br, lyr, one, nl, name, link, lit in ROADS:
    if cl > 5 or link or g.length < 15: continue
    is_lit = (lit == 'yes')
    if not is_lit:
        mp = g.interpolate(0.5, normalized=True)
        h_name = hood_at(mp.x, mp.y)
        is_lit = (cl <= 5 and h_name in TOWNS)
    if not is_lit: continue
    step = 44.0 if cl <= 3 else 56.0
    for s in np.arange(step * 0.5, g.length, step):
        pt = g.interpolate(float(s))
        LIGHTS[(int(pt.x // TILE), int(pt.y // TILE))].append((float(pt.x), float(pt.y)))
LIGHTS = {k: np.array(v[:1200]) for k, v in LIGHTS.items()}

CANOPY_DENSITY = {'wood': 18.0, 'park': 28.0, 'reserve': 34.0, 'golf': 48.0, 'scrub': 42.0, 'cemetery': 38.0}

def building_tile(tx, ty):
    x0, n0 = tx * TILE, ty * TILE; ox, on = x0 + 500, n0 + 500; bx = box(x0, n0, x0 + TILE, n0 + TILE)
    B, M = BMesh(), BMesh(); names = {}; info = []; tall = []
    bld_geoms = []
    def emit_mid(foot, z0, top, sty, r, tint=0):
        o = obb(foot)
        if o is None: return
        c, a, b, ar = o
        if foot.area / max(ar, 1) > 0.72 or foot.area < 350: v, i = extrude(Polygon(c), z0, top, 3)
        else:
            s = foot.simplify(2.5)
            if not s.is_valid or s.geom_type != 'Polygon': s = Polygon(c)
            v, i = extrude(Polygon(s.exterior), z0, top, 3)
        M.add(v, z0, sty, r, i, top, ox, on, tint); tall.append((v, z0, sty, r, i, top, foot.area, tint))
    def rec(x_0, n_0, x_1, n_1, z0, top, name):
        k = 0
        if name: k = names.setdefault(name, len(names) + 1)
        info.append([round((x_0 - ox) * 4), round((n_0 - on) * 4), round((x_1 - ox) * 4), round((n_1 - on) * 4), round(z0 * 4), round(top * 4), k])

    def emit_3d_part(p, z_ground, ph, pmh, prh, prs, prd, pmat, pcol, base_sty_name, base_tint, r, nm):
        ps = p.simplify(0.35)
        if ps.geom_type != 'Polygon' or not ps.is_valid: ps = p
        sty_name, tint = part_style(pmat, pcol, base_sty_name, base_tint)
        sty = STY[sty_name]
        z_bot = z_ground + pmh
        below = 4.0 if pmh <= 0.1 else 0.0
        z_top = z_ground + ph
        if prs == 'dome' and ph > pmh + 1.0:
            rh_eff = min(prh if prh > 0.5 else max(6.0, ph * 0.38), ph - pmh - 0.5)
            z_eave = z_top - rh_eff
            if z_eave > z_bot + 0.5:
                v, t = extrude(ps, z_bot, z_eave, below)
                B.add(v, z_ground, sty, r, t, z_top, ox, on, tint)
                M.add(v, z_ground, sty, r, t, z_top, ox, on, tint)
                tall.append((v, z_ground, sty, r, t, z_top, p.area, tint))
            vd, id_ = dome_mesh(ps, z_eave, z_top, rings=5)
            if len(vd):
                dome_sty = STY['structure'] if pcol == 'white' else sty
                dome_tint = 9 if pcol == 'white' else tint
                B.add(vd, z_ground, dome_sty, r, id_, z_top, ox, on, dome_tint)
                M.add(vd, z_ground, dome_sty, r, id_, z_top, ox, on, dome_tint)
                tall.append((vd, z_ground, dome_sty, r, id_, z_top, p.area, dome_tint))
        elif prs == 'pyramidal' and ph > pmh + 1.0:
            rh_eff = min(prh if prh > 0.5 else 6.0, ph - pmh - 0.5)
            z_eave = z_top - rh_eff
            if z_eave > z_bot + 0.5:
                v, t = extrude(ps, z_bot, z_eave, below)
                B.add(v, z_ground, sty, r, t, z_top, ox, on, tint)
                M.add(v, z_ground, sty, r, t, z_top, ox, on, tint)
                tall.append((v, z_ground, sty, r, t, z_top, p.area, tint))
            vp, ip = pyramid_mesh(ps, z_eave, z_top)
            if len(vp):
                B.add(vp, z_ground, sty, r, ip, z_top, ox, on, tint)
                M.add(vp, z_ground, sty, r, ip, z_top, ox, on, tint)
                tall.append((vp, z_ground, sty, r, ip, z_top, p.area, tint))
        elif prs == 'skillion' and ph > pmh + 1.0:
            rh_eff = min(prh if prh > 0.5 else 4.0, ph - pmh - 0.5)
            v, t = skillion_mesh(ps, z_bot, z_top - rh_eff, z_top, prd, below)
            B.add(v, z_ground, sty, r, t, z_top, ox, on, tint)
            M.add(v, z_ground, sty, r, t, z_top, ox, on, tint)
            tall.append((v, z_ground, sty, r, t, z_top, p.area, tint))
        else:
            v, t = extrude(ps, z_bot, z_top, below)
            B.add(v, z_ground, sty, r, t, z_top, ox, on, tint)
            if pmh <= 0.1 and p.area > 300:
                emit_mid(ps, z_ground, z_top, sty, r, tint)
            else:
                M.add(v, z_ground, sty, r, t, z_top, ox, on, tint)
                tall.append((v, z_ground, sty, r, t, z_top, p.area, tint))

    if tx == CN_TX and ty == CN_TY:
        emit_cn_tower(B, M, tall, rec, ox, on)

    used_parts = set()
    ks = BYT.get((tx, ty), [])
    for k in ks:
        hgt, fl, minh, rs, sub, cls, parts, name, _ = rows[k]; g = bg[k]; x, n = cent[k]
        if BAREA[k] < 12: continue
        if math.hypot(x - CN_X, n - CN_N) < 34.0: continue
        bld_geoms.append(g)
        osm_h, osm_fl, osm_nm, osm_ty = None, None, '', ''
        if OTREE is not None:
            for j in OTREE.query(g, predicate='intersects'):
                _, _, bt_, nm_, h_, fl_, _ = OB[j]
                if nm_ and not osm_nm: osm_nm = nm_
                if bt_ and bt_ != 'yes' and not osm_ty: osm_ty = bt_
                if h_ and (osm_h is None or h_ > osm_h): osm_h = h_
                if fl_ and (osm_fl is None or fl_ > osm_fl): osm_fl = fl_
        mass_h = None
        if MTREE is not None:
            for j in MTREE.query(g, predicate='intersects'):
                mh_ = float(MASS_H[j])
                if mass_h is None or mh_ > mass_h: mass_h = mh_

        nm = name or osm_nm or ''
        bcls = cls or osm_ty or ''
        h = max([v for v in (float(hgt) if (hgt and hgt > 2) else None, osm_h, mass_h) if v is not None], default=None)
        floors = fl or osm_fl
        if h is None and floors: h = float(floors) * 3.2 + 1.2
        hood = hood_at(x, n)
        if h is None:
            if re.search(r'windmill|lighthouse', nm, re.I): h = 21.0
            elif re.search(r'cathedral|church|abbey', nm + ' ' + bcls, re.I): h = 19.0
            elif re.search(r'castle', nm + ' ' + bcls, re.I): h = 16.0
            elif bcls in ('hospital', 'university', 'college', 'hotel'): h = 14.0
            elif bcls in ('industrial', 'warehouse', 'retail', 'supermarket', 'commercial'): h = 7.5 if BAREA[k] < 1200 else 9.5
            elif hood in TOWNS and BAREA[k] > 260: h = 9.8
            elif BAREA[k] < 45: h = 3.4
            elif BAREA[k] < 240: h = 6.8 + rnd01(x, n) * 2.2
            else: h = 8.0
        h = float(np.clip(h, 2.6, 600)); r = rnd01(x, n)
        lm = landmark(nm)

        # Check if OSM 3D building:parts give detailed setbacks / dome / spire geometry
        part_hits = []
        if PTREE is not None and BAREA[k] > 80:
            for j in PTREE.query(g, predicate='intersects'):
                if j not in used_parts: part_hits.append(j)
        use_parts = len(part_hits) >= 2 or (len(part_hits) == 1 and (PARTS[part_hits[0]][5] in ('dome', 'pyramidal', 'skillion') or PARTS[part_hits[0]][3] > 0.5))

        for p in polys(g):
            c = shapely.get_coordinates(p); z0 = float(height(c[:, 0], c[:, 1]).min()); area = p.area
            sty_name, tint = lm if lm else (style(hood, h, area, bcls, sub or '', r), 0)
            sty = STY[sty_name]; o = obb(p)
            if o is None: continue
            max_part_h = max([PARTS[j][2] for j in part_hits], default=0.0) if use_parts else 0.0
            rec(*p.bounds, z0, z0 + max(h, max_part_h), nm)
            if use_parts: continue
            pitched = (sty in (0, 1, 3) and area < 500 and o[3] and area / o[3] > 0.58 and 4.0 < h < 14.5 and o[2] > 3.8 and tint == 0)
            if pitched:
                rise = min(o[2] * .38, h * .38, 3.6) * (0.65 + r * .35); rise = min(rise, max(1.0, h - 2.6)); hip = 0.0 if r < .65 else min(.28, o[2] / o[1] * .38)
                ps = p.simplify(0.6)
                if area / o[3] > 0.82: v, t = gable(o[0], z0, z0 + h - rise, z0 + h, hip)
                else:
                    v, t = extrude(ps if ps.geom_type == 'Polygon' and ps.is_valid else p, z0, z0 + h - rise); v1, t1 = gable(o[0] * .86 + o[0].mean(0) * .14, z0, z0 + h - rise - .1, z0 + h, hip, 0); t = np.concatenate([t, t1 + len(v)]); v = np.concatenate([v, v1])
                B.add(v, z0, sty, r, t, z0 + h, ox, on, tint)
            else:
                ps = p.simplify(0.35)
                if ps.geom_type != 'Polygon' or not ps.is_valid: ps = p
                v, t = extrude(ps, z0, z0 + h); B.add(v, z0, sty, r, t, z0 + h, ox, on, tint)
            emit_mid(p, z0, z0 + (h if sty else h * .9), sty, r, tint)

        if use_parts:
            c0 = shapely.get_coordinates(g); z0_g = float(height(c0[:, 0], c0[:, 1]).min())
            base_sty_name, base_tint = lm if lm else (style(hood, h, BAREA[k], bcls, sub or '', r), 0)
            for j in part_hits:
                used_parts.add(j)
                pp, _, ph, pmh, prh, prs, prd, pmat, pcol = PARTS[j]
                emit_3d_part(pp, z0_g, ph, pmh, prh, prs, prd, pmat, pcol, base_sty_name, base_tint, r, nm)

    # Extra 2026 3D Massing towers missing from Overture
    for g, mx_, mn_, mh_ in EXTRA_BYT.get((tx, ty), []):
        bld_geoms.append(g)
        hood = hood_at(mx_, mn_)
        r = rnd01(mx_, mn_)
        h = float(np.clip(mh_, 2.6, 600))
        for p in polys(g):
            c = shapely.get_coordinates(p); z0 = float(height(c[:, 0], c[:, 1]).min()); area = p.area
            sty_name = style(hood, h, area, '', '', r)
            sty = STY[sty_name]
            ps = p.simplify(0.35)
            if ps.geom_type != 'Polygon' or not ps.is_valid: ps = p
            rec(*p.bounds, z0, z0 + h, '')
            v, t = extrude(ps, z0, z0 + h)
            B.add(v, z0, sty, r, t, z0 + h, ox, on, 0)
            emit_mid(ps, z0, z0 + h, sty, r, 0)

    out = None
    if B.n:
        nl = [''] * (len(names) + 1)
        for k, v in names.items(): nl[v] = k
        write(f'{OUT}/b/{tx}_{ty}.bin', {'names': nl}, {**B.secs(), 'info': np.clip(np.array(info), -32767, 32767).astype('i2')})
        if M.n: write(f'{OUT}/m/{tx}_{ty}.bin', {}, M.secs())
        out = (tx, ty, B.n, M.n)

    # ---- trees & street lights
    pts_list = []
    for px, py, ph in OSM_TREES.get((tx, ty), []):
        pts_list.append((px - x0, py - n0, ph))
    canopy_hits = [k for k in ar_tree.query(bx, predicate='intersects') if AREAS[k][1] in CANOPY_DENSITY]
    if canopy_hits:
        kill = list(bld_geoms)
        kill += [shapely.intersection(ocean_parts[k], bx) for k in oc_tree.query(bx, predicate='intersects')]
        kill += [wt_geo[k] for k in wt_tree.query(bx, predicate='intersects')]
        kill += [ROADS[k][0].buffer(ROADS[k][3] / 2 + 2.5) for k in rd_tree.query(bx, predicate='intersects') if ROADS[k][1] <= 5]
        kill += [RUN[k][0].buffer(RUN[k][2] / 2 + 30) for k in rn_tree.query(bx, predicate='intersects')]
        kill += [RAILS[k][0].buffer(5) for k in rl_tree.query(bx, predicate='intersects')]
        kill += [AREAS[k][0] for k in ar_tree.query(bx, predicate='intersects') if AREAS[k][1] in ('aerodrome', 'pitch', 'apron', 'beach', 'parking')]
        T4 = Affine(4, 0, x0, 0, -4, n0 + TILE)
        bm = rasterize([(g, 1) for g in kill if not g.is_empty], out_shape=(250, 250), transform=T4, dtype='u1').astype(bool) if kill else np.zeros((250, 250), bool)
        rng = np.random.default_rng((tx + 500) * 1009 + ty + 500)
        for k in canopy_hits:
            poly, cls = AREAS[k]; step = CANOPY_DENSITY[cls]
            q = shapely.intersection(poly, bx)
            if q.is_empty or q.area < step * step * 0.4: continue
            shapely.prepare(q)
            bx0, bn0, bx1, bn1 = q.bounds
            xs = np.arange(bx0 + step * 0.5, bx1, step); ys = np.arange(bn0 + step * 0.5, bn1, step)
            if not len(xs) or not len(ys): continue
            gx_, gy_ = np.meshgrid(xs, ys); gx_, gy_ = gx_.ravel(), gy_.ravel()
            gx_ += rng.uniform(-step * 0.38, step * 0.38, len(gx_))
            gy_ += rng.uniform(-step * 0.38, step * 0.38, len(gy_))
            inside = shapely.contains_xy(q, gx_, gy_)
            gx_, gy_ = gx_[inside], gy_[inside]
            if not len(gx_): continue
            cc = np.clip(((gx_ - x0) / 4).astype(int), 0, 249)
            rr = np.clip(((n0 + TILE - gy_) / 4).astype(int), 0, 249)
            ok = ~bm[rr, cc]
            gx_, gy_ = gx_[ok], gy_[ok]
            for px, py in zip(gx_, gy_):
                th = (8.5 if cls == 'wood' else 6.5 if cls != 'scrub' else 4.2) + rng.uniform(0, 6.5 if cls == 'wood' else 4.0)
                pts_list.append((float(px - x0), float(py - n0), float(th)))
                if len(pts_list) >= 3200: break
            if len(pts_list) >= 3200: break

    pts = np.array(pts_list, 'f4') if pts_list else np.zeros((0, 3), 'f4')
    tr = np.zeros((len(pts), 4), 'i2')
    if len(pts):
        z = height(pts[:, 0] + x0, pts[:, 1] + n0)
        tr[:, 0] = np.clip(np.round((pts[:, 0] - 500) * Q), -32767, 32767)
        tr[:, 1] = np.clip(np.round(z * Q), -32767, 32767)
        tr[:, 2] = np.clip(np.round(-(pts[:, 1] - 500) * Q), -32767, 32767)
        tr[:, 3] = np.clip(np.round(pts[:, 2] * 10), 20, 350)
        tr = tr[np.random.default_rng((tx + 100) * 1000 + ty + 100).permutation(len(tr))]
    li = LIGHTS.get((tx, ty)); la = np.zeros((0, 4), 'i2')
    if li is not None and len(li):
        z = height(li[:, 0], li[:, 1]); la = np.zeros((len(li), 4), 'i2')
        la[:, 0] = np.clip(np.round((li[:, 0] - ox) * Q), -32767, 32767)
        la[:, 1] = np.clip(np.round(z * Q), -32767, 32767)
        la[:, 2] = np.clip(np.round(-(li[:, 1] - on) * Q), -32767, 32767)
    if len(tr) or len(la): write(f'{OUT}/t/{tx}_{ty}.bin', {}, {'t': tr if len(tr) else None, 'l': la if len(la) else None})
    keep = [t for t in tall if t[5] - t[1] > 10 or t[6] > 320]
    return (tx, ty, B.n, M.n, len(tr), len(la), keep)

def run(job):
    k, tx, ty = job
    try: return k, {'g': ground_tile, 'f': far_tile, 'b': building_tile}[k](tx, ty)
    except Exception: print('ERR', job, traceback.format_exc()[-900:], flush=True); return k, None

if __name__ == '__main__':
    import glob
    jobs = []
    rng = [(tx, ty) for tx in range(TX0, TX1 + 1) for ty in range(TY0, TY1 + 1)]
    if ONLY == 'core': rng = [(x, y) for x, y in rng if -14 <= x <= 14 and -12 <= y <= 12]
    if ONLY == 'ground':
        for d in ('g', 'f'):
            for old_f in glob.glob(f'{OUT}/{d}/*.bin.gz'):
                os.remove(old_f)
    else:
        jobs += [('b', *t) for t in rng]
    jobs += [('g', *t) for t in rng]
    fr = sorted({(math.floor(x / 4), math.floor(y / 4)) for x, y in rng}); jobs += [('f', *t) for t in fr]
    jobs.sort(key=lambda j: (abs(j[1]) + abs(j[2])) * (4 if j[0] == 'f' else 1))
    man = {'g': [], 'f': [], 'b': [], 'm': [], 'l': [], 't': []}; far = collections.defaultdict(list); tot = collections.Counter()
    ncpu = min(16, max(4, (os.cpu_count() or 8) - 1))
    with Pool(ncpu) as p:
        for c, (k, r) in enumerate(p.imap_unordered(run, jobs, chunksize=2)):
            if c % 500 == 0: log(c, '/', len(jobs), dict(tot))
            if r is None: continue
            if k == 'g': man['g'].append(r[:2]); tot['gbase'] += r[2]; tot['gover'] += r[3]
            elif k == 'f': man['f'].append(r[:2]); tot['fover'] += r[3]
            else:
                tx, ty, bn, mn, tn, ln, keep = r; tot['bv'] += bn; tot['mv'] += mn; tot['trees'] += tn; tot['lamps'] += ln
                if bn: man['b'].append((tx, ty))
                if mn: man['m'].append((tx, ty))
                if tn or ln: man['t'].append((tx, ty))
                far[(math.floor(tx / 4), math.floor(ty / 4))] += keep
    if ONLY == 'ground':
        meta = json.load(open(f'{OUT}/meta.json', encoding='utf8'))
        meta['tiles']['g'] = man['g']
        meta['tiles']['f'] = man['f']
        json.dump(meta, open(f'{OUT}/meta.json', 'w', encoding='utf8'), separators=(',', ':'))
        log('done ground', dict(tot), {k: len(v) for k, v in meta['tiles'].items()})
        sys.exit(0)
    for (tx, ty), items in far.items():
        B = BMesh(); ox, on = tx * 4000 + 2000, ty * 4000 + 2000
        for v, z0, sty, r, i, top, a, tint in items: B.add(v, z0, sty, r, i, top, ox, on, tint)
        if B.n: write(f'{OUT}/l/{tx}_{ty}.bin', {}, B.secs()); man['l'].append((tx, ty)); tot['lv'] += B.n
    if not tot['bv']:
        raise SystemExit('bake produced no building vertices: check the Overture clip against geo.py')
    HG16 = np.round(HG * Q).astype('<i2')
    open(f'{OUT}/height.bin.gz', 'wb').write(gzip.compress(HG16.tobytes(), 6))
    places = [dict(n=n, k=k, x=round(x), y=round(y)) for x, y, k, n, pop in L['place'] if k in ('city', 'town', 'suburb', 'neighbourhood', 'village', 'hamlet', 'quarter', 'island', 'islet', 'locality', 'square')]
    poi = [dict(n=n, k=f'{k}={v}', x=round(x), y=round(y), a=round(a), w=1 if wd else 0) for x, y, k, v, n, wd, a, oid in L['poi'] if X0 < x < X1 and N0 < y < N1]
    hd = [dict(n=n, x=round(g.representative_point().x), y=round(g.representative_point().y), a=round(g.area), r=[[round(a), round(b)] for a, b in max(polys(g), key=lambda p: p.area).simplify(12).exterior.coords]) for n, g in HOODS]
    st = {}
    for g, c, m, w, br, ly, one, nl, name, link, _lit in ROADS:
        if name and c <= 5:
            p = g.interpolate(.5, normalized=True); k = (name, round(p.x / 2500), round(p.y / 2500))
            if k not in st or g.length > st[k][2]: st[k] = (round(p.x), round(p.y), g.length)
    json.dump(dict(lat0=LAT0, lon0=LON0, mLat=M_LAT, mLon=M_LON, tile=TILE, cell=CELL, gx0=GX0, gn0=GN0, gw=GW, gh=GH, mats=list(MAT), styles=list(STY), tiles=man, hoods=hd, built=time.strftime('%Y-%m-%d'), city=CITY_ID), open(f'{OUT}/meta.json', 'w'), separators=(',', ':'))
    json.dump(dict(places=places, poi=poi, streets=[[k[0], v[0], v[1]] for k, v in st.items()]), open(f'{OUT}/places.json', 'w'), separators=(',', ':'))
    log('done', dict(tot), {k: len(v) for k, v in man.items()})
