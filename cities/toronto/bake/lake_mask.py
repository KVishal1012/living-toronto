"""Generate Lake Ontario shore depth & signed-distance mask PNG + metadata for Toronto."""
import json
import os
import struct
import sys
import zlib
import duckdb
import numpy as np
import shapely
from rasterio.features import rasterize
from rasterio.transform import Affine
from scipy import ndimage

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'tools', 'bake'))
os.environ.setdefault('CITY', 'toronto')
from geo import CELL, GH, GW, GX0, TILE, TY1, to_local


def write_rgb_png(path: str, rgb: np.ndarray) -> None:
    """Write an 8-bit RGB PNG (H x W x 3) without external image dependencies."""
    h, w, c = rgb.shape
    assert c == 3 and rgb.dtype == np.uint8
    raw = b''.join(b'\x00' + rgb[y].tobytes() for y in range(h))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)

    ihdr = struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)
    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')
    with open(path, 'wb') as f:
        f.write(png)


def main() -> None:
    geo_dir, out_dir = sys.argv[1], sys.argv[2]
    os.makedirs(out_dir, exist_ok=True)
    con = duckdb.connect()
    rows = con.execute(
        f"select wkb from '{geo_dir}/overture/water.parquet' "
        "where subtype='ocean' or (subtype='lake' and name='Lake Ontario')"
    ).fetchall()
    geoms = []
    for (wkb,) in rows:
        g = to_local(shapely.from_wkb(bytes(wkb)))
        geoms.append(g if g.is_valid else g.buffer(0))
    if not geoms:
        raise RuntimeError('No Lake Ontario / ocean geometry found in water.parquet')

    res = 20
    x0, n1 = GX0, (TY1 + 1) * TILE
    w_m = int(round((GW - 1) * CELL))
    h_m = int(round((GH - 1) * CELL))
    nw, nh = w_m // res, h_m // res

    in_lake = rasterize(
        [(g, 1) for g in geoms],
        out_shape=(nh, nw),
        transform=Affine(res, 0, x0, 0, -res, n1),
        dtype='u1',
    ).astype(bool)

    dist_in = ndimage.distance_transform_edt(in_lake) * res
    dist_out = ndimage.distance_transform_edt(~in_lake) * res
    signed_m = np.where(in_lake, dist_in, -dist_out)

    # R: offshore depth [0..1800 m], G: shoreline SDF [-64 m..+63.5 m] (128 = shoreline), B: 0
    r_ch = np.clip(ndimage.gaussian_filter(dist_in, 0.8) / 1800.0 * 255.0, 0, 255).astype('u1')
    g_ch = np.clip(np.round(128.0 + signed_m * 2.0), 0, 255).astype('u1')
    b_ch = np.zeros((nh, nw), dtype='u1')
    rgb = np.stack([r_ch, g_ch, b_ch], axis=-1)

    png_path = os.path.join(out_dir, 'lake-shore.png')
    meta_path = os.path.join(out_dir, 'lake-shore.json')
    write_rgb_png(png_path, rgb)
    with open(meta_path, 'w', encoding='utf8') as f:
        json.dump({'x0': x0, 'z0': -n1, 'w': w_m, 'h': h_m, 'nw': nw, 'nh': nh}, f, indent=2)
        f.write('\n')
    print(f'wrote {png_path} ({os.path.getsize(png_path)} bytes) {nw}x{nh}, lake_frac={in_lake.mean():.3f}')


if __name__ == '__main__':
    main()
