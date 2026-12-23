"""Save Naga's window of Google Open Buildings 2.5D Temporal heights (2023, CC BY 4.0).

Reads only the needed part of the remote tile. rasterio is needed just here, so it is not a project
dependency: `uv run --with numpy --with rasterio python -m naga_pipeline.heights`.
"""

from __future__ import annotations

import argparse
import json
import urllib.request
from pathlib import Path

import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.windows import from_bounds

BUCKET = "https://storage.googleapis.com/open-buildings-temporal-data"
MANIFEST = f"{BUCKET}/v1/manifests/33_EPSG_32651_2023_06_30.json"
CELL_M = 0.5
# District outline (lon/lat) with a small margin added in meters.
SOUTH_WEST = (123.182, 13.618)
NORTH_EAST = (123.210, 13.642)
MARGIN_M = 20.0


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=Path("../.cache/heights/naga_2023.npz"))
    args = parser.parse_args()

    to_utm = Transformer.from_crs(4326, 32651, always_xy=True)
    x0, y0 = to_utm.transform(*SOUTH_WEST)
    x1, y1 = to_utm.transform(*NORTH_EAST)
    x0, y0, x1, y1 = x0 - MARGIN_M, y0 - MARGIN_M, x1 + MARGIN_M, y1 + MARGIN_M

    with urllib.request.urlopen(MANIFEST, timeout=60) as response:
        manifest = json.load(response)
    base = manifest["uriPrefix"].replace("gs://open-buildings-temporal-data", f"/vsicurl/{BUCKET}")

    merged: np.ndarray | None = None
    for tileset in manifest["tilesets"]:
        for source in tileset["sources"]:
            left = source["affineTransform"]["translateX"]
            top = source["affineTransform"]["translateY"]
            right = left + source["dimensions"]["width"] * CELL_M
            bottom = top - source["dimensions"]["height"] * CELL_M
            if left >= x1 or right <= x0 or bottom >= y1 or top <= y0:
                continue
            with (
                rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_TIMEOUT="40"),
                rasterio.open(base + source["uris"][0]) as tile,
            ):
                window = from_bounds(x0, y0, x1, y1, tile.transform)
                part = np.nan_to_num(tile.read(window=window, boundless=True, fill_value=0))
            merged = part if merged is None else np.where(part > 0, part, merged)
    if merged is None:
        raise SystemExit("No height tile covers the district.")

    args.out.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(
        args.out, data=merged.astype("float32"), bounds=np.array([x0, y0, x1, y1])
    )
    print(f"Saved {merged.shape} to {args.out}")


if __name__ == "__main__":
    main()
