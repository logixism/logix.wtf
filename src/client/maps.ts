import "@m3e/web/button";
import "@m3e/web/form-field";
import "@m3e/web/select";
import "@m3e/web/option";
import "@m3e/icons/rounded/map";
import "@m3e/icons/rounded/route";
import "@m3e/icons/rounded/add";
import "@m3e/icons/rounded/remove";
import "@m3e/icons/rounded/fit_screen";
import "@m3e/icons/rounded/fullscreen";
import "@m3e/icons/rounded/straight";
import "@m3e/icons/rounded/turn_left";
import "@m3e/icons/rounded/turn_right";
import "@m3e/icons/rounded/turn_slight_left";
import "@m3e/icons/rounded/turn_slight_right";
import "@m3e/icons/rounded/u_turn_left";
import "@m3e/icons/rounded/flag";
import * as L from "leaflet";
import "leaflet/dist/leaflet.css";
import { locateOnRoute } from "../shared/map-routing";
import type { MapCatalog, MapLayer, MapManifest, MapPlace, MapPoint, MapRoad, MapRoute, MapZone, RouteStep } from "../shared/maps";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => el<HTMLElementTagNameMap["m3e-button"]>(id);
const select = el<HTMLElementTagNameMap["m3e-select"]>("map-select");
const distanceText = (metres: number) => metres >= 1000 ? `${(metres / 1000).toFixed(1)} km` : `${Math.round(metres)} m`;
const coordsText = (point: MapPoint) => `E ${Math.round(point.x)} · N ${Math.round(point.z)}`;
const latLng = (point: MapPoint): L.LatLngTuple => [point.z, point.x];
const turnIcons: Record<RouteStep["kind"], string> = { depart: "straight", left: "turn_left", right: "turn_right", "slight-left": "turn_slight_left", "slight-right": "turn_slight_right", straight: "straight", uturn: "u_turn_left", arrive: "flag" };
let catalog: MapCatalog | undefined;
let manifest: MapManifest | undefined;
let map: L.Map | undefined;
let bounds: L.LatLngBounds | undefined;
let baseResolution = 1;
let imagery: L.ImageOverlay | undefined;
let detail: L.TileLayer | undefined;
let roads: MapRoad[] = [];
let places: MapPlace[] = [];
let zones: MapZone[] = [];
let zoneOverlay: L.LayerGroup | undefined;
let zoneRenderer: L.SVG | undefined;
let zoneClip: SVGRectElement | undefined;
let roadOverlay: L.LayerGroup | undefined;
let nameOverlay: L.LayerGroup | undefined;
let gridOverlay: L.LayerGroup | undefined;
let markers: L.LayerGroup | undefined;
let routeLine: L.Polyline | undefined;
let routeHalo: L.Polyline | undefined;
let route: MapRoute | undefined;
let start: MapPoint | undefined;
let end: MapPoint | undefined;
let position: MapPoint | undefined;
let pick: "start" | "end" | "position" | undefined;
let worker: Worker | undefined;
let roadReady = false;
let routeId = 0;
let loadId = 0;
let controller = new AbortController();
let activeMapId = "";
let activeLayerId = "";

async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? `Could not load map data (${response.status}).`);
  }
  return response.json() as Promise<T>;
}
function status(id: string, text: string, error = false) {
  const node = el(id); node.textContent = text; node.toggleAttribute("data-error", error);
}
function setPick(value: typeof pick) {
  pick = value;
  el("map-canvas").classList.toggle("placing", !!pick);
  button("pick-start").variant = value === "start" ? "filled" : "tonal";
  button("pick-end").variant = value === "end" ? "filled" : "tonal";
  status("map-status", value ? `Click the map to ${value === "position" ? "update your position" : value === "start" ? "set A · start" : "set B · destination"}. Esc cancels.` : manifest?.name ?? "Loading maps…");
  if (value && matchMedia("(max-width: 680px)").matches) el("map-shell").scrollIntoView({ block: "start", behavior: "instant" });
}
function clearRoute() {
  routeId++; start = end = position = undefined; route = undefined;
  routeLine?.remove(); routeHalo?.remove(); markers?.clearLayers();
  routeLine = routeHalo = undefined;
  el("route-summary").hidden = true;
  button("coordinate-position").disabled = true;
  el("start-readout").textContent = "A — Not set"; el("end-readout").textContent = "B — Not set";
  status("route-status", roadReady ? "Choose A and B." : "Road data is not ready.");
  setPick(undefined);
}
function renderMarkers() {
  if (!map) return;
  markers?.clearLayers(); markers ??= L.layerGroup().addTo(map);
  for (const [point, label, className] of [[start, "A", "start"], [end, "B", "end"], [position, "P", "position"]] as const) {
    if (!point) continue;
    L.marker(latLng(point), { icon: L.divIcon({ className: "", html: `<span class="map-pin ${className}">${label}</span>`, iconSize: [30, 30], iconAnchor: [15, 15] }), title: `${label}: ${coordsText(point)}`, keyboard: false, zIndexOffset: 1000 }).addTo(markers);
  }
}
function renderRoute() {
  routeLine?.remove(); routeHalo?.remove();
  if (!route || !map) return;
  const points = route.points.map(latLng);
  routeHalo = L.polyline(points, { color: "#fff", weight: 9, opacity: 0.95, interactive: false }).addTo(map);
  routeLine = L.polyline(points, { color: "#1265d4", weight: 5, opacity: 1, interactive: false }).addTo(map);
  renderMarkers();
}
function showProgress(point: MapPoint) {
  if (!route) return;
  const progress = locateOnRoute(route, point);
  el("remaining-distance").textContent = distanceText(progress.remaining);
  const offRoute = progress.offRoute > 50;
  const arrived = progress.remaining < 10 && !offRoute;
  el("next-instruction").textContent = offRoute ? "Return to the highlighted route" : arrived ? "Destination road point reached" : progress.nextStep.instruction;
  el("next-distance").textContent = offRoute ? `${distanceText(progress.offRoute)} away · distances paused at nearest road point` : arrived ? "Check the destination offset below." : `In ${distanceText(progress.distanceToNext)}`;
  el("turn-icon").setAttribute("name", offRoute ? "route" : arrived ? "flag" : turnIcons[progress.nextStep.kind]);
  status("route-status", offRoute ? "Off route · set A here to reroute." : "", offRoute);
}
function choosePoint(kind: "start" | "end" | "position", point: MapPoint) {
  if (!manifest || !map || !bounds?.contains(latLng(point))) { status("route-status", "Coordinates must be inside the selected map.", true); return; }
  if (!roadReady) { status("route-status", "Driveable road data is unavailable or still loading.", true); return; }
  if (kind === "position") {
    if (!route) return;
    position = point; renderMarkers(); showProgress(point); setPick(undefined); return;
  }
  route = undefined; routeLine?.remove(); routeHalo?.remove(); el("route-summary").hidden = true;
  position = undefined; button("coordinate-position").disabled = true;
  if (kind === "start") { start = point; el("start-readout").textContent = `A — ${coordsText(point)}`; }
  else { end = point; el("end-readout").textContent = `B — ${coordsText(point)}`; }
  renderMarkers();
  if (start && end) {
    setPick(undefined);
    status("route-status", "Finding a clear route…");
    worker?.postMessage({ type: "route", id: ++routeId, start, end });
  } else {
    setPick(start ? "end" : "start");
    status("route-status", `Now choose ${start ? "B · destination" : "A · start"}.`);
  }
}
function startRouting(data: MapRoad[], generation: number) {
  worker?.terminate();
  worker = new Worker(new URL("./map-route-worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<{ type: string; id?: number; available?: boolean; route?: MapRoute; error?: string }>) => {
    if (generation !== loadId) return;
    const message = event.data;
    if (message.type === "ready") {
      roadReady = !!message.available;
      for (const id of ["pick-start", "pick-end", "coordinate-start", "coordinate-end"]) button(id).disabled = !roadReady;
      status("route-status", roadReady ? "Choose A and B." : "No driveable road data.", !roadReady);
    } else if (message.type === "route" && message.id === routeId && message.route) {
      route = message.route; position = undefined; renderRoute();
      el("route-summary").hidden = false; button("coordinate-position").disabled = false;
      el("snap-note").textContent = `Road offsets: A ${distanceText(route.startOffset)} · B ${distanceText(route.endOffset)}`;
      const steps = el("route-steps"); steps.replaceChildren();
      for (let i = 0; i < route.steps.length; i++) {
        const step = route.steps[i]!, row = document.createElement("li"), distance = document.createElement("span");
        row.textContent = step.instruction;
        distance.textContent = `${distanceText(step.distanceFromStart - (route.steps[i - 1]?.distanceFromStart ?? 0))} · ${distanceText(step.distanceFromStart)} from A`;
        row.append(distance); steps.append(row);
      }
      showProgress(route.points[0]!);
      map?.fitBounds(L.latLngBounds(route.points.map(latLng)), { padding: [50, 70], maxZoom: 3, animate: false });
    } else if (message.type === "error" && (message.id == null || message.id === routeId)) {
      status("route-status", message.error ?? "Routing failed.", true);
    }
  };
  worker.onerror = () => { status("route-status", "The road navigator could not start. Reload the map to try again.", true); roadReady = false; };
  worker.postMessage({ type: "load", roads: data });
}
function renderOverlays() {
  if (!map || !manifest) return;
  roadOverlay?.remove(); nameOverlay?.remove(); gridOverlay?.remove();
  roadOverlay = L.layerGroup(); nameOverlay = L.layerGroup(); gridOverlay = L.layerGroup();
  const renderer = L.canvas({ padding: 0.3 });
  for (const road of roads) {
    if (!Array.isArray(road) || !Array.isArray(road[2])) continue;
    const points: L.LatLngTuple[] = [];
    for (let i = 0; i + 1 < road[2].length; i += 2) points.push([road[2][i + 1]!, road[2][i]!]);
    L.polyline(points, { renderer, color: road[0] === 5 || road[1] < 2.5 ? "#d3c4a2" : "#ffe49a", opacity: 0.85, weight: road[1] >= 6 ? 3 : 1.5, interactive: false, smoothFactor: 0.5 }).addTo(roadOverlay);
  }
  if (button("roads-toggle").selected) roadOverlay.addTo(map);
  renderNames();
  const b = manifest.bounds;
  for (let x = Math.ceil(b.minX / 1000) * 1000; x <= b.maxX; x += 1000) L.polyline([[b.minZ, x], [b.maxZ, x]], { renderer, color: "#ffffff", opacity: .45, weight: 1, dashArray: "4 8", interactive: false }).addTo(gridOverlay);
  for (let z = Math.ceil(b.minZ / 1000) * 1000; z <= b.maxZ; z += 1000) L.polyline([[z, b.minX], [z, b.maxX]], { renderer, color: "#ffffff", opacity: .45, weight: 1, dashArray: "4 8", interactive: false }).addTo(gridOverlay);
  if (button("grid-toggle").selected) gridOverlay.addTo(map);
  renderRoute();
}
function renderNames() {
  if (!map || !nameOverlay) return;
  nameOverlay.clearLayers();
  // Thin labels by screen-space separation rather than drawing an unreadable wall of names.
  const occupied: L.Point[] = [];
  for (const [name, , x, z] of places) {
    if (!map.getBounds().contains([z, x])) continue;
    const screen = map.latLngToContainerPoint([z, x]);
    if (occupied.some((p) => Math.abs(p.x - screen.x) < 110 && Math.abs(p.y - screen.y) < 26)) continue;
    occupied.push(screen);
    const label = document.createElement("span"); label.textContent = name;
    L.tooltip({ permanent: true, direction: "center", className: "place-label", interactive: false }).setLatLng([z, x]).setContent(label).addTo(nameOverlay);
  }
  if (button("names-toggle").selected && !map.hasLayer(nameOverlay)) nameOverlay.addTo(map);
}

function updateZoneClip() {
  if (!map || !manifest || !zoneClip) return;
  const b = manifest.bounds;
  const northWest = map.latLngToLayerPoint([b.maxZ, b.minX]);
  const southEast = map.latLngToLayerPoint([b.minZ, b.maxX]);
  zoneClip.setAttribute("x", String(northWest.x));
  zoneClip.setAttribute("y", String(northWest.y));
  zoneClip.setAttribute("width", String(southEast.x - northWest.x));
  zoneClip.setAttribute("height", String(southEast.y - northWest.y));
}
function showZones() {
  if (!map || !zoneOverlay) return;
  const selected = button("zones-toggle").selected;
  if (selected) zoneOverlay.addTo(map); else zoneOverlay.remove();
  status("zone-status", selected && zones.length ? "Static zones · not live" : "");
}
function renderZones() {
  zoneOverlay?.remove(); zoneRenderer?.remove();
  zoneOverlay = undefined; zoneRenderer = undefined; zoneClip = undefined;
  if (!map || !zones.length) return;
  zoneRenderer = L.svg({ pane: "cie-zones", padding: 0.3 }).addTo(map);
  const svg = map.getPane("cie-zones")!.querySelector("svg")!;
  const clip = document.createElementNS("http://www.w3.org/2000/svg", "clipPath");
  clip.id = "cie-zones-clip"; clip.setAttribute("clipPathUnits", "userSpaceOnUse");
  zoneClip = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  clip.append(zoneClip); svg.append(clip); updateZoneClip();
  zoneOverlay = L.layerGroup();
  for (const zone of zones) {
    const options = { renderer: zoneRenderer, className: `cie-zone cie-zone-${zone.kind}`, color: zone.kind === "protect" ? "#ffb74d" : "#ff4d4f", weight: 3, opacity: 0.95, interactive: false };
    if (zone.kind === "red-line") {
      L.polyline(zone.points.map(latLng), { ...options, smoothFactor: 0 }).addTo(zoneOverlay);
    } else {
      L.circle(latLng(zone.center), { ...options, radius: zone.radius, fillOpacity: 0.12 }).addTo(zoneOverlay);
    }
  }
  showZones();
}

class EdgeSizedTiles extends L.TileLayer {
  override createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
    const tile = super.createTile(coords, done) as HTMLImageElement;
    tile.addEventListener("load", () => { tile.style.width = `${tile.naturalWidth}px`; tile.style.height = `${tile.naturalHeight}px`; });
    return tile;
  }
}
function activateLayer(layer: MapLayer, preserveView = true) {
  if (!manifest) return;
  const oldCenter = preserveView ? map?.getCenter() : undefined;
  const oldScale = map ? 2 ** map.getZoom() / baseResolution : undefined;
  map?.remove(); map = undefined; markers = undefined; routeLine = routeHalo = undefined;
  roadOverlay = nameOverlay = gridOverlay = undefined; detail = undefined;
  zoneOverlay = undefined; zoneRenderer = undefined; zoneClip = undefined;
  activeLayerId = layer.id;
  for (const item of el("map-layers").querySelectorAll("m3e-button")) item.variant = item.dataset.layer === layer.id ? "filled" : "tonal";
  const extent = layer.tiles?.extent ?? manifest.bounds;
  baseResolution = layer.tiles?.levels[0]?.mPerPx ?? manifest.width / 2048;
  const crs = { ...L.CRS.Simple, transformation: new L.Transformation(1 / baseResolution, -extent.minX / baseResolution, -1 / baseResolution, extent.maxZ / baseResolution) };
  const b = manifest.bounds;
  bounds = L.latLngBounds([b.minZ, b.minX], [b.maxZ, b.maxX]);
  map = L.map("map-canvas", { crs, zoomControl: false, attributionControl: false, minZoom: -6, maxZoom: layer.tiles ? layer.tiles.levels.length + 1 : 3, zoomSnap: .25, zoomDelta: .5, maxBounds: bounds.pad(.15), maxBoundsViscosity: .8, preferCanvas: true });
  const zonePane = map.createPane("cie-zones");
  zonePane.style.zIndex = "450"; zonePane.style.pointerEvents = "none";
  if (oldCenter && oldScale) map.setView(oldCenter, Math.log2(oldScale * baseResolution), { animate: false });
  else map.fitBounds(bounds, { padding: [24, 50], animate: false });
  L.control.scale({ imperial: false, position: "bottomright", maxWidth: 110 }).addTo(map);
  const currentMap = map;
  status("map-status", `Loading ${manifest.name} · ${layer.label.toLowerCase()}…`);
  el("retry-map").hidden = true;
  imagery = L.imageOverlay(layer.imageUrl, bounds, { interactive: false, alt: `${manifest.name} ${layer.label}` });
  imagery.on("load", () => { if (map === currentMap) { status("map-status", manifest!.name); el("retry-map").hidden = true; } });
  imagery.on("error", () => { if (map === currentMap) { status("map-status", "Map image unavailable. Try again.", true); el("retry-map").hidden = false; } });
  imagery.addTo(map);
  if (layer.tiles) {
    const tile = layer.tiles;
    detail = new EdgeSizedTiles(tile.url, { tileSize: tile.tileSize, noWrap: true, minNativeZoom: 0, maxNativeZoom: tile.levels.length - 1, minZoom: -1, maxZoom: tile.levels.length + 1, bounds: L.latLngBounds([tile.extent.minZ, tile.extent.minX], [tile.extent.maxZ, tile.extent.maxX]), keepBuffer: 1, updateWhenIdle: true, updateWhenZooming: false });
    detail.on("tileerror", () => { if (map === currentMap) status("map-status", "Some detail tiles are unavailable; the overview is still visible.", true); });
  }
  function detailVisibility() {
    if (!detail || !map) return;
    if (map.getZoom() >= -1) { if (!map.hasLayer(detail)) detail.addTo(map); }
    else detail.remove();
  }
  detailVisibility();
  map.on("zoomend", detailVisibility);
  map.on("moveend", renderNames);
  map.on("zoomend moveend resize", updateZoneClip);
  map.on("mousemove", (event: L.LeafletMouseEvent) => { el("map-coordinates").textContent = coordsText({ x: event.latlng.lng, z: event.latlng.lat }); });
  map.on("click", (event: L.LeafletMouseEvent) => {
    const point = { x: event.latlng.lng, z: event.latlng.lat };
    el("map-coordinates").textContent = coordsText(point);
    if (pick) choosePoint(pick, point);
  });
  renderOverlays(); renderZones(); renderMarkers();
  el("map-canvas").classList.toggle("placing", !!pick);
}
async function loadMap(id: string) {
  const generation = ++loadId;
  controller.abort(); controller = new AbortController();
  const { signal } = controller;
  activeMapId = id; roadReady = false; worker?.terminate(); worker = undefined;
  clearRoute(); map?.remove(); map = undefined; manifest = undefined; roads = []; places = []; zones = [];
  markers = undefined; routeLine = routeHalo = undefined; roadOverlay = nameOverlay = gridOverlay = undefined;
  zoneOverlay = undefined; zoneRenderer = undefined; zoneClip = undefined;
  button("zones-toggle").hidden = true; button("zones-toggle").disabled = true;
  status("zone-status", "");
  el("map-layers").replaceChildren(); el("place-results").replaceChildren();
  el<HTMLInputElement>("place-search").value = ""; el<HTMLInputElement>("place-search").disabled = true;
  status("place-status", "");
  for (const field of ["map-credit", "map-license", "map-size"]) el(field).textContent = "";
  for (const name of ["pick-start", "pick-end", "roads-toggle", "names-toggle", "coordinate-start", "coordinate-end"]) button(name).disabled = true;
  status("map-status", "Loading map…"); status("route-status", "Road data is loading."); el("retry-map").hidden = true;
  try {
    const data = await getJson<MapManifest>(`/api/maps/${id}`, signal);
    if (generation !== loadId) return;
    manifest = data;
    if (!data.layers.length) throw new Error("This map has no viewable image layers.");
    el("map-size").textContent = `${distanceText(data.width)} × ${distanceText(data.height)}`;
    el("map-credit").textContent = data.attribution;
    el("map-license").textContent = data.license ?? "License not specified.";
    el<HTMLAnchorElement>("source-link").href = data.sourceUrl;
    const url = new URL(location.href); url.searchParams.set("map", id); history.replaceState(null, "", url);
    for (const layer of data.layers) {
      const item = document.createElement("m3e-button"); item.textContent = layer.label; item.variant = "tonal"; item.dataset.layer = layer.id;
      item.addEventListener("click", () => activateLayer(layer)); el("map-layers").append(item);
    }
    activateLayer(data.layers[0]!, false);
    if (data.roadsUrl) {
      void getJson<{ roads: MapRoad[] }>(data.roadsUrl, signal).then((raw) => {
        if (generation !== loadId) return;
        roads = raw.roads.filter((road) => Array.isArray(road) && road.length === 3 && Number.isFinite(road[1]) && Array.isArray(road[2]) && road[2].length >= 4 && road[2].length % 2 === 0 && road[2].every(Number.isFinite));
        button("roads-toggle").disabled = !roads.length;
        renderOverlays(); startRouting(roads, generation);
      }).catch((error: unknown) => { if (!signal.aborted) status("route-status", error instanceof Error ? error.message : "Road data unavailable.", true); });
    } else status("route-status", "No road data for this map.");
    if (data.namesUrl) {
      void getJson<{ names: MapPlace[] }>(data.namesUrl, signal).then((raw) => {
        if (generation !== loadId) return;
        places = raw.names.filter((place) => Array.isArray(place) && typeof place[0] === "string" && [place[1], place[2], place[3]].every(Number.isFinite)).sort((a, b) => a[1] - b[1]);
        button("names-toggle").disabled = !places.length; el<HTMLInputElement>("place-search").disabled = !places.length;
        renderNames(); status("place-status", places.length ? "" : "No place names supplied for this map.");
      }).catch(() => { if (!signal.aborted) status("place-status", "Place names could not be loaded."); });
    } else status("place-status", "No place names supplied for this map.");
    if (data.zonesUrl) {
      button("zones-toggle").hidden = false;
      status("zone-status", "Loading CIE zones…");
      void getJson<{ schema: number; zones: MapZone[] }>(data.zonesUrl, signal).then((raw) => {
        if (generation !== loadId) return;
        if (raw.schema !== 1 || !Array.isArray(raw.zones) || !raw.zones.length) throw new Error("Invalid CIE zones");
        zones = raw.zones;
        renderZones(); button("zones-toggle").disabled = false;
      }).catch(() => {
        if (signal.aborted) return;
        zones = []; renderZones();
        status("zone-status", "CIE zones unavailable.", true);
      });
    }
  } catch (error) {
    if (signal.aborted) return;
    status("map-status", error instanceof Error ? error.message : "Map unavailable.", true);
    status("route-status", "Load the map before planning a route."); el("retry-map").hidden = false;
  }
}
async function initialize() {
  try {
    catalog = await getJson<MapCatalog>("/api/maps/catalog", controller.signal);
    select.replaceChildren();
    const requested = new URLSearchParams(location.search).get("map");
    const id = catalog.maps.some((map) => map.id === requested) ? requested! : catalog.default;
    for (const entry of catalog.maps) {
      const option = document.createElement("m3e-option"); option.value = entry.id; option.textContent = entry.name; option.selected = entry.id === id; select.append(option);
    }
    select.removeAttribute("disabled");
    await loadMap(id);
  } catch (error) { status("map-status", error instanceof Error ? error.message : "Map library unavailable.", true); el("retry-map").hidden = false; }
}
select.addEventListener("change", () => { if (typeof select.value === "string" && select.value !== activeMapId) void loadMap(select.value); });
button("retry-map").addEventListener("click", () => { if (catalog && activeMapId) void loadMap(activeMapId); else void initialize(); });
button("pick-start").addEventListener("click", () => setPick(pick === "start" ? undefined : "start"));
button("pick-end").addEventListener("click", () => setPick(pick === "end" ? undefined : "end"));
button("update-position").addEventListener("click", () => setPick("position"));
button("clear-route").addEventListener("click", clearRoute);
button("fit-route").addEventListener("click", () => { if (route && map) map.fitBounds(L.latLngBounds(route.points.map(latLng)), { padding: [50, 70], maxZoom: 3, animate: false }); });
for (const [id, kind] of [["coordinate-start", "start"], ["coordinate-end", "end"], ["coordinate-position", "position"]] as const) {
  button(id).addEventListener("click", () => {
    const x = el<HTMLInputElement>("coord-east").valueAsNumber, z = el<HTMLInputElement>("coord-north").valueAsNumber;
    if (!Number.isFinite(x) || !Number.isFinite(z)) { status("route-status", "Enter both east and north coordinates in metres.", true); return; }
    choosePoint(kind, { x, z });
  });
}
button("roads-toggle").addEventListener("change", () => { if (roadOverlay && map) { if (button("roads-toggle").selected) roadOverlay.addTo(map); else roadOverlay.remove(); } });
button("names-toggle").addEventListener("change", () => { if (nameOverlay && map) { if (button("names-toggle").selected) nameOverlay.addTo(map); else nameOverlay.remove(); } });
button("grid-toggle").addEventListener("change", () => { if (gridOverlay && map) { if (button("grid-toggle").selected) gridOverlay.addTo(map); else gridOverlay.remove(); } });
button("zones-toggle").addEventListener("change", showZones);
el("zoom-in").addEventListener("click", () => map?.zoomIn());
el("zoom-out").addEventListener("click", () => map?.zoomOut());
el("fit-map").addEventListener("click", () => { if (map && bounds) map.fitBounds(bounds, { padding: [24, 50], animate: false }); });
el("fullscreen-map").addEventListener("click", () => {
  const action = document.fullscreenElement ? document.exitFullscreen() : el("map-shell").requestFullscreen?.();
  if (action) void action.catch(() => status("map-status", "Fullscreen is unavailable in this browser.", true));
  else status("map-status", "Fullscreen is unavailable in this browser.", true);
});
new ResizeObserver(() => map?.invalidateSize()).observe(el("map-shell"));
document.addEventListener("keydown", (event) => { if (event.key === "Escape") setPick(undefined); });
el<HTMLInputElement>("place-search").addEventListener("input", (event) => {
  const query = (event.target as HTMLInputElement).value.trim().toLocaleLowerCase();
  const results = el("place-results"); results.replaceChildren();
  if (!query) { status("place-status", ""); return; }
  const matches = places.filter((place) => place[0].toLocaleLowerCase().includes(query));
  status("place-status", matches.length ? matches.length > 8 ? `${matches.length} places · refine your search to see more.` : "" : "No matching places.");
  for (const place of matches.slice(0, 8)) {
    const item = document.createElement("m3e-button"); item.variant = "tonal"; item.textContent = place[0];
    item.addEventListener("click", () => { map?.setView([place[3], place[2]], 1, { animate: false }); if (matchMedia("(max-width: 680px)").matches) el("map-shell").scrollIntoView({ block: "start", behavior: "instant" }); });
    results.append(item);
  }
});
window.addEventListener("pagehide", () => { controller.abort(); worker?.terminate(); });
void initialize();
