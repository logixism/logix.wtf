# logix.wtf

Astro SSR site with Material 3 Expressive web components. Use Bun **1.4.4**, matching `packageManager` and both Docker stages. Install with `bun install --frozen-lockfile`; run `bun run dev` or build with `bun run build`.

## Unlisted map viewer

Open `/maps` directly. Nothing on the homepage links to it. The page and map API send `X-Robots-Tag: noindex, nofollow`; the page also includes a robots meta tag. This discourages indexing, not access: the URL is not authenticated.

The viewer reads the complete live catalog from `https://armacalc.app/maps/index.json` (21 maps at implementation), replacing its Serhiivka entry with the Conflict in Europe variant described below. Select a map, pan or pinch/scroll to zoom, switch imagery, toggle roads/place names/a 1 km grid, search available place names, fit the map or use fullscreen. `?map=<catalog-id>` preserves the selected map. Coordinates are east/north in game-world metres, not real geographic coordinates or abbreviated grid labels.

ArmaCalc images, names and roads load on demand through fixed-origin `/api/maps` endpoints. Detailed imagery uses validated byte ranges from tile bundles, not downloads of entire bundles. Terrain height, collision and artillery assets are not loaded by the viewer. Metadata/index requests share a bounded one-hour in-memory cache; successful HTTP responses cache for one hour. Upstream outages show errors and a reload action rather than fabricated data. Only the CIE replacement is bundled locally.

### Driving assistance

Set A and B by clicking the map or entering coordinates. Use **Update position** to manually mark progress; remaining distance and the next instruction are recalculated along the route. There is no GPS or game telemetry. Set A again to replan from an off-route position.

Routes favor clarity rather than shortest distance. Cost is physical length weighted by exported road width: at least 6 m: 1×; at least 4.5 m: 1.2×; at least 3.5 m: 1.7×; narrower: 2.5×. Junction turns over 25° add 60 plus the turn angle in equivalent metres; immediate reversals cost 300. Displayed distances are actual road lengths, not costs. No speed or ETA is inferred.

The graph excludes exported type-5 trails and roads narrower than 2.5 m. Endpoint contacts within 3 m can join another road segment; arbitrary crossings do not automatically become junctions. Start/end positions project onto road segments within 150 m. Off-road approach distances are reported separately and are not claimed as driveable. Disconnected road networks return an error, never a straight-line substitute. Positions over 50 m off route are flagged; their distances refer to the nearest point on the planned route.

Width is only a proxy for legibility. The source has no verified bridge levels, one-way restrictions, road condition, dynamic blockages or vehicle clearance. All edges are treated as two-way. A junction inferred from 2D geometry can still be wrong in the game. Maps without exported road geometry remain fully viewable but have no navigator. At implementation these were Avdiivka, Kolguev, Orlivka, Saigon and Texas Border.

### Sources and rights

Map imagery and geometry belong to their original creators. The page retains upstream credits, data date, declared license and a link to each source map. The upstream catalog mixes APL, APL-SA, APL-ND, custom and undeclared licenses; availability is not a blanket redistribution license. No upstream application scripts are copied. Review each map's terms before changing hosting, redistribution or commercial use.

### Conflict in Europe Serhiivka

`/maps?map=serhiivka` uses **CIE Serhiivka**, workshop [`64F2E3033F56D942`](https://reforger.armaplatform.com/workshop/64F2E3033F56D942), version **1.0.81**, by EU Conflict / Mirakuel, declared **APL-ND**. This is not ArmaCalc's Serhiivka with a different label.

`public/maps/cie-serhiivka/1.0.81/` contains a 1280px overview, three tile levels up to the original 5120px texture, and 306 road polylines from the same installed addon. The terrain header establishes a 10,240 × 10,240 m extent. Roads come from `World/CIE_Serhiivka_Conflict.topo`; the image is `World/Serhiivka_BG.edds`. Topography's south-positive coordinate is converted to north-positive world metres. Widths are measured from the road strips, not guessed from road classes. Place names are unavailable in this export; names from the other Serhiivka are deliberately not substituted.

The generated manifest records the exact resources, version, workshop link and source SHA-256 hashes. The original package is not committed. To export a newer installed version:

```sh
uv run --no-project --with pillow==13.0.0 scripts/import-cie-map.py "<CIESerhiivka_64F2E3033F56D942 addon directory>"
```

The importer refuses to overwrite an existing version. Review road/image alignment, update the pinned manifest import in `src/server/maps.ts`, and remove the obsolete export when replacing a version. No automatic mod downloads or background updates. APL-ND is not a blanket permission to modify or commercially redistribute the map; preserve the attribution and review the authors' terms before public redistribution. The code's license does not relicense these assets.

### Implementation and checks

- `src/pages/maps.astro`, `src/client/maps.ts`, `src/maps.css`: M3E page and Leaflet world-coordinate viewer.
- `src/server/maps.ts`, `src/pages/api/maps/[...path].ts`: fixed-origin source adapter, bounds validation, caching and tile range handling.
- `src/shared/map-routing.ts`, `src/client/map-route-worker.ts`: clear-route search off the main thread and route progress.
- `src/shared/maps.ts`: shared map and route contracts.

Run `bun test src/shared/map-routing.test.ts src/server/maps.test.ts` for isolated geometry/routing and proxy-boundary tests. `bun run build` compiles the Astro page and worker. For visual verification, visit `/maps` on desktop and mobile, plan a connected route, update position, change maps/layers, and zoom until detail tiles load. CSP permits same-origin workers; no external asset hosts need to be added for the viewer.

After editing local environment variables, restart the Astro daemon with `bun run dev stop` then `bun run dev --host 127.0.0.1 --port 4321`.

## Deployment

Docker pins `oven/bun:1.4.4-slim` for dependency installation and runtime. Both full and production-only installs keep `--frozen-lockfile` and integrity verification enabled. Do not bypass integrity checks or regenerate the lockfile to conceal a failed download.

The application reads its secrets at runtime, and the production build works without them. In Coolify, keep **Runtime** enabled and disable **Buildtime** for `TWITCH_CLIENT_SECRET`, `LASTFM_API_KEY` and `LANYARD_API_KEY`. Build-time variables become Docker build arguments; these secrets are not needed there.
