"""Run with .geo/venv-world/bin/python cities/toronto/bake/transport.py.
Read the archived TTC, GO and UP GTFS zips under .geo/toronto/misc.
Coordinates are WGS84 longitude, latitude, projected into the engine's local metre frame.
"""
from collections import defaultdict
import csv
import hashlib
import io
import json
from pathlib import Path
from zipfile import ZipFile

from shapely.geometry import LineString, box
from shapely import get_parts

meta = json.loads(Path('web/public/city/meta.json').read_text())
assert meta['city'] == 'toronto'
extent = box(-23500, -20400, 21000, 12000)
result = dict(sources={}, routes={}, stations={}, regional={})
sources = dict(TTC='gtfs_0', GO='GO-GTFS', UP='UP-GTFS')


def project(lon, lat):
    lon, lat = float(lon), float(lat)
    assert -82 < lon < -77 and 42 < lat < 46
    return [round((lon-meta['lon0'])*meta['mLon'], 1), round((meta['lat0']-lat)*meta['mLat'], 1)]


def rows(name):
    with archive.open(name + '.txt') as f:
        yield from csv.DictReader(io.TextIOWrapper(f, encoding='utf-8-sig'))


for agency, stem in sources.items():
    path = Path('.geo/toronto/misc') / (stem+'.zip')
    with ZipFile(path) as archive:
        feed = next(rows('feed_info'))
        result['sources'][agency] = dict(start=feed['feed_start_date'], end=feed['feed_end_date'],
            version=feed['feed_version'], sha256=hashlib.sha256(path.read_bytes()).hexdigest())
        routes = {r['route_id']: r for r in rows('routes') if agency == 'TTC' or r['route_type'] == '2'}
        rail = {k: r for k, r in routes.items() if agency != 'TTC' or k in ('1','2','4','5','6')}
        # One trip per distinct alignment suffices to identify the station sets.
        trips, shapes = {}, defaultdict(set)
        for t in rows('trips'):
            k = t['route_id']
            if k not in rail or t['shape_id'] in shapes[k]:
                continue
            shapes[k].add(t['shape_id'])
            trips[t['trip_id']] = k
        stops = {s['stop_id']: s for s in rows('stops')}
        served = defaultdict(set)
        platforms = defaultdict(set)
        for stop in rows('stop_times'):
            k = trips.get(stop['trip_id'])
            if not k:
                continue
            s = stops[stop['stop_id']]
            parent = s['parent_station'] or s['stop_id']
            served[parent].add(k)
            if agency == 'TTC':
                platforms[parent].add(s['stop_code'] or s['stop_id'])
        if agency == 'TTC':
            result['routes'] = {k: r['route_long_name'] for k, r in routes.items()}
            for key, services in served.items():
                s = stops[key]
                if s['location_type'] != '1':
                    continue
                result['stations'][key] = dict(name=s['stop_name'], at=project(s['stop_lon'], s['stop_lat']),
                    lines=sorted(services), entrances=[], platforms=sorted(platforms[key]))
            for s in stops.values():
                st = result['stations'].get(s['parent_station'])
                if st and s['location_type'] == '2' and s['stop_lon'] and s['stop_lat']:
                    st['entrances'].append([s['stop_name'], *project(s['stop_lon'], s['stop_lat'])])
            continue
        points = defaultdict(list)
        needed = set().union(*shapes.values())
        for p in rows('shapes'):
            if p['shape_id'] in needed:
                points[p['shape_id']].append((int(p['shape_pt_sequence']), project(p['shape_pt_lon'], p['shape_pt_lat'])))
        for key, route in rail.items():
            # Use the longest alignment per line. Clip the geometry, not individual vertices.
            options = [LineString([p for _, p in sorted(points[s])]) for s in sorted(shapes[key]) if len(points[s]) > 1]
            shape = max(options, key=lambda g: g.length).intersection(extent).simplify(5)
            paths = [[round(v, 1) for xy in g.coords for v in xy] for g in get_parts(shape) if g.geom_type == 'LineString' and g.length > 1]
            assert paths
            rid = agency + '-' + route['route_short_name']
            result['regional'][rid] = dict(name=route['route_long_name'], color='#'+route['route_color'], paths=paths)
            for i, services in served.items():
                if key not in services:
                    continue
                s = stops[i]
                x, z = project(s['stop_lon'], s['stop_lat'])
                if not (-23500 < x < 21000 and -20400 < z < 12000):
                    continue
                st = result['stations'].setdefault(agency+'-'+i, dict(name=s['stop_name'], at=[x, z], lines=[], entrances=[]))
                st['lines'].append(rid)
out = Path('cities/toronto/static/transport.json')
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps(result, separators=(',', ':'), sort_keys=True, ensure_ascii=False)+'\n')
print(len(result['stations']), 'stations,', sum(len(s['entrances']) for s in result['stations'].values()), 'entrances,', list(result['regional']))
