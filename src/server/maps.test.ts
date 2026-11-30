import { describe, expect, test } from "bun:test";
import { createMapService } from "./maps";

function fixture(options: { image?: string; rangeIgnored?: boolean; failFirst?: boolean } = {}) {
  const calls: { url: string; range: string | null }[] = [];
  let failed = false;
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), range = new Headers(init?.headers).get("range"); calls.push({ url, range });
    const path = new URL(url).pathname;
    if (options.failFirst && !failed) { failed = true; return new Response("down", { status: 503 }); }
    if (path === "/maps/index.json") return Response.json({ default: "test", maps: [{ id: "test", name: "Test", metadata: "assets/meta.json", worldSize: 10240, worldSizeX: 10240, worldSizeZ: 5120, license: null }] });
    if (path === "/assets/meta.json") return Response.json({ minX: 100, minZ: 200, width: 5121, height: 2561, spacing: 2, images: { map: options.image ?? "assets/image.jpg" }, tileLayers: [{ id: "map", format: "jpg", tileSize: 512, version: "abc", extent: { minX: 100, minZ: 200, maxX: 10340, maxZ: 5320 }, levels: [{ z: 0, mPerPx: 20, cols: 1, rows: 1 }], bundles: { index: "assets/tiles/{v}/index.json" } }] });
    if (path === "/assets/tiles/abc/index.json") return Response.json({ schema: 1, kind: "tile-bundles", version: "abc", tileSize: 512, format: "jpg", bundles: [{ path: "part.bin", bytes: 100 }], levels: [{ z: 0, cols: 1, rows: 1, t: [0, 12, 4] }] });
    if (path === "/assets/tiles/abc/part.bin") return new Response(new Uint8Array([255, 216, 255, 217]), { status: options.rangeIgnored ? 200 : 206, headers: { "content-range": "bytes 12-15/100" } });
    return new Response("image", { headers: { "content-type": "image/jpeg" } });
  }) as typeof fetch;
  return { service: createMapService(fetcher), calls };
}

describe("map source boundary", () => {
  test("preserves rectangular bounds and unknown license", async () => {
    const { service } = fixture();
    const response = await service.handle("test");
    const map = await response.json();
    expect(map.width).toBe(10240); expect(map.height).toBe(5120);
    expect(map.bounds).toEqual({ minX: 100, minZ: 200, maxX: 10340, maxZ: 5320 });
    expect(map.license).toBeNull();
  });
  test("replaces Serhiivka's extent and source without mixing legacy road data", async () => {
    const service = createMapService((async (_input: string | URL | Request) => Response.json({
      default: "serhiivka",
      maps: [{ id: "serhiivka", name: "Serhiivka", metadata: "maps/serhiivka/terrain-metadata.json", worldSize: 20480 }],
    })) as typeof fetch);
    const catalog = await (await service.handle("catalog")).json();
    const map = await (await service.handle("serhiivka")).json();
    expect(catalog.maps[0].width).toBe(10240);
    expect(map.bounds).toEqual({ minX: 0, minZ: 0, maxX: 10240, maxZ: 10240 });
    expect(map.sourceUrl).toBe("https://reforger.armaplatform.com/workshop/64F2E3033F56D942");
    expect(map.layers[0].imageUrl).toStartWith("/maps/cie-serhiivka/");
    expect(map.roadsUrl.slice(0, map.roadsUrl.lastIndexOf("/"))).toBe(map.layers[0].imageUrl.slice(0, map.layers[0].imageUrl.lastIndexOf("/")));
    expect((await service.handle("serhiivka/roads")).status).toBe(404);
    expect((await service.handle("serhiivka/tiles/map/0/0/0")).status).toBe(404);
  });
  test("fetches only the exact byte range of an in-bounds tile", async () => {
    const { service, calls } = fixture();
    const tile = await service.handle("test/tiles/map/0/0/0");
    expect(tile.status).toBe(200);
    expect(tile.headers.get("content-type")).toBe("image/jpeg");
    expect([...new Uint8Array(await tile.arrayBuffer())]).toEqual([255, 216, 255, 217]);
    expect(calls.at(-1)?.range).toBe("bytes=12-15");
    expect((await service.handle("test/tiles/map/0/1/0")).status).toBe(404);
    expect(calls.filter((call) => call.range).length).toBe(1);
  });
  test("refuses servers that ignore a byte range", async () => {
    expect((await fixture({ rangeIgnored: true }).service.handle("test/tiles/map/0/0/0")).status).toBe(502);
  });
  test("blocks foreign hosts and traversal supplied by metadata", async () => {
    for (const image of ["https://evil.example/a.jpg", "maps/../../secret.jpg", "//evil.example/a.jpg"]) {
      const { service, calls } = fixture({ image });
      expect((await service.handle("test/image/map")).status).toBe(502);
      expect(calls.every((call) => new URL(call.url).hostname === "armacalc.app")).toBe(true);
      expect(calls.some((call) => call.url.endsWith("secret.jpg"))).toBe(false);
    }
  });
  test("does not retain failed requests in the cache", async () => {
    const { service } = fixture({ failFirst: true });
    expect((await service.handle("catalog")).status).toBe(502);
    const recovered = await service.handle("catalog");
    expect(recovered.status).toBe(200);
    expect((await recovered.json()).maps[0].name).toBe("Test");
  });
});
