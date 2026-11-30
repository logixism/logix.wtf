import type { MapPoint, MapRoad, MapRoute, RouteProgress, RouteStep } from "./maps";

type Edge = { from: number; to: number; length: number; width: number; road: number; id: number };
type Node = MapPoint & { edges: Edge[] };
export interface RoadGraph { nodes: Node[]; edges: Edge[] }
type Segment = { a: number; b: number; width: number; road: number; splits: { t: number; node: number }[] };
type Projection = MapPoint & { t: number; distance: number };
const JOIN_METRES = 3;
const CELL = 64;
const MAX_SNAP = 150;

function project(p: MapPoint, a: MapPoint, b: MapPoint): Projection {
  const dx = b.x - a.x, dz = b.z - a.z;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
  const x = a.x + t * dx, z = a.z + t * dz;
  return { x, z, t, distance: Math.hypot(p.x - x, p.z - z) };
}

// Only endpoint contacts connect separate roads: a crossing is not proof of an intersection.
export function buildRoadGraph(roads: MapRoad[]): RoadGraph {
  const nodes: Node[] = [], edges: Edge[] = [], segments: Segment[] = [];
  const nodeIds = new Map<string, number>();
  const endpoints: { node: number; road: number }[] = [];
  const cells = new Map<string, number[]>();
  function node(p: MapPoint) {
    const key = `${Math.round(p.x * 10)},${Math.round(p.z * 10)}`;
    const old = nodeIds.get(key);
    if (old !== undefined) return old;
    const id = nodes.length;
    nodes.push({ ...p, edges: [] }); nodeIds.set(key, id);
    return id;
  }
  function connect(a: number, b: number, width: number, road: number) {
    if (a === b) return;
    const length = Math.hypot(nodes[a]!.x - nodes[b]!.x, nodes[a]!.z - nodes[b]!.z);
    if (length < 0.05) return;
    const forward = { from: a, to: b, length, width, road, id: edges.length };
    const backward = { ...forward, from: b, to: a, id: edges.length + 1 };
    edges.push(forward, backward); nodes[a]!.edges.push(forward); nodes[b]!.edges.push(backward);
  }
  roads.forEach((road, roadId) => {
    if (!Array.isArray(road) || road.length !== 3) return;
    const [type, width, points] = road;
    if (type === 5 || ![0, 1, 2, 3].includes(type) || !Number.isFinite(width) || width < 2.5 || !Array.isArray(points) || points.length < 4 || points.length % 2 || !points.every(Number.isFinite)) return;
    let previous = node({ x: points[0]!, z: points[1]! });
    endpoints.push({ node: previous, road: roadId });
    for (let i = 2; i < points.length; i += 2) {
      const next = node({ x: points[i]!, z: points[i + 1]! });
      if (next !== previous) segments.push({ a: previous, b: next, width, road: roadId, splits: [{ t: 0, node: previous }, { t: 1, node: next }] });
      previous = next;
    }
    endpoints.push({ node: previous, road: roadId });
  });
  segments.forEach((segment, index) => {
    const a = nodes[segment.a]!, b = nodes[segment.b]!;
    for (let x = Math.floor((Math.min(a.x, b.x) - JOIN_METRES) / CELL); x <= Math.floor((Math.max(a.x, b.x) + JOIN_METRES) / CELL); x++) {
      for (let z = Math.floor((Math.min(a.z, b.z) - JOIN_METRES) / CELL); z <= Math.floor((Math.max(a.z, b.z) + JOIN_METRES) / CELL); z++) {
        const key = `${x},${z}`;
        const bucket = cells.get(key);
        if (bucket) bucket.push(index); else cells.set(key, [index]);
      }
    }
  });
  for (const endpoint of endpoints) {
    const p = nodes[endpoint.node]!;
    const nearby = cells.get(`${Math.floor(p.x / CELL)},${Math.floor(p.z / CELL)}`) ?? [];
    let best: { segment: Segment; point: Projection } | undefined;
    for (const index of nearby) {
      const segment = segments[index]!;
      if (segment.road === endpoint.road || segment.a === endpoint.node || segment.b === endpoint.node) continue;
      const point = project(p, nodes[segment.a]!, nodes[segment.b]!);
      if (point.distance <= JOIN_METRES && (!best || point.distance < best.point.distance)) best = { segment, point };
    }
    if (best) {
      const joint = node(best.point);
      best.segment.splits.push({ t: best.point.t, node: joint });
      connect(endpoint.node, joint, best.segment.width, best.segment.road);
    }
  }
  for (const segment of segments) {
    segment.splits.sort((a, b) => a.t - b.t);
    for (let i = 1; i < segment.splits.length; i++) connect(segment.splits[i - 1]!.node, segment.splits[i]!.node, segment.width, segment.road);
  }
  return { nodes, edges };
}

class MinHeap {
  private items: { edge: Edge; cost: number }[] = [];
  push(item: { edge: Edge; cost: number }) {
    let i = this.items.length; this.items.push(item);
    while (i > 0) { const parent = (i - 1) >> 1; if (this.items[parent]!.cost <= item.cost) break; this.items[i] = this.items[parent]!; i = parent; }
    this.items[i] = item;
  }
  pop() {
    const first = this.items[0], last = this.items.pop();
    if (!first || !last || !this.items.length) return first;
    let i = 0;
    while (2 * i + 1 < this.items.length) {
      let child = 2 * i + 1;
      if (child + 1 < this.items.length && this.items[child + 1]!.cost < this.items[child]!.cost) child++;
      if (this.items[child]!.cost >= last.cost) break;
      this.items[i] = this.items[child]!; i = child;
    }
    this.items[i] = last; return first;
  }
}

function angle(a: MapPoint, b: MapPoint, c: MapPoint): number {
  const incoming = Math.atan2(b.z - a.z, b.x - a.x), outgoing = Math.atan2(c.z - b.z, c.x - b.x);
  return Math.atan2(Math.sin(outgoing - incoming), Math.cos(outgoing - incoming)) * 180 / Math.PI;
}

export function findRoadRoute(graph: RoadGraph, start: MapPoint, end: MapPoint): MapRoute {
  if (![start.x, start.z, end.x, end.z].every(Number.isFinite)) throw new Error("Enter valid east and north coordinates.");
  if (!graph.edges.length) throw new Error("No driveable road geometry is available on this map.");
  function nearest(p: MapPoint) {
    let best: { edge: Edge; point: Projection } | undefined;
    for (let i = 0; i < graph.edges.length; i += 2) {
      const edge = graph.edges[i]!, point = project(p, graph.nodes[edge.from]!, graph.nodes[edge.to]!);
      if (!best || point.distance < best.point.distance) best = { edge, point };
    }
    if (!best || best.point.distance > MAX_SNAP) throw new Error("Choose a point within 150 m of a driveable road. Narrow trails are excluded.");
    return best;
  }
  const from = nearest(start), to = nearest(end);
  const startId = graph.nodes.length, endId = startId + 1;
  const extraNodes: Node[] = [{ ...from.point, edges: [] }, { ...to.point, edges: [] }];
  const extras = new Map<number, Edge[]>();
  const virtualEdges: Edge[] = [];
  function at(id: number): Node { return id < startId ? graph.nodes[id]! : extraNodes[id - startId]!; }
  function link(a: number, b: number, source: Edge) {
    const length = Math.hypot(at(a).x - at(b).x, at(a).z - at(b).z);
    const edge = { from: a, to: b, length, width: source.width, road: source.road, id: graph.edges.length + virtualEdges.length };
    virtualEdges.push(edge);
    const bucket = extras.get(a); if (bucket) bucket.push(edge); else extras.set(a, [edge]);
  }
  link(startId, from.edge.from, from.edge); link(startId, from.edge.to, from.edge);
  link(to.edge.from, endId, to.edge); link(to.edge.to, endId, to.edge);
  if (from.edge.id === to.edge.id) link(startId, endId, from.edge);
  const costs = new Float64Array(graph.edges.length + virtualEdges.length).fill(Infinity);
  const previous = new Int32Array(costs.length).fill(-1);
  const queue = new MinHeap();
  // Width proxies navigational clarity, not speed or road surface quality.
  function roadCost(edge: Edge) { return edge.length * (edge.width >= 6 ? 1 : edge.width >= 4.5 ? 1.2 : edge.width >= 3.5 ? 1.7 : 2.5); }
  for (const edge of extras.get(startId)!) { costs[edge.id] = roadCost(edge); queue.push({ edge, cost: costs[edge.id]! }); }
  let finish: Edge | undefined;
  for (let current = queue.pop(); current; current = queue.pop()) {
    const incoming = current.edge;
    if (current.cost !== costs[incoming.id]) continue;
    if (incoming.to === endId) { finish = incoming; break; }
    const outgoing = at(incoming.to).edges;
    const visit = (edge: Edge) => {
      const turn = incoming.length > 0.1 && edge.length > 0.1 ? Math.abs(angle(at(incoming.from), at(incoming.to), at(edge.to))) : 0;
      const decision = outgoing.length > 2;
      const penalty = edge.to === incoming.from ? 300 : decision && turn > 25 ? 60 + turn : 0;
      const cost = current!.cost + roadCost(edge) + penalty;
      if (cost >= costs[edge.id]!) return;
      costs[edge.id] = cost; previous[edge.id] = incoming.id; queue.push({ edge, cost });
    };
    for (const edge of outgoing) visit(edge);
    for (const edge of extras.get(incoming.to) ?? []) visit(edge);
  }
  if (!finish) throw new Error("These roads are not connected in the map data. Choose another start or destination.");
  const routeEdges: Edge[] = [];
  for (let edge: Edge | undefined = finish; edge; ) {
    routeEdges.push(edge);
    const id: number = previous[edge.id]!;
    edge = id < 0 ? undefined : id < graph.edges.length ? graph.edges[id] : virtualEdges[id - graph.edges.length];
  }
  routeEdges.reverse();
  const points: MapPoint[] = [{ x: from.point.x, z: from.point.z }];
  const junctions: boolean[] = [false];
  for (const edge of routeEdges) {
    const p = at(edge.to), last = points[points.length - 1]!;
    if (Math.hypot(p.x - last.x, p.z - last.z) < 0.05) continue;
    points.push({ x: p.x, z: p.z }); junctions.push(p.edges.length > 2);
  }
  if (points.length === 1) points.push({ ...points[0]! });
  const cumulative = [0];
  for (let i = 1; i < points.length; i++) cumulative.push(cumulative[i - 1]! + Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.z - points[i - 1]!.z));
  const distance = cumulative[cumulative.length - 1]!;
  const steps: RouteStep[] = [{ kind: "depart", point: points[0]!, distanceFromStart: 0, instruction: "Follow the highlighted road" }];
  for (let i = 1; i < points.length - 1; i++) {
    let before = i - 1, after = i + 1;
    while (before > 0 && cumulative[i]! - cumulative[before]! < 20) before--;
    while (after < points.length - 1 && cumulative[after]! - cumulative[i]! < 20) after++;
    const turn = angle(points[before]!, points[i]!, points[after]!);
    const magnitude = Math.abs(turn);
    if ((!junctions[i] && magnitude < 65) || (junctions[i] && magnitude < 18) || cumulative[i]! - steps[steps.length - 1]!.distanceFromStart < 25) continue;
    const kind: RouteStep["kind"] = magnitude > 150 ? "uturn" : magnitude < 40 ? turn > 0 ? "slight-left" : "slight-right" : turn > 0 ? "left" : "right";
    const instruction = kind === "uturn" ? "Make a sharp turn" : `${magnitude < 40 ? "Keep" : junctions[i] ? "Turn" : "Follow the bend"} ${turn > 0 ? "left" : "right"}`;
    steps.push({ kind, point: points[i]!, distanceFromStart: cumulative[i]!, instruction });
  }
  steps.push({ kind: "arrive", point: points[points.length - 1]!, distanceFromStart: distance, instruction: "Reach the destination road point" });
  return { points, distance, startOffset: from.point.distance, endOffset: to.point.distance, steps };
}

export function locateOnRoute(route: MapRoute, position: MapPoint): RouteProgress {
  let offRoute = Infinity, travelled = 0, distance = 0;
  for (let i = 1; i < route.points.length; i++) {
    const a = route.points[i - 1]!, b = route.points[i]!;
    const length = Math.hypot(b.x - a.x, b.z - a.z), point = project(position, a, b);
    if (point.distance < offRoute) { offRoute = point.distance; travelled = distance + length * point.t; }
    distance += length;
  }
  const nextStep = route.steps.find((step) => step.kind !== "depart" && step.distanceFromStart > travelled + 5) ?? route.steps[route.steps.length - 1]!;
  return { travelled, remaining: Math.max(0, route.distance - travelled), offRoute, nextStep, distanceToNext: Math.max(0, nextStep.distanceFromStart - travelled) };
}
