"""Export the installed CIE Serhiivka map, without copying the game package.

Run: uv run --no-project --with pillow==13.0.0 scripts/import-cie-map.py <addon-directory>
Outputs a versioned directory under public/maps/cie-serhiivka. Existing exports
are never overwritten. The site pins its import to a reviewed export version.

PAK layout reference: https://github.com/rvost/PakInspector/blob/master/formats/pak.ksy
TOPO coordinates are image-space metres (south-positive); the atlas uses north-positive.
Map assets retain EU Conflict / Mirakuel's APL-ND terms, not this site's code license.
"""

import argparse
import collections
import hashlib
import io
import json
import math
import mmap
from pathlib import Path
import statistics
import struct
import zlib

from PIL import Image

WORKSHOP_ID = "64F2E3033F56D942"
IMAGE = "World/Serhiivka_BG.edds"
TOPO = "World/CIE_Serhiivka_Conflict.topo"
TERRAIN = "World/Terrain2/Terrain2.terr"


def pak_entries(data):
    if data[:4] != b"FORM" or data[8:12] != b"PAC1":
        raise ValueError("Expected an Enfusion PAC1 archive")
    entries = {}

    def entry(offset, parent=""):
        kind, size = data[offset:offset + 2]
        offset += 2
        name = data[offset:offset + size].decode("utf8")
        offset += size
        path = f"{parent}/{name}".strip("/")
        if kind == 0:
            count, = struct.unpack_from("<I", data, offset)
            offset += 4
            for _ in range(count):
                offset = entry(offset, path)
        elif kind == 1:
            start, compressed, original = struct.unpack_from("<III", data, offset)
            method, = struct.unpack_from(">I", data, offset + 16)
            entries[path] = start, compressed, original, method
            offset += 24
        else:
            raise ValueError(f"Unknown PAK entry type {kind}")
        return offset

    offset = 12
    while offset + 8 <= len(data):
        length, = struct.unpack_from(">I", data, offset + 4)
        if data[offset:offset + 4] == b"FILE":
            entry(offset + 8)
            return entries
        offset += 8 + length
    raise ValueError("PAK has no file table")


def asset(data, entries, name):
    offset, size, original, method = entries[name]
    result = data[offset:offset + size]
    if method == 0x106:
        result = zlib.decompress(result)
    elif method != 0:
        raise ValueError(f"Unsupported PAK compression: {method}")
    if len(result) != original:
        raise ValueError(f"Incomplete asset: {name}")
    return result


def map_image(data):
    # ENF1 DDS stores a COPY/LZ4 table and its mipmaps smallest-first.
    # This map's full-resolution BC7 mip is COPY, so no LZ4 dependency is needed.
    if data[:4] != b"DDS " or data[84:88] != b"DX10" or data[36:40] != b"ENF1":
        raise ValueError("Unsupported map texture format")
    count, = struct.unpack_from("<I", data, 28)
    offset = 148 + count * 8
    for mip in range(count):
        tag = data[148 + mip * 8:152 + mip * 8]
        size, = struct.unpack_from("<I", data, 152 + mip * 8)
        if mip == count - 1:
            if tag != b"COPY" or offset + size != len(data):
                raise ValueError("The full-resolution map mip must be uncompressed")
            header = bytearray(data[:148])
            struct.pack_into("<I", header, 28, 1)
            return Image.open(io.BytesIO(header + data[offset:offset + size])).convert("RGB")
        offset += size
    raise ValueError("Map texture has no mipmaps")


def roads(data, width, height):
    if data[:8] != b"TOPO\x01\x00\x00\x00":
        raise ValueError("Unsupported topography format")
    offset = 20
    while offset + 20 <= len(data):
        version, _, end, _ = struct.unpack_from("<4I", data, offset + 4)
        if end <= offset or end > len(data):
            raise ValueError("Invalid topography section bounds")
        if data[offset:offset + 4] == b"ROAD":
            break
        offset = end
    else:
        raise ValueError("No road geometry")
    if version != 2:
        raise ValueError("Expected ROAD version 2")
    # Eight class counts, LOD count, then each LOD's record count and meshes.
    counts = struct.unpack_from("<8I", data, offset + 20)
    lods, count = struct.unpack_from("<II", data, offset + 52)
    if not 1 <= lods <= 16 or count != sum(counts):
        raise ValueError("Invalid road LOD header")
    offset += 60
    result = []
    for _ in range(count):
        kind = data[offset]
        vertices, = struct.unpack_from("<I", data, offset + 1)
        offset += 5
        if kind > 7 or vertices < 4 or vertices % 4 or offset + vertices * 8 + 4 > end:
            raise ValueError("Invalid road mesh")
        points = list(struct.iter_unpack("<ff", data[offset:offset + vertices * 8]))
        offset += vertices * 8
        links, = struct.unpack_from("<I", data, offset)
        offset += 4 + links * 4
        if offset > end:
            raise ValueError("Invalid road links")
        line, widths = [], []
        previous = None
        for i in range(0, vertices, 4):
            a, b, c, d = points[i:i + 4]
            start = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
            finish = ((c[0] + d[0]) / 2, (c[1] + d[1]) / 2)
            for x, y in (start, finish):
                if not math.isfinite(x + y) or not (-10 <= x <= width + 10 and -10 <= y <= height + 10):
                    raise ValueError("Road lies outside terrain bounds")
            if previous is None:
                line.extend((round(start[0], 2), round(height - start[1], 2)))
            elif math.dist(previous, start) > 0.1:
                raise ValueError("Road strip is discontinuous; do not invent a connecting segment")
            line.extend((round(finish[0], 2), round(height - finish[1], 2)))
            widths.extend((math.dist(a, b), math.dist(c, d)))
            previous = finish
        result.append([kind, round(statistics.median(widths), 2), line])
    if collections.Counter(r[0] for r in result) != collections.Counter({i: n for i, n in enumerate(counts) if n}):
        raise ValueError("Road classes do not match the LOD header")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("addon", type=Path)
    args = parser.parse_args()
    meta = json.loads((args.addon / "meta").read_text(encoding="utf-8-sig"))["meta"]
    if meta["id"] != WORKSHOP_ID:
        raise ValueError("This is not the Conflict in Europe Serhiivka addon")
    version = meta["versions"][0]["version"]
    if not all(part.isdigit() for part in version.split(".")):
        raise ValueError("Invalid addon version")
    out = Path(__file__).resolve().parent.parent / "public" / "maps" / "cie-serhiivka" / version
    if out.exists():
        raise FileExistsError(f"Refusing to overwrite {out}")
    with (args.addon / "data.pak").open("rb") as file, mmap.mmap(file.fileno(), 0, access=mmap.ACCESS_READ) as data:
        entries = pak_entries(data)
        texture = asset(data, entries, IMAGE)
        topo = asset(data, entries, TOPO)
        terrain = asset(data, entries, TERRAIN)
    if terrain[:4] != b"FORM" or terrain[8:12] != b"TERR" or terrain[24:28] != b"HEAD":
        raise ValueError("Unsupported terrain header")
    columns, rows = struct.unpack_from("<II", terrain, 32)
    spacing, = struct.unpack_from("<f", terrain, 48)
    width, height = (columns - 1) * spacing, (rows - 1) * spacing
    image = map_image(texture)
    road_data = roads(topo, width, height)
    bounds = {"minX": 0, "minZ": 0, "maxX": width, "maxZ": height}
    base = f"/maps/cie-serhiivka/{version}"
    levels = []
    out.mkdir(parents=True)
    for z, divisor in enumerate((4, 2, 1)):
        raster = image if divisor == 1 else image.resize((image.width // divisor, image.height // divisor), Image.Resampling.LANCZOS)
        if z == 0:
            raster.save(out / "overview.webp", quality=88, method=6)
        cols, rows = math.ceil(raster.width / 512), math.ceil(raster.height / 512)
        levels.append({"z": z, "mPerPx": width / raster.width, "cols": cols, "rows": rows})
        for x in range(cols):
            folder = out / "tiles" / str(z) / str(x)
            folder.mkdir(parents=True)
            for y in range(rows):
                raster.crop((x * 512, y * 512, min((x + 1) * 512, raster.width), min((y + 1) * 512, raster.height))).save(folder / f"{y}.webp", quality=88, method=6)
    manifest = {
        "id": "serhiivka", "name": "Serhiivka · Conflict in Europe", "width": width, "height": height,
        "license": "APL-ND · © EU Conflict / Mirakuel",
        "sourceUrl": f"https://reforger.armaplatform.com/workshop/{WORKSHOP_ID}",
        "bounds": bounds,
        "layers": [{"id": "map", "label": "CIE satellite", "imageUrl": f"{base}/overview.webp", "tiles": {
            "tileSize": 512, "extent": bounds, "levels": levels, "url": f"{base}/tiles/{{z}}/{{x}}/{{y}}.webp"
        }}],
        "roadsUrl": f"{base}/roads.json", "namesUrl": None,
        "attribution": f"CIE Serhiivka v{version} by EU Conflict / Mirakuel. Map texture and roads from the same installed CIE addon ({WORKSHOP_ID}). Not the ArmaCalc variant.",
        "retrievedAt": meta["updatedAt"],
        "provenance": {"workshopId": WORKSHOP_ID, "version": version, "imageResource": IMAGE, "roadResource": TOPO, "terrainResource": TERRAIN,
            "imageSha256": hashlib.sha256(texture).hexdigest(), "roadsSha256": hashlib.sha256(topo).hexdigest(), "terrainSha256": hashlib.sha256(terrain).hexdigest()}
    }
    (out / "roads.json").write_text(json.dumps({"schema": 1, "roads": road_data}, separators=(",", ":")), encoding="utf8")
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf8")
    print(f"Exported CIE {version}: {width:g} × {height:g} m, {image.width} × {image.height} px, {len(road_data)} roads → {out}")


if __name__ == "__main__":
    main()
