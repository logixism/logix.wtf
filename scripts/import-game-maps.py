"""Export native map imagery and named locations from installed Reforger packages.

Run with Pillow 13.0.0 and lz4 4.4.5; see README for source directories.
Exports are versioned and never overwrite an existing directory.
PAK layout: https://github.com/rvost/PakInspector/blob/main/formats/pak.ksy
Assets retain their creators' licenses, not this site's code license.
"""

import argparse
import collections
import hashlib
from contextlib import ExitStack
import io
import json
import math
import mmap
from pathlib import Path
import re
import statistics
import struct
import zlib

import lz4.block
from PIL import Image

PROFILES = {
    "serhiivka": {
        "workshopId": "64F2E3033F56D942", "name": "Serhiivka · Conflict in Europe",
        "credit": "EU Conflict / Mirakuel", "license": "APL-ND",
        "terrain": "World/Terrain2/Terrain2.terr", "image": "World/Serhiivka_BG.edds",
        "roads": "World/CIE_Serhiivka_Conflict.topo",
        "places": ["World/CIE_Serhiivka_Conflict_Layers/Bases.layer"],
        "zones": ["World/CIE_Serhiivka_Conflict_Layers/default_conflict.layer"],
        "strings": "Localization/CIE_Serhiivka_Loc.en_us.conf",
    },
    "kolguev": {
        "name": "Kolguev", "credit": "Bohemia Interactive", "license": None,
        "terrain": "worlds/Cain/Terrain/Terrain.terr", "places": [],
    },
    "udachne": {
        "workshopId": "6530BECA1273AEAB", "credit": "EU Conflict", "license": "APL-ND",
        "width": 10240, "height": 5120,
        "places": ["worlds/CIE_Udachne_Conflict_Layers/ConflictBases.layer"],
        "zones": ["worlds/CIE_Udachne_Conflict_Layers/ConflictBases.layer"],
        "strings": "Localization/CIE_Udachne_Localization.en_us.conf",
    },
    "bakhmut-skini": {
        "workshopId": "69D310816D6D5EBF", "credit": "Skini / CIE Team", "license": "Custom license",
        "width": 10240, "height": 10240, "places": ["Worlds/BakhmutConf_Layers/Bases.layer"],
        "zones": ["Worlds/BakhmutConf_Layers/NorthMain.layer", "Worlds/BakhmutConf_Layers/SouthMain.layer"],
    },
    "bakhmut-front": {
        "workshopId": "6ABCC746D526376E", "credit": "LuckyGames", "license": "Custom license",
        "width": 6400, "height": 6400,
        "places": ["Worlds/LG_BAKHMUTFRONT_Layers/B_MB.layer", "Worlds/LG_BAKHMUTFRONT_Layers/C_poins.layer"],
    },
}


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
    # ENF1 mipmaps are stored smallest-first. LZ4 blocks share a 64 KiB dictionary.
    if data[:4] != b"DDS " or data[84:88] != b"DX10" or data[36:40] != b"ENF1":
        raise ValueError("Unsupported map texture format")
    count, = struct.unpack_from("<I", data, 28)
    if not 1 <= count <= 32:
        raise ValueError("Invalid mipmap count")
    offset = 148 + count * 8
    for mip in range(count - 1):
        offset += struct.unpack_from("<I", data, 152 + mip * 8)[0]
    tag = data[148 + (count - 1) * 8:152 + (count - 1) * 8]
    size, = struct.unpack_from("<I", data, 152 + (count - 1) * 8)
    if offset + size != len(data):
        raise ValueError("Incomplete full-resolution mipmap")
    payload = data[offset:]
    if tag == b"LZ4 ":
        expected, = struct.unpack_from("<I", payload)
        width, height = struct.unpack_from("<II", data, 12)
        if expected > width * height * 4 or expected == 0:
            raise ValueError("Invalid decoded mipmap size")
        decoded = bytearray(expected)
        source, target = 4, 0
        while source < len(payload):
            length, = struct.unpack_from("<I", payload, source)
            length &= 0x7fffffff  # The high bit marks the final block, not its size.
            source += 4
            if not length or source + length > len(payload) or target >= expected:
                raise ValueError("Invalid LZ4 block bounds")
            chunk = lz4.block.decompress(
                payload[source:source + length], uncompressed_size=min(65536, expected - target),
                dict=memoryview(decoded)[max(0, target - 65536):target],
            )
            decoded[target:target + len(chunk)] = chunk
            source += length
            target += len(chunk)
        if target != expected:
            raise ValueError("Incomplete decoded mipmap")
        payload = decoded
    elif tag != b"COPY":
        raise ValueError(f"Unsupported mipmap compression: {tag!r}")
    header = bytearray(data[:148])
    struct.pack_into("<I", header, 28, 1)
    return Image.open(io.BytesIO(header + payload)).convert("RGB")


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


class Archive:
    def __init__(self, paths):
        self.files = ExitStack()
        self.entries = {}
        self.hashes = {}
        try:
            for path in paths:
                file = self.files.enter_context(path.open("rb"))
                data = self.files.enter_context(mmap.mmap(file.fileno(), 0, access=mmap.ACCESS_READ))
                for name, record in pak_entries(data).items():
                    if name in self.entries:
                        raise ValueError(f"Duplicate resource: {name}")
                    self.entries[name] = data, record
        except BaseException:
            self.files.close()
            raise

    def read(self, name):
        data, record = self.entries[name]
        value = asset(data, {name: record}, name)
        self.hashes[name] = hashlib.sha256(value).hexdigest()
        return value

    def close(self):
        self.files.close()


def config_blocks(text):
    """Read Enfusion text blocks without treating quoted resource GUIDs as braces."""
    root = {"header": [], "lines": [], "children": []}
    stack, line = [root], []
    for token in re.findall(r'"(?:\\.|[^"\\])*"|//[^\n]*|\n|[{}]|[^\s{}"]+', text):
        if token.startswith("//"):
            continue
        if token == "{":
            node = {"header": line, "lines": [], "children": []}
            stack[-1]["children"].append(node)
            stack.append(node)
            line = []
        elif token in ("\n", "}"):
            if line:
                stack[-1]["lines"].append(line)
                line = []
            if token == "}":
                if len(stack) == 1:
                    raise ValueError("Unmatched configuration brace")
                stack.pop()
        else:
            line.append(json.loads(token) if token.startswith('"') else token)
    if len(stack) != 1 or line:
        raise ValueError("Incomplete configuration")
    return root


def property_value(node, name):
    return next((line[1:] for line in node["lines"] if line[0] == name), None)


def places(layer_texts, localization, width, height):
    translations = {}
    if localization:
        table = config_blocks(localization)["children"][0]
        sections = {child["header"][0]: child["lines"] for child in table["children"]}
        ids, texts = sections["Ids"], sections["Texts"]
        if len(ids) != len(texts) or any(len(row) != 1 for row in ids + texts):
            raise ValueError("Invalid localization table")
        translations = {key[0]: value[0] for key, value in zip(ids, texts)}
    result, seen = [], set()
    for text in layer_texts:
        root = config_blocks(text)
        entities = []
        for node in root["children"]:
            entities.extend(node["children"] if node["header"][:1] == ["$grp"] else [node])
        for entity in entities:
            components = next((child for child in entity["children"] if child["header"] == ["components"]), None)
            if components is None:
                continue
            label, rank = None, 2
            for component in components["children"]:
                if component["header"][:1] == ["SCR_CampaignMilitaryBaseComponent"]:
                    label = property_value(component, "m_sBaseName")
                    rank = 0 if property_value(component, "m_bCanBeHQ") == ["1"] else 2
                elif component["header"][:1] == ["SCR_MapDescriptorComponent"] and not label:
                    label = property_value(component, "DisplayName")
            if not label or not label[0].strip():
                continue
            name = label[0].strip()
            if name.startswith("#"):
                name = translations[name[1:]]
            position = property_value(entity, "coords")
            if position is None or len(position) != 3:
                raise ValueError(f"Named location has no world position: {name}")
            x, _, z = map(float, position)
            if not math.isfinite(x + z) or not (0 <= x <= width and 0 <= z <= height):
                raise ValueError(f"Named location outside terrain: {name}")
            point = (name, round(x, 2), round(z, 2))
            if point not in seen:
                result.append([name, rank, point[1], point[2]])
                seen.add(point)
    return sorted(result, key=lambda place: (place[1], place[0], place[2], place[3]))


def cie_zones(layer_texts):
    """Export placed boundaries, not guesses about which HQs are active this round."""
    result = []
    circle_types = {"CIE_SafeZoneDenyEntity": "deny", "CIE_SafeZoneProtectEntity": "protect"}

    def world_point(position, chain):
        point = list(map(float, position))
        if len(point) != 3 or not all(map(math.isfinite, point)):
            raise ValueError("Invalid zone position")
        for node, _ in chain:
            angles = property_value(node, "angles") or ["0", "0", "0"]
            scale = property_value(node, "scale") or ["1"]
            # Current CIE boundaries use translations only. Fail rather than misplace
            # a future rotated/scaled boundary using an assumed engine Euler order.
            if any(float(angle) % 360 != 0 for angle in angles) or any(float(value) != 1 for value in scale):
                raise ValueError("Rotated or scaled CIE zone needs a world-transform import")
            origin = list(map(float, property_value(node, "coords") or ["0", "0", "0"]))
            if len(origin) != 3 or not all(map(math.isfinite, origin)):
                raise ValueError("Invalid zone origin")
            for axis in range(3):
                point[axis] += origin[axis]
        return {"x": round(point[0], 3), "z": round(point[2], 3)}

    def walk(node, chain=(), inherited_type=None):
        header = node["header"]
        if header[:1] == ["$grp"]:
            for child in node["children"]:
                walk(child, chain + ((node, None),), header[1])
            return
        kind = inherited_type or (header[0] if header else None)
        current = chain + ((node, kind),)
        if kind in circle_types:
            value = property_value(node, "SphereRadius")
            if value is None or len(value) != 1:
                raise ValueError("CIE zone must specify its radius explicitly")
            radius = float(value[0])
            if not math.isfinite(radius) or radius <= 0:
                raise ValueError("Invalid CIE zone radius")
            result.append({"kind": circle_types[kind], "center": world_point((0, 0, 0), current), "radius": radius})
        elif kind == "CIE_RedLineEntity":
            parent_index = next((i for i in range(len(chain) - 1, -1, -1) if chain[i][1] == "PolylineShapeEntity"), None)
            if parent_index is None:
                raise ValueError("CIE red line has no parent polyline")
            shape = chain[parent_index][0]
            if id(shape) not in line_nodes:
                points = next((child for child in shape["children"] if child["header"] == ["Points"]), None)
                if points is None or len(points["children"]) < 2:
                    raise ValueError("CIE red line has no usable points")
                positions = [property_value(child, "Position") for child in points["children"]]
                if any(position is None for position in positions):
                    raise ValueError("CIE red line point has no position")
                result.append({"kind": "red-line", "points": [world_point(position, chain[:parent_index + 1]) for position in positions]})
                line_nodes.add(id(shape))
        for child in node["children"]:
            walk(child, current)

    for text in layer_texts:
        line_nodes = set()
        walk(config_blocks(text))
    result.sort(key=lambda zone: {"deny": 0, "protect": 1, "red-line": 2}[zone["kind"]])
    return result


def zone_document(archive, profile, version):
    paths = profile.get("zones")
    if not paths:
        return None
    geometry = cie_zones([archive.read(path).decode("utf8") for path in paths])
    if not geometry:
        raise ValueError("Configured scenario has no CIE zones")
    return {"schema": 1, "zones": geometry, "source": {
        "workshopId": profile["workshopId"], "version": version,
        "resources": {path: archive.hashes[path] for path in paths},
    }}


def terrain_image(archive, resource):
    terrain = archive.read(resource)
    if terrain[:4] != b"FORM" or terrain[8:12] != b"TERR" or terrain[24:28] != b"HEAD":
        raise ValueError("Unsupported terrain header")
    columns, rows, patch_vertices, patches, spacing = struct.unpack_from("<4If", terrain, 32)
    cells = (patch_vertices - 1) * patches
    if cells <= 0 or (columns - 1) % cells or (rows - 1) % cells:
        raise ValueError("Terrain tiles do not cover its extent")
    cols, rows = (columns - 1) // cells, (rows - 1) // cells
    stem = resource.rsplit("/", 1)[-1][:-5]
    prefix = resource.rsplit("/", 1)[0] + f"/.Data/{stem}_"
    image = None
    for index in range(cols * rows):
        tile = map_image(archive.read(f"{prefix}{index}_supertexture.edds"))
        if image is None:
            size = tile.width
            image = Image.new("RGB", (cols * size, rows * size))
        if tile.size != (size, size):
            raise ValueError("Terrain texture dimensions differ")
        # File indices and pixels both run south-to-north; the viewer is north-up.
        image.paste(tile.transpose(Image.Transpose.FLIP_TOP_BOTTOM), (index % cols * size, (rows - 1 - index // cols) * size))
        tile.close()
    return image, cols * cells * spacing, rows * cells * spacing


def export_layer(image, out, base, layer_id, label, width, bounds):
    folder = out / layer_id
    folder.mkdir()
    maximum = max(0, math.ceil(math.log2(max(image.size) / 2048)))
    levels = []
    for z in range(maximum + 1):
        divisor = 2 ** (maximum - z)
        raster = image if divisor == 1 else image.resize((image.width // divisor, image.height // divisor), Image.Resampling.LANCZOS)
        if z == 0:
            raster.save(folder / "overview.webp", quality=88, method=6)
        cols, rows = math.ceil(raster.width / 512), math.ceil(raster.height / 512)
        levels.append({"z": z, "mPerPx": width / raster.width, "cols": cols, "rows": rows})
        for x in range(cols):
            tile_folder = folder / "tiles" / str(z) / str(x)
            tile_folder.mkdir(parents=True)
            for y in range(rows):
                tile = raster.crop((x * 512, y * 512, min((x + 1) * 512, raster.width), min((y + 1) * 512, raster.height)))
                tile.save(tile_folder / f"{y}.webp", quality=88, method=6)
                tile.close()
        if raster is not image:
            raster.close()
    return {"id": layer_id, "label": label, "imageUrl": f"{base}/{layer_id}/overview.webp", "tiles": {
        "tileSize": 512, "extent": bounds, "levels": levels, "url": f"{base}/{layer_id}/tiles/{{z}}/{{x}}/{{y}}.webp"
    }}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("map", choices=PROFILES)
    parser.add_argument("source", type=Path, help="Addon directory, or the game installation for Kolguev")
    parser.add_argument("--version", help="Steam build ID for the base game")
    parser.add_argument("--zones-only", action="store_true", help="Add a missing zones.json to an existing matching export without re-encoding imagery")
    args = parser.parse_args()
    profile = PROFILES[args.map]
    workshop_id = profile.get("workshopId")
    if workshop_id:
        meta = json.loads((args.source / "meta").read_text(encoding="utf-8-sig"))["meta"]
        if meta["id"] != workshop_id:
            raise ValueError("The addon does not match the selected map profile")
        version, retrieved = meta["versions"][0]["version"], meta["updatedAt"]
        paths = sorted(args.source.glob("*.pak"))
        source_url = f"https://reforger.armaplatform.com/workshop/{workshop_id}"
    else:
        if not args.version:
            parser.error("--version must identify the installed Steam build")
        version, retrieved = args.version, None
        paths = sorted((args.source / "addons" / "data").glob("worlds*.pak"))
        source_url = "https://reforger.armaplatform.com/"
    if not re.fullmatch(r"\d+(?:\.\d+)*", version) or not paths:
        raise ValueError("Invalid source version or no game packages")
    # Export revision is separate from the original game's/addon's version.
    revision = f"{version}-1"
    out = Path(__file__).resolve().parent.parent / "public" / "maps" / "native" / args.map / revision
    if out.exists() and not args.zones_only:
        raise FileExistsError(f"Refusing to overwrite {out}")
    base = f"/maps/native/{args.map}/{revision}"
    archive = Archive(paths)
    try:
        zone_data = zone_document(archive, profile, version)
        if args.zones_only:
            if zone_data is None:
                raise ValueError("This map has no configured CIE zones")
            existing = json.loads((out / "manifest.json").read_text(encoding="utf8"))
            if existing["id"] != args.map or existing["provenance"]["version"] != version or existing["provenance"]["workshopId"] != workshop_id:
                raise ValueError("Zone source does not match the existing map export")
            with (out / "zones.json").open("x", encoding="utf8") as file:
                json.dump(zone_data, file, ensure_ascii=False, separators=(",", ":"))
                file.write("\n")
            print(f"Exported {args.map}: {len(zone_data['zones'])} static CIE boundaries → {out / 'zones.json'}")
            return
        terrain = None
        if profile.get("terrain"):
            terrain, width, height = terrain_image(archive, profile["terrain"])
        else:
            width, height = profile["width"], profile["height"]
        bounds = {"minX": 0, "minZ": 0, "maxX": width, "maxZ": height}
        labels = places(
            [archive.read(path).decode("utf8") for path in profile["places"]],
            archive.read(profile["strings"]).decode("utf8") if profile.get("strings") else None,
            width, height,
        )
        road_data = roads(archive.read(profile["roads"]), width, height) if profile.get("roads") else None
        out.mkdir(parents=True)
        layers = []
        if profile.get("image"):
            image = map_image(archive.read(profile["image"]))
            layers.append(export_layer(image, out, base, "map", "Satellite", width, bounds))
            image.close()
        if terrain is not None:
            layers.append(export_layer(terrain, out, base, "terrain", "Terrain", width, bounds))
            print(f"{args.map}: native ground {terrain.width} × {terrain.height} px")
            terrain.close()
        if labels:
            (out / "names.json").write_text(json.dumps({"schema": 1, "names": labels}, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf8")
        if road_data is not None:
            (out / "roads.json").write_text(json.dumps({"schema": 1, "roads": road_data}, separators=(",", ":")) + "\n", encoding="utf8")
        if zone_data is not None:
            (out / "zones.json").write_text(json.dumps(zone_data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf8")
        manifest = {
            "id": args.map, "name": profile.get("name", args.map), "width": width, "height": height,
            "license": profile["license"], "sourceUrl": source_url, "bounds": bounds, "layers": layers,
            "roadsUrl": f"{base}/roads.json" if road_data is not None else None,
            "namesUrl": f"{base}/names.json" if labels else None,
            "zonesUrl": f"{base}/zones.json" if zone_data is not None else None,
            "attribution": f"{profile['credit']} · {version}", "retrievedAt": retrieved,
            "provenance": {"workshopId": workshop_id, "version": version, "exportRevision": 1,
                "resources": archive.hashes},
        }
        (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
        print(f"Exported {args.map}: {width:g} × {height:g} m, {len(labels)} named locations → {out}")
    finally:
        archive.close()


if __name__ == "__main__":
    main()
