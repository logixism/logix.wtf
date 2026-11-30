import { buildRoadGraph, findRoadRoute, type RoadGraph } from "../shared/map-routing";
import type { MapPoint, MapRoad } from "../shared/maps";

let graph: RoadGraph | undefined;
self.onmessage = (event: MessageEvent<{ type: "load"; roads: MapRoad[] } | { type: "route"; id: number; start: MapPoint; end: MapPoint }>) => {
  const message = event.data;
  try {
    if (message.type === "load") {
      graph = buildRoadGraph(message.roads);
      self.postMessage({ type: "ready", available: graph.edges.length > 0 });
    } else {
      if (!graph) throw new Error("Road network is not ready.");
      self.postMessage({ type: "route", id: message.id, route: findRoadRoute(graph, message.start, message.end) });
    }
  } catch (error) {
    self.postMessage({ type: "error", id: message.type === "route" ? message.id : null, error: error instanceof Error ? error.message : "Could not calculate a route." });
  }
};
