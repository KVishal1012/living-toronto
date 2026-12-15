"""From the repository root run .geo/venv-world/bin/python cities/toronto/bake/audit_heights.py.
Compare tall and landmark tile boxes with Overture outlines and municipal footprint overlap.
This is an internal consistency check. Both sources also contribute to the bake.
"""
import gzip
import json
from pathlib import Path

import duckdb
import numpy as np
import shapely as sh

root = Path('web/public/city')
meta = json.loads((root / 'meta.json').read_text())
assert meta['city'] == 'toronto'
geo = Path('.geo/toronto')
targets = {'Rogers Centre', 'Toronto City Hall', 'Union Station', 'Scotiabank Arena', 'CN Tower'}
records = {}


def info_rows(blob, header):
    offset, size, typ, columns = header['s']['info']
    assert typ == 'i2' and columns == 7
    planes = np.frombuffer(blob, 'u1', size * 2, offset).reshape(7, 2, -1).astype('i4')
    values = planes[:, 0] + 256 * planes[:, 1]
    return np.cumsum((values >> 1) ^ -(values & 1), axis=1).astype('i2').T.astype('i4')


for tile in sorted((root / 'b').glob('*.bin.gz')):
    raw = gzip.decompress(tile.read_bytes())
    assert raw[:4] == b'LBT2'
    start = 8 + int.from_bytes(raw[4:8], 'little')
    header = json.loads(raw[8:start])
    if 'info' not in header['s']:
        continue
    info = info_rows(raw[start:], header)
    tx, ty = map(int, tile.name.split('.')[0].split('_'))
    names = header['names']
    indices = [i for i, n in enumerate(names) if n in targets]
    for i in np.flatnonzero((info[:, 5] - info[:, 4] >= 600) | np.isin(info[:, 6], indices)):
        row = info[i]
        bounds = row[:4] / 4 + np.tile([(tx + .5) * meta['tile'], (ty + .5) * meta['tile']], 2)
        records[f'{tx}_{ty}:{i}'] = (bounds, float(row[5] - row[4]) / 4, names[row[6]])


def local(coords):
    return (coords - [meta['lon0'], meta['lat0']]) * [meta['mLon'], meta['mLat']]


def from_mercator(coords):
    x, y = (coords / 6378137).T
    return local(np.rad2deg(np.column_stack([x, np.arctan(np.sinh(y))])))


def read(path):
    blobs = duckdb.sql(f"select wkb from '{geo / path}'").fetchall()
    return sh.from_wkb([bytes(row[0]) for row in blobs])


outlines = sh.get_parts(sh.transform(read('overture/building.parquet'), local))
boxes = sh.bounds(outlines)
tree = sh.STRtree(outlines)
rows = duckdb.sql(f"select buildingid, height, wkb from '{geo}/misc/massing_2026.parquet' where height > 0").fetchall()
city = sh.transform(sh.from_wkb([bytes(r[2]) for r in rows]), from_mercator)
index = sh.STRtree(city)
checks = {}
for key, (bounds, height, name) in records.items():
    if name == 'CN Tower':
        checks[key] = dict(name=name, model=height, result='parametric')
        continue
    matches = [i for i in tree.query(sh.box(*bounds)) if np.max(np.abs(boxes[i] - bounds)) <= .126]
    check = dict(name=name, model=height, result='unresolved')
    checks[key] = check
    if len(matches) != 1:
        continue
    outline = sh.make_valid(outlines[matches[0]])
    candidates = []
    for i in index.query(outline):
        part = sh.make_valid(city[i])
        overlap = outline.intersection(part).area
        if overlap <= 0:
            continue
        iou = overlap / (part.area + outline.area - overlap)
        candidates.append((iou, int(rows[i][0]), round(float(rows[i][1]), 2)))
    if not candidates:
        continue
    candidates.sort(reverse=True)
    score, building, reference = candidates[0]
    # Conservative review heuristics. Never overwrite the model from a weak or ambiguous join.
    strong = score >= .65 and (len(candidates) == 1 or score - candidates[1][0] >= .2)
    result = ('review' if abs(reference - height) > max(5, .1 * reference) else 'consistent') if strong else 'ambiguous'
    check.update(result=result, overlap=round(score, 3), candidate=building, reference=reference)

output = Path(__file__).with_name('height-checks.json')
output.write_text(json.dumps(dict(version=meta['v'], checks=checks), indent=2, ensure_ascii=False) + '\n')
from collections import Counter
print(Counter(r['result'] for r in checks.values()))
print([r for r in checks.values() if r['name'] in targets or r['model'] >= 340])
