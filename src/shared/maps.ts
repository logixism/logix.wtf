export interface MapPoint {
  x: number;
  z: number;
}

export interface MapBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface MapEntry {
  id: string;
  name: string;
  width: number;
  height: number;
  license: string | null;
  sourceUrl: string;
}

export interface MapCatalog {
  default: string;
  maps: MapEntry[];
}

export interface MapTileSet {
  tileSize: number;
  extent: MapBounds;
  levels: { z: number; mPerPx: number; cols: number; rows: number }[];
  url: string;
}

export interface MapLayer {
  id: string;
  label: string;
  imageUrl: string;
  tiles?: MapTileSet;
}

export interface MapManifest extends MapEntry {
  bounds: MapBounds;
  layers: MapLayer[];
  roadsUrl: string | null;
  namesUrl: string | null;
  zonesUrl: string | null;
  attribution: string;
  retrievedAt: string | null;
}

// ArmaCalc exports world metres, east/north, not latitude/longitude.
export type MapRoad = [type: number, width: number, points: number[]];
export type MapPlace = [name: string, rank: number, x: number, z: number];

export type MapZone =
  | { kind: "red-line"; points: MapPoint[] }
  | { kind: "deny" | "protect"; center: MapPoint; radius: number };

export interface RouteStep {
  kind: "depart" | "left" | "right" | "slight-left" | "slight-right" | "straight" | "uturn" | "arrive";
  point: MapPoint;
  distanceFromStart: number;
  instruction: string;
}

export interface MapRoute {
  points: MapPoint[];
  distance: number;
  startOffset: number;
  endOffset: number;
  steps: RouteStep[];
}

export interface RouteProgress {
  remaining: number;
  travelled: number;
  offRoute: number;
  nextStep: RouteStep;
  distanceToNext: number;
}
