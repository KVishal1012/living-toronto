#!/bin/sh
# Toronto's own 3D bake: City of Toronto 2026 3D Massing + OSM 3D building:parts + Overture + CN Tower.
# Run through `npm run bake` (CITY=toronto npm run bake), which sets ROOT, G, OUT and PYTHONPATH.
set -e
: "${ROOT:?run this with: npm run bake}"; cd "$ROOT"; B=tools/bake; C=cities/$CITY
mkdir -p "$G/osm" "$G/overture" "$G/ras" "$G/misc" "$OUT" "$ROOT/data"
V=$ROOT/.geo/venv-world
[ -x "$V/bin/python" ] || { uv venv -q --python 3.12 "$V"; uv pip install -q --python "$V/bin/python" -r $B/requirements.txt; }
PY=$V/bin/python
cfg() { "$PY" -c "import json,sys; v=json.load(open('$C/bake.json')).get(sys.argv[1]); print('\n'.join(v) if isinstance(v,list) else (v or ''))" "$1"; }
get() { [ -s "$2" ] || { echo "downloading $1"; curl -fSL --retry 3 -o "$2.part" "$1" && mv "$2.part" "$2"; }; }
OSM=$(cfg osm); [ -n "$OSM" ] || { echo "$C/bake.json needs \"osm\""; exit 1; }
get "$OSM" "$G/osm/region.osm.pbf"
i=0; cfg gtfs | while read -r u; do [ -n "$u" ] || continue; get "$u" "$G/misc/gtfs_$i.zip" || echo "could not fetch $u; its lines will be missing"; i=$((i + 1)); done

MASS_URL="https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset/387b2e3b-2a76-4199-8b3b-0b7d22e2ec10/resource/41b2075d-1aad-4b17-9f61-7bf2de404cd8/download/3dmassingshapefile_2026_wgs84.zip"
if [ ! -s "$G/misc/massing_2026.parquet" ]; then
  get "$MASS_URL" "$G/misc/massing_2026.zip"
  mkdir -p "$G/misc/massing_2026"
  [ -s "$G/misc/massing_2026/3DMassingShapefile_2026_WGS84.shp" ] || unzip -oq "$G/misc/massing_2026.zip" -d "$G/misc/massing_2026"
  "$PY" -c "
import duckdb
c = duckdb.connect(); c.execute('load spatial;')
shp = '$G/misc/massing_2026/3DMassingShapefile_2026_WGS84.shp'
out = '$G/misc/massing_2026.parquet'
c.execute(f'''
  copy (
    select buildingid, max(bldgheight) as height,
           arg_max(ST_X(ST_Centroid(geom)), st_area) as mx,
           arg_max(ST_Y(ST_Centroid(geom)), st_area) as my,
           arg_max(ST_AsWKB(geom), st_area) as wkb,
           max(st_area) as max_area
    from ST_Read('{shp}')
    where bldgheight > 2 and bldgheight <= 600 and st_area > 8
    group by buildingid
  ) to '{out}' (format parquet)
''')
print('massing_2026.parquet ready')
"
fi

[ -s "$G/overture/water.parquet" ] || "$PY" $B/fetch_overture.py "$G/overture"
[ -s "$G/osm/layers.pkl" ] || "$PY" $B/osm_extract.py "$G/osm/region.osm.pbf" "$G/osm/layers.pkl"
[ -s "$G/ras/dtm10f.npy" ] || "$PY" $B/fill_dtm.py "$G/ras"
"$PY" "$C/bake/bake.py" "$G" "$OUT"
"$PY" $B/shore.py "$G" "$OUT"
"$PY" $B/shapes.py "$G" "$OUT"
"$PY" $B/codec.py "$OUT"
echo "$CITY baked into $OUT"
