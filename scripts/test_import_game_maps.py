"""Focused decoding/coordinate regressions; run with the importer's dependencies."""

import importlib.util
from pathlib import Path
import struct
import unittest

import lz4.block
from PIL import Image

spec = importlib.util.spec_from_file_location("game_maps", Path(__file__).with_name("import-game-maps.py"))
maps = importlib.util.module_from_spec(spec)
spec.loader.exec_module(maps)


def texture(width, height, pixels, compressed=False):
    header = bytearray(148)
    header[:4] = b"DDS "
    struct.pack_into("<7I", header, 4, 124, 0xA1007, height, width, len(pixels), 0, 1)
    header[36:40] = b"ENF1"
    struct.pack_into("<2I", header, 76, 32, 4)
    header[84:88] = b"DX10"
    struct.pack_into("<I", header, 108, 0x1000)
    struct.pack_into("<5I", header, 128, 28, 3, 0, 1, 0)
    if compressed:
        payload = bytearray(struct.pack("<I", len(pixels)))
        for offset in range(0, len(pixels), 65536):
            chunk = lz4.block.compress(pixels[offset:offset + 65536], store_size=False, dict=pixels[max(0, offset - 65536):offset])
            last = offset + 65536 >= len(pixels)
            payload.extend(struct.pack("<I", len(chunk) | (0x80000000 if last else 0)))
            payload.extend(chunk)
        tag = b"LZ4 "
    else:
        payload, tag = pixels, b"COPY"
    return bytes(header) + tag + struct.pack("<I", len(payload)) + payload


class NativeMapTests(unittest.TestCase):
    def test_dependent_mipmap_blocks_and_final_flag_preserve_pixels(self):
        first = bytes(((i * 73) ^ (i >> 8)) & 255 for i in range(65536))
        pixels = first + first
        expected = Image.frombytes("RGBA", (256, 128), pixels).convert("RGB")
        for compressed in (False, True):
            with self.subTest(compressed=compressed):
                encoded = texture(256, 128, pixels, compressed)
                self.assertEqual(maps.map_image(encoded).tobytes(), expected.tobytes())
                with self.assertRaises(ValueError):
                    maps.map_image(encoded[:-1])

    def test_grouped_localized_bases_keep_world_not_spawn_coordinates(self):
        layers = ['''$grp GenericEntity : "{0123456789ABCDEF}Base.et" {
 West {
  components {
   SCR_CampaignMilitaryBaseComponent "{GUID}" {
    m_sBaseName "#base"
    m_bCanBeHQ 1
   }
  }
  coords 100 20 300
  {
   SpawnPoint {
    coords 1 0 2
   }
  }
 }
 East {
  components {
   SCR_CampaignMilitaryBaseComponent {
    m_sBaseName "#base"
    m_bCanBeHQ 1
   }
  }
  coords 800 20 600
 }
}
GenericEntity {
 components {
  SCR_MapDescriptorComponent {
   DisplayName "Farm {North}"
  }
 }
 coords 450 5 200
}
''']
        strings = '''StringTableRuntime {
 Ids {
  "base"
 }
 Texts {
  "Main Operating Base"
 }
}
'''
        self.assertEqual(maps.places(layers, strings, 1024, 1024), [
            ["Main Operating Base", 0, 100, 300],
            ["Main Operating Base", 0, 800, 600],
            ["Farm {North}", 2, 450, 200],
        ])
        with self.assertRaises(KeyError):
            maps.places(layers, None, 1024, 1024)

    def test_terrain_tile_rows_and_pixels_are_both_north_up(self):
        header = bytearray(64)
        header[:4], header[8:12], header[24:28] = b"FORM", b"TERR", b"HEAD"
        struct.pack_into("<4If", header, 32, 5, 5, 3, 1, 1)
        assets = {"World/Terrain.terr": bytes(header)}
        for index in range(4):
            pixels = bytes(value for y in range(4) for x in range(4) for value in (index * 50, y * 40, x * 30, 255))
            assets[f"World/.Data/Terrain_{index}_supertexture.edds"] = texture(4, 4, pixels)
        class FixtureArchive:
            read = staticmethod(assets.__getitem__)
        image, width, height = maps.terrain_image(FixtureArchive(), "World/Terrain.terr")
        self.assertEqual((width, height), (4, 4))
        self.assertEqual(image.size, (8, 8))
        self.assertEqual(image.getpixel((0, 0)), (100, 120, 0))
        self.assertEqual(image.getpixel((7, 7)), (50, 0, 90))
        self.assertEqual(image.getpixel((0, 4)), (0, 120, 0))


if __name__ == "__main__":
    unittest.main()
