# logix.wtf

Astro SSR site. Use Bun **1.4.4**, matching `packageManager` and both Docker stages. Install with `bun install --frozen-lockfile`; run `bun run dev` or build with `bun run build`.

## Homepage

A Frutiger Aero / Windows XP aquarium: a WebGL pixel-art scene (sky, hills, sea) with fish, plants, day and night, weather and sound, and the content in draggable XP windows. Visitors click the sky to drop fish food, the water for bubbles, the sand to plant things (and a plant to pull it up again; the right-click menu can clear them all), and the sun or moon to switch day and night (otherwise the sky follows the real sun where the visitor's time zone is: `src/client/aqua/zones.ts`, made by `bun scripts/zones.ts` from the tz database); `?rain` starts a storm right away; when heavy rain clears in the daytime a rainbow fades in over the hills for a minute (`?rainbow` shows one). The cursor shows what a click would do there, changing smoothly from one to the next: a jar of food (which tips as it pours), a pearl for bubbles, a shovel, a moon-phase clock for day and night, or a magic wand for a wish. On clear nights shooting stars streak by; click one to make a wish (`?stars` sends them often), and fireflies blink over the hills. On fair days a little propeller plane crosses the sky now and then, towing a banner with the Konami code (`?plane` sends them often). Every few minutes a little tugboat chugs across the surface, riding the waves, puffing smoke by day and with its portholes lit by night; click it for its horn (`?boat` sends them often). A little palm island sits on the sea, where a few seagulls hang out: they waddle about, peck, watch the boat go by and sleep at night; flakes tossed over the island are theirs, and a click on one makes it hop and squawk. A well-fed fish sometimes has a brood: tiny fry drop from it, tumble, then swim along by their parent, grow up over a few minutes and swim off (`?fry` starts a brood right away). A crab lives on the sand: it scuttles sideways, snaps up food that lands near it, and hides behind a plant when the pointer comes close. Every minute or two something rare passes through the sea: a whale's shadow in the deep, a sea turtle, or a school of tiny fish that scatters around the pointer (`?visitor=whale`, `turtle` or `school` sends one right away). Everyone else on the page shows up where their pointer is (on touch, the middle of their view): a butterfly in the sky that turns into a jellyfish in the sea, with a name tag. Each device gets a name generated from a random id kept in its browser, shown in the bottom-left corner. The Konami code (↑ ↑ ↓ ↓ ← → ← → B A, or `?cheats`) opens a settings window for the aquarium's limits and pacing (food, plants, fry, fish speed, how often stars, planes, visitors and rain come, pixel size and more), kept in that browser only (`src/client/aqua/settings.ts`). Right-clicking the scene opens an XP desktop menu whose Properties (also Alt+Enter, or a click on your name tag) shows your stats: when you first came, visits, time spent, where your food went as a disk-space pie, and counts of what you've done and seen, kept in that browser too (`src/client/aqua/stats.ts`).

- `src/pages/index.astro`, `src/aqua.css`: markup and styles. The server renders the live presence (media player, status) and records the page view shown on the odometer.
- `src/client/aqua/`: `page.ts` (scene, fish, interaction, weather, windows, other visitors), `scene.ts` (the scene shader), `glass.ts` (WebGL renderer), `sound.ts` (Web Audio engine), `presence.ts` (live updates from `/api/presence`), `swarm.ts` (the connection to `/api/swarm`, name tags, your name).
- `src/pages/api/views.ts`: "Count me again" on the odometer adds a view (once per 3 s per address).
- `src/pages/api/swarm.ts`, `src/server/swarm.ts`, `src/shared/swarm.ts`: other visitors, in memory on the one server. `GET ?tab=&device=` joins and streams everyone's position (server-sent events), `POST {tab, x, y}` moves you; at most 60 visitors, 6 per address. Names come from the device id with fixed word lists, so nobody picks their own.
- `public/assets/`: fish and rare-visitor sprites, cursors, sounds and font; sources and licenses in each folder's `CREDITS.md` / `OFL-TitanOne.txt`. `public/og.png` is the link preview, the favicons are the orange fish.

Sound starts on the first click, tap or keypress. The speaker button or **M** toggles mute. The slider beside the speaker controls the final mix, including the music. Both choices persist in this browser. Scroll through the waterline to hear the air and underwater mix change. Shallow bubble clicks pop at the surface; deeper ones play lower. **Pause the sea** winds down the ambience without muting the controls.

Click the pearl in the clam on the right of the seabed to play **Underwater Theme** by Cleyton Kauffman. Click again to fade out and pause; reopening resumes the loop. Music starts off on every visit and follows mute and tab visibility independently of **Pause the sea**. The browser can preload MP3 metadata when the shell comes into view. Playback streams through a media element, not the effects decoder. Each ambience bed loads when first audible; thunder loads with the storm bed.

Playback regression check: in a fresh browser with cache disabled and a throttled connection, press End and open the clam. In clear weather, music should start before the ambience finishes loading, without any thunder requests. Scroll to the player, drag the slider to zero and back up while music plays, and repeat with touch or arrow keys. Both music and effects must go silent at zero and return without restarting the song.

To tune the mix, `page.ts` lists each sample family as a take count or an array of dB trims in file order. The trims use the loudest 400 ms of each recording (EBU R128 momentary loudness). `sound.ts` avoids immediate repeats and schedules overlapping ambience on the audio clock so loops don't pile up in muted or hidden tabs.

The CSP allows no inline style attributes, so per-element values live in the stylesheet or are set from script.

## Unlisted map viewer

Open `/maps` directly. Nothing on the homepage links to it. The page and map API send `X-Robots-Tag: noindex, nofollow`; the page also includes a robots meta tag. This discourages indexing, not access: the URL is not authenticated.

The viewer reads the complete live catalog from `https://armacalc.app/maps/index.json` (21 maps at implementation), replacing its Serhiivka entry with Conflict in Europe and supplementing selected maps with installed game assets. Select a map, pan or pinch/scroll to zoom, switch imagery, toggle roads/place names/a 1 km grid, search available place names, fit the map or use fullscreen. `?map=<catalog-id>` preserves the selected map. Coordinates are east/north in game-world metres, not real geographic coordinates or abbreviated grid labels.

ArmaCalc images, names and roads load on demand through fixed-origin `/api/maps` endpoints. Detailed imagery uses validated byte ranges from tile bundles, not downloads of entire bundles. Terrain height, collision and artillery assets are not loaded by the viewer. Metadata/index requests share a bounded one-hour in-memory cache; successful HTTP responses cache for one hour. Upstream outages show errors and a reload action rather than fabricated data. Native exports are versioned static files under `public/maps/native/`.

### Driving assistance

Set A and B by clicking the map or entering coordinates. Use **Update position** to manually mark progress; remaining distance and the next instruction are recalculated along the route. There is no GPS or game telemetry. Set A again to replan from an off-route position.

Routes favor clarity rather than shortest distance. Cost is physical length weighted by exported road width: at least 6 m: 1×; at least 4.5 m: 1.2×; at least 3.5 m: 1.7×; narrower: 2.5×. Junction turns over 25° add 60 plus the turn angle in equivalent metres; immediate reversals cost 300. Displayed distances are actual road lengths, not costs. No speed or ETA is inferred.

The graph excludes exported type-5 trails and roads narrower than 2.5 m. Endpoint contacts within 3 m can join another road segment; arbitrary crossings do not automatically become junctions. Start/end positions project onto road segments within 150 m. Off-road approach distances are reported separately and are not claimed as driveable. Disconnected road networks return an error, never a straight-line substitute. Positions over 50 m off route are flagged; their distances refer to the nearest point on the planned route.

Width is only a proxy for legibility. The source has no verified bridge levels, one-way restrictions, road condition, dynamic blockages or vehicle clearance. All edges are treated as two-way. A junction inferred from 2D geometry can still be wrong in the game. Maps without exported road geometry remain fully viewable but have no navigator. At implementation these were Avdiivka, Kolguev, Orlivka, Saigon and Texas Border.

### Sources and rights

Map imagery and geometry belong to their original creators. The page retains credits, declared license and a source link; dates and resource hashes live in the export manifests. The upstream catalog mixes APL, APL-SA, APL-ND, custom and undeclared licenses; availability is not a blanket redistribution license. No upstream application scripts are copied. Review each map's terms before changing hosting, redistribution or commercial use.

### Installed game assets

`scripts/import-game-maps.py` reads installed PAK archives without modifying them. The server pins reviewed exports; there are no automatic mod downloads or background updates.

| Map | Native export | Added imagery | Added named locations |
| --- | --- | --- | --- |
| CIE Serhiivka | `1.0.81-1` | 10,240 px ground / 1 m per pixel | 14 |
| Kolguev | Steam build `26639613-1` | 12,800 px ground / 1 m per pixel | — |
| CIE Udachne | `1.0.34-1` | Existing sharper ArmaCalc render retained | 3 |
| Bakhmut (Skini), CIE scenario | `1.0.17-1` | Existing sharper ArmaCalc render retained | 10 |
| Bakhmut Front, LuckyGames scenario | `1.0.29-1` | Existing sharper ArmaCalc render retained | 10 |

**Terrain** is a separate native-ground layer, not an upscale or a full 3D render: rendered vegetation, structures and water are absent. Existing satellite/map imagery remains the default. CIE Serhiivka keeps its original 5,120 px satellite layer; Kolguev keeps its existing cartographic map and place names. Other installed catalog maps already have finer ArmaCalc renders and are not replaced with coarser ground textures.

Serhiivka is workshop [`64F2E3033F56D942`](https://reforger.armaplatform.com/workshop/64F2E3033F56D942), by EU Conflict / Mirakuel (APL-ND), not ArmaCalc's other variant. Its 306 road polylines and named bases use `World/CIE_Serhiivka_Conflict`, not the alternate north/south scenario. The terrain header establishes its 10,240 × 10,240 m extent. Road strip coordinates are converted from south-positive to north-positive; entity coordinates already use world east/north and are not flipped.

Names come from placed scenario entities, with CIE localization resolved to English. Separate bases with the same name retain separate positions. Unnamed Udachne bases are not assigned guesses from unused translation strings. Supplemental data must match the upstream map's extent.

Each manifest records the source version, export revision, workshop link and per-resource SHA-256 hashes. Original game packages are not committed. To reproduce an export:

```sh
uv run --no-project --with pillow==13.0.0 --with lz4==4.4.5 scripts/import-game-maps.py serhiivka "<CIESerhiivka_64F2E3033F56D942 addon directory>"
uv run --no-project --with pillow==13.0.0 --with lz4==4.4.5 scripts/import-game-maps.py kolguev "<Arma Reforger installation>" --version 26639613
uv run --no-project --with pillow==13.0.0 --with lz4==4.4.5 scripts/import-game-maps.py udachne "<CIEUdachne_6530BECA1273AEAB addon directory>"
uv run --no-project --with pillow==13.0.0 --with lz4==4.4.5 scripts/import-game-maps.py bakhmut-skini "<CIE_Bakhmut_Skini_Conflict_69D310816D6D5EBF addon directory>"
uv run --no-project --with pillow==13.0.0 --with lz4==4.4.5 scripts/import-game-maps.py bakhmut-front "<LG_BAKHMUTFRONT_6ABCC746D526376E addon directory>"
```

The importer refuses to overwrite an existing export. Review alignment, update the pinned manifest imports in `src/server/maps.ts`, and remove obsolete exports when replacing them. The site's code license does not relicense game assets; preserve attribution and review the authors' terms before public redistribution.

### CIE red lines and zones

**CIE zones** is available on Serhiivka, Udachne and Bakhmut (Skini). It shows the installed scenario's open red-line polylines, red denial circles and amber protection circles. Circles are clipped to the terrain, including bases at map edges. The toggle survives imagery changes and is hidden on maps without CIE zone data.

Serhiivka and Udachne each supply two red lines, two denial zones and two protection zones. CIE Bakhmut supplies two denial and two protection zones, with no red-line entities. These are **static scenario boundaries**, not live server state: the CIE game scripts enable zones according to the round's active HQs and factions. The overlay does not alter route planning or claim that a route is safe for a faction.

Source layers are the selected Serhiivka scenario's `default_conflict.layer`, Udachne's `ConflictBases.layer`, and CIE Bakhmut's `NorthMain.layer` / `SouthMain.layer`. Red lines use their parent polyline's world positions without inventing a closing edge. Sphere radii remain in world metres. Current sources use translations only; the importer rejects rotated/scaled zone hierarchies or missing explicit radii rather than guessing.

Full imports include `zones.json`. To add only missing zone data to an existing matching export, append `--zones-only` to the corresponding import command. This leaves imagery untouched and refuses to overwrite an existing zone file. Pin its URL in the export manifest's `zonesUrl` field. The zone file records its source addon version and layer SHA-256 hashes.


### Implementation and checks

- `src/pages/maps.astro`, `src/client/maps.ts`, `src/maps.css`: M3E page and Leaflet world-coordinate viewer.
- `src/server/maps.ts`, `src/pages/api/maps/[...path].ts`: fixed-origin source adapter, bounds validation, caching and tile range handling.
- `src/shared/map-routing.ts`, `src/client/map-route-worker.ts`: clear-route search off the main thread and route progress.
- `src/shared/maps.ts`: shared map and route contracts.

Run `bun test src/shared/map-routing.test.ts src/server/maps.test.ts` for isolated geometry/routing and proxy-boundary tests. Run `uv run --no-project --with pillow==13.0.0 --with lz4==4.4.5 scripts/test_import_game_maps.py` for native mipmap decoding, north-up tile orientation, localized positions and CIE zone coordinates/radii. `bun run build` compiles the Astro page and worker. For visual verification, visit `/maps` on desktop and mobile, search a native location, switch imagery, toggle CIE zones, check edge clipping while zooming, change to a map without zones, and plan/update a connected route. CSP permits same-origin workers; no external asset hosts need to be added for the viewer.

After editing local environment variables, restart the Astro daemon with `bun run dev stop` then `bun run dev --host 127.0.0.1 --port 4321`.

## Deployment

Docker pins `oven/bun:1.4.4-slim` for dependency installation and runtime. Both full and production-only installs keep `--frozen-lockfile` and integrity verification enabled. Do not bypass integrity checks or regenerate the lockfile to conceal a failed download.

The application reads its secrets at runtime, and the production build works without them. In Coolify, keep **Runtime** enabled and disable **Buildtime** for `TWITCH_CLIENT_SECRET`, `LASTFM_API_KEY` and `LANYARD_API_KEY`. Build-time variables become Docker build arguments; these secrets are not needed there.
