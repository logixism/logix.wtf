import { z } from "zod";
import type { MapCatalog, MapEntry, MapManifest, MapTileSet } from "../shared/maps";
import cieManifest from "../../public/maps/native/serhiivka/1.0.81-1/manifest.json";
import kolguevManifest from "../../public/maps/native/kolguev/26639613-1/manifest.json";
import udachneManifest from "../../public/maps/native/udachne/1.0.34-1/manifest.json";
import bakhmutManifest from "../../public/maps/native/bakhmut-skini/1.0.17-1/manifest.json";
import frontManifest from "../../public/maps/native/bakhmut-front/1.0.29-1/manifest.json";

const CIE_MAP: MapManifest = cieManifest;
const LOCAL_SUPPLEMENTS: Readonly<Record<string, MapManifest>> = {
  kolguev: kolguevManifest, udachne: udachneManifest,
  "bakhmut-skini": bakhmutManifest, "bakhmut-front": frontManifest,
};

const ORIGIN = "https://armacalc.app/";
const CACHE_SECONDS = 3600;
const MAX_JSON_BYTES = 16 * 1024 * 1024;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const positive = z.number().finite().positive();
const integer = z.number().int().nonnegative();
const boundsSchema = z.object({ minX: z.number(), maxX: z.number(), minZ: z.number(), maxZ: z.number() });
const registrySchema = z.object({
  default: z.string(),
  maps: z.array(z.object({
    id: z.string().regex(/^[a-z0-9-]+$/), name: z.string(), metadata: z.string(),
    worldSize: positive, worldSizeX: positive.optional(), worldSizeZ: positive.optional(),
    license: z.string().nullable().optional(),
  })).min(1),
});
const tileSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/), label: z.string().optional(),
  format: z.enum(["jpg", "jpeg", "png", "webp", "avif"]), tileSize: positive.int().max(2048),
  extent: boundsSchema, version: z.string().regex(/^[a-zA-Z0-9._-]+$/).optional(),
  levels: z.array(z.object({ z: integer, mPerPx: positive, cols: positive.int(), rows: positive.int(), path: z.string().optional() })).min(1),
  bundles: z.object({ index: z.string() }).optional(),
});
const metadataSchema = z.object({
  minX: z.number().finite(), minZ: z.number().finite(), width: positive.int(), height: positive.int(), spacing: positive,
  images: z.record(z.string(), z.string()), tileLayers: z.array(tileSchema).optional(),
  mapPicture: z.string().optional(), credits: z.string().optional(), mapSource: z.string().optional(),
  worldSource: z.object({ license: z.string().nullable().optional(), name: z.string().optional() }).passthrough().optional(),
  retrievedAt: z.string().optional(),
});
const bundleSchema = z.object({
  schema: z.literal(1), kind: z.literal("tile-bundles"), version: z.string(),
  tileSize: positive.int(), format: z.string(),
  bundles: z.array(z.object({ path: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/), bytes: positive.int() })),
  levels: z.array(z.object({ z: integer, cols: positive.int(), rows: positive.int(), t: z.array(integer) })),
});
type RawEntry = z.infer<typeof registrySchema>["maps"][number];
type RawTile = z.infer<typeof tileSchema>;

class MapError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

// Metadata is not an authority to fetch another host, even after a redirect.
function upstreamUrl(path: string): URL {
  if (!/^(maps|assets)\/[a-zA-Z0-9_./-]+$/.test(path) || path.split("/").some((p) => p === "." || p === ".." || !p)) {
    throw new MapError("Invalid upstream asset path", 502);
  }
  return new URL(path, ORIGIN);
}

async function boundedBody(response: Response, maximum: number): Promise<Uint8Array<ArrayBuffer>> {
  if (Number(response.headers.get("content-length")) > maximum) {
    await response.body?.cancel();
    throw new MapError("Upstream asset exceeds its size limit", 502);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new MapError("Upstream returned an empty body", 502);
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximum) throw new MapError("Upstream asset exceeds its size limit", 502);
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel();
    throw error;
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export function createMapService(fetcher: typeof fetch = fetch) {
  const cache = new Map<string, { promise: Promise<unknown>; expires: number; bytes: number }>();
  let cachedBytes = 0;
  const remove = (key: string) => { const old = cache.get(key); if (old) cachedBytes -= old.bytes; cache.delete(key); };
  async function upstream(path: string, headers?: HeadersInit) {
    const response = await fetcher(upstreamUrl(path), { headers, redirect: "error", signal: AbortSignal.timeout(20_000) });
    if (!response.ok) {
      await response.body?.cancel();
      throw new MapError(`ArmaCalc asset unavailable (${response.status})`, 502);
    }
    return response;
  }
  function json<T = unknown>(path: string, schema?: z.ZodType<T>): Promise<T> {
    const hit = cache.get(path);
    if (hit && hit.expires > Date.now()) return hit.promise as Promise<T>;
    remove(path);
    const entry = { expires: Date.now() + CACHE_SECONDS * 1000, bytes: 0, promise: Promise.resolve<unknown>(null) };
    entry.promise = (async () => {
      const bytes = await boundedBody(await upstream(path), MAX_JSON_BYTES);
      const raw: unknown = JSON.parse(new TextDecoder().decode(bytes));
      const value = schema ? schema.parse(raw) : raw;
      if (cache.get(path) === entry) {
        entry.bytes = bytes.byteLength;
        cachedBytes += entry.bytes;
        while (cachedBytes > MAX_CACHE_BYTES || cache.size > 48) remove(cache.keys().next().value!);
      }
      return value;
    })().catch((error: unknown) => { if (cache.get(path) === entry) remove(path); throw error; });
    cache.set(path, entry);
    return entry.promise as Promise<T>;
  }
  function mapEntry(entry: RawEntry): MapEntry {
    if (entry.id === CIE_MAP.id) {
      const { id, name, width, height, license, sourceUrl } = CIE_MAP;
      return { id, name, width, height, license, sourceUrl };
    }
    return {
      id: entry.id, name: entry.name, width: entry.worldSizeX ?? entry.worldSize,
      height: entry.worldSizeZ ?? entry.worldSize, license: entry.license ?? null,
      sourceUrl: `${ORIGIN}maps/${entry.id}/`,
    };
  }
  async function catalog(): Promise<MapCatalog> {
    const raw = await json("maps/index.json", registrySchema);
    return { default: raw.default, maps: raw.maps.map(mapEntry).sort((a, b) => a.name.localeCompare(b.name)) };
  }
  async function source(id: string) {
    const entry = (await json("maps/index.json", registrySchema)).maps.find((map) => map.id === id);
    if (!entry) throw new MapError("Unknown map", 404);
    return { entry, meta: await json(entry.metadata, metadataSchema) };
  }
  function tilesFor(tile: RawTile, id: string): MapTileSet {
    return { tileSize: tile.tileSize, extent: tile.extent, levels: tile.levels.map(({ z, mPerPx, cols, rows }) => ({ z, mPerPx, cols, rows })), url: `/api/maps/${id}/tiles/${tile.id}/{z}/{x}/{y}` };
  }
  async function manifest(id: string): Promise<MapManifest> {
    if (id === CIE_MAP.id) return CIE_MAP;
    const { entry, meta } = await source(id);
    const bounds = { minX: meta.minX, minZ: meta.minZ, maxX: meta.minX + (meta.width - 1) * meta.spacing, maxZ: meta.minZ + (meta.height - 1) * meta.spacing };
    const local = LOCAL_SUPPLEMENTS[id];
    if (local && (local.bounds.minX !== bounds.minX || local.bounds.minZ !== bounds.minZ || local.bounds.maxX !== bounds.maxX || local.bounds.maxZ !== bounds.maxZ)) {
      throw new MapError("Installed map assets no longer match this terrain's extent.", 502);
    }
    const layers = ["map", "relief", "satellite"].filter((layer) => meta.images[layer]).map((layer) => {
      const tile = meta.tileLayers?.find((tile) => tile.id === layer);
      return { id: layer, label: layer === "relief" ? "Relief" : layer === "satellite" || meta.mapPicture === "satellite" ? "Satellite" : "Map", imageUrl: `/api/maps/${id}/image/${layer}`, ...(tile ? { tiles: tilesFor(tile, id) } : {}) };
    });
    if (local) layers.push(...local.layers);
    return {
      ...mapEntry(entry), width: bounds.maxX - bounds.minX, height: bounds.maxZ - bounds.minZ, bounds,
      license: meta.worldSource?.license ?? entry.license ?? null,
      layers,
      roadsUrl: meta.images.roads ? `/api/maps/${id}/roads` : null,
      namesUrl: local?.namesUrl ?? (meta.images.names ? `/api/maps/${id}/names` : null),
      zonesUrl: local?.zonesUrl ?? null,
      attribution: [meta.credits ?? "Map data via ArmaCalc", local?.namesUrl ? `Places: ${local.attribution} (${local.license ?? "license unspecified"})` : null].filter(Boolean).join(". "),
      retrievedAt: meta.retrievedAt ?? null,
    };
  }
  function headers(type: string) {
    return { "Content-Type": type, "Cache-Control": `public, max-age=${CACHE_SECONDS}`, "X-Robots-Tag": "noindex, nofollow", "X-Content-Type-Options": "nosniff" };
  }
  const reply = (value: unknown) => new Response(JSON.stringify(value), { headers: headers("application/json") });
  async function handle(path: string): Promise<Response> {
    try {
      if (path === "catalog") return reply(await catalog());
      const parts = path.split("/");
      const [id, action, layer, zText, xText, yText] = parts;
      if (!id || !/^[a-z0-9-]+$/.test(id)) throw new MapError("Unknown map", 404);
      if (parts.length === 1) return reply(await manifest(id));
      // CIE assets are versioned static files. Never mix in the other variant's roads or tiles.
      if (id === CIE_MAP.id) throw new MapError("Unknown map asset", 404);
      if (!(parts.length === 2 && (action === "roads" || action === "names")) && !(parts.length === 3 && action === "image") && !(parts.length === 6 && action === "tiles")) throw new MapError("Unknown map asset", 404);
      const { meta } = await source(id);
      if (action === "roads" || action === "names") {
        const file = meta.images[action];
        if (!file) throw new MapError(`No ${action} data for this map`, 404);
        return reply(await json(file));
      }
      if (!layer || !["map", "relief", "satellite"].includes(layer)) throw new MapError("Unknown map layer", 404);
      if (action === "image") {
        const file = meta.images[layer];
        if (!file) throw new MapError("No image for this layer", 404);
        const image = await upstream(file);
        const type = image.headers.get("content-type") ?? "";
        if (!/^image\/(jpeg|png|webp|avif)(;|$)/.test(type)) { await image.body?.cancel(); throw new MapError("Invalid upstream image", 502); }
        return new Response(image.body, { headers: headers(type) });
      }
      if (![zText, xText, yText].every((v) => v && /^\d{1,6}$/.test(v))) throw new MapError("Invalid tile coordinates", 400);
      const [z, x, y] = [Number(zText), Number(xText), Number(yText)];
      const tile = meta.tileLayers?.find((t) => t.id === layer);
      const level = tile?.levels.find((l) => l.z === z);
      if (!tile || !level || x >= level.cols || y >= level.rows) throw new MapError("Tile outside map", 404);
      const mime = `image/${tile.format === "jpg" ? "jpeg" : tile.format}`;
      if (!tile.bundles) {
        if (!level.path) throw new MapError("Tile path unavailable", 502);
        const file = level.path.replaceAll("{v}", tile.version ?? "").replaceAll("{z}", String(z)).replaceAll("{x}", String(x)).replaceAll("{y}", String(y));
        const response = await upstream(file);
        return new Response(response.body, { headers: headers(mime) });
      }
      const indexPath = tile.bundles.index.replaceAll("{v}", tile.version ?? "");
      const index = await json(indexPath, bundleSchema);
      const table = index.levels.find((l) => l.z === z);
      if (index.version !== tile.version || index.tileSize !== tile.tileSize || index.format !== tile.format || !table || table.cols !== level.cols || table.rows !== level.rows || table.t.length !== level.cols * level.rows * 3) throw new MapError("Tile index does not match map", 502);
      const i = (y * level.cols + x) * 3;
      const bundle = index.bundles[table.t[i]!];
      const offset = table.t[i + 1]!;
      const length = table.t[i + 2]!;
      if (!bundle || length < 1 || length > 2 * 1024 * 1024 || offset + length > bundle.bytes) throw new MapError("Invalid tile range", 502);
      const file = indexPath.slice(0, indexPath.lastIndexOf("/") + 1) + bundle.path;
      const response = await upstream(file, { Range: `bytes=${offset}-${offset + length - 1}` });
      if (response.status !== 206 || response.headers.get("content-range") !== `bytes ${offset}-${offset + length - 1}/${bundle.bytes}`) {
        await response.body?.cancel();
        throw new MapError("Upstream did not honor the tile range", 502);
      }
      const bytes = await boundedBody(response, length);
      if (bytes.byteLength !== length) throw new MapError("Incomplete map tile", 502);
      return new Response(bytes, { headers: headers(mime) });
    } catch (error) {
      const status = error instanceof MapError ? error.status : error instanceof Error && error.name === "TimeoutError" ? 504 : 502;
      const message = error instanceof MapError ? error.message : status === 504 ? "ArmaCalc timed out. Try again." : "Could not load map data from ArmaCalc. Try again.";
      return new Response(JSON.stringify({ error: message }), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" } });
    }
  }
  return { handle };
}

export const mapService = createMapService();
