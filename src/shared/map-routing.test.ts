import { describe, expect, test } from "bun:test";
import { buildRoadGraph, findRoadRoute, locateOnRoute } from "./map-routing";
import type { MapRoad } from "./maps";

describe("clear driving routes", () => {
  test("uses partial segments in both directions and reports road offsets", () => {
    const graph = buildRoadGraph([[1, 7, [0, 0, 1000, 0]]]);
    const forward = findRoadRoute(graph, { x: 200, z: 20 }, { x: 700, z: -30 });
    expect(forward.distance).toBeCloseTo(500);
    expect(forward.startOffset).toBeCloseTo(20);
    expect(forward.endOffset).toBeCloseTo(30);
    const reverse = findRoadRoute(graph, { x: 700, z: 0 }, { x: 200, z: 0 });
    expect(reverse.distance).toBeCloseTo(500);
    expect(reverse.points[0]).toEqual({ x: 700, z: 0 });
    expect(reverse.points.at(-1)).toEqual({ x: 200, z: 0 });
  });
  test("connects an endpoint at a T-junction and signs left/right with north positive", () => {
    const graph = buildRoadGraph([[1, 7, [-200, 0, 200, 0]], [1, 7, [0, 0, 0, 200]]]);
    const left = findRoadRoute(graph, { x: -100, z: 0 }, { x: 0, z: 100 });
    expect(left.distance).toBeCloseTo(200);
    expect(left.steps.find((step) => step.kind === "left")?.distanceFromStart).toBeCloseTo(100);
    const right = findRoadRoute(graph, { x: 100, z: 0 }, { x: 0, z: 100 });
    expect(right.steps.some((step) => step.kind === "right")).toBe(true);
  });
  test("does not invent a junction at a planar crossing", () => {
    const graph = buildRoadGraph([[1, 7, [-200, 0, 200, 0]], [1, 7, [0, -200, 0, 200]]]);
    expect(() => findRoadRoute(graph, { x: -150, z: 0 }, { x: 0, z: 150 })).toThrow("not connected");
  });
  test("prefers a wider legible detour to a narrow shortcut", () => {
    const roads: MapRoad[] = [[3, 3, [0, 0, 400, 0]], [1, 7, [0, 0, 0, 150, 400, 150, 400, 0]]];
    const route = findRoadRoute(buildRoadGraph(roads), { x: 0, z: 0 }, { x: 400, z: 0 });
    expect(route.distance).toBeCloseTo(700);
    expect(route.points.some((point) => point.z === 150)).toBe(true);
  });
  test("prefers fewer decision turns when widths and lengths are comparable", () => {
    const roads: MapRoad[] = [
      [1, 7, [0, 0, 0, 130, 400, 130, 400, 0]],
      [1, 7, [0, 0, 100, 0]], [1, 7, [100, 0, 100, 100]],
      [1, 7, [100, 100, 300, 100]], [1, 7, [300, 100, 300, 0]], [1, 7, [300, 0, 400, 0]],
      [1, 7, [100, 0, 150, 0]], [1, 7, [100, 100, 100, 150]],
      [1, 7, [300, 100, 350, 100]], [1, 7, [300, 0, 300, -50]],
    ];
    const route = findRoadRoute(buildRoadGraph(roads), { x: 0, z: 0 }, { x: 400, z: 0 });
    expect(route.points.some((point) => point.z === 130)).toBe(true);
    expect(route.distance).toBeCloseTo(660);
  });
  test("reports progress, arrival and distance away from the route", () => {
    const route = findRoadRoute(buildRoadGraph([[1, 7, [0, 0, 1000, 0]]]), { x: 100, z: 0 }, { x: 900, z: 0 });
    const progress = locateOnRoute(route, { x: 400, z: 60 });
    expect(progress.travelled).toBeCloseTo(300);
    expect(progress.remaining).toBeCloseTo(500);
    expect(progress.offRoute).toBeCloseTo(60);
    expect(progress.distanceToNext).toBeCloseTo(500);
    expect(locateOnRoute(route, { x: 900, z: 0 }).remaining).toBe(0);
    const same = findRoadRoute(buildRoadGraph([[1, 7, [0, 0, 1000, 0]]]), { x: 500, z: 0 }, { x: 500, z: 0 });
    expect(same.distance).toBe(0);
    expect(locateOnRoute(same, { x: 500, z: 0 }).offRoute).toBe(0);
  });
  test("rejects distant points, narrow trails and invalid geometry", () => {
    const graph = buildRoadGraph([[5, 1.8, [0, 0, 500, 0]], [1, 7, [0, 0, 0, 0]], [1, 7, [NaN, 0, 10, 0]]]);
    expect(() => findRoadRoute(graph, { x: 0, z: 0 }, { x: 500, z: 0 })).toThrow("No driveable");
    const valid = buildRoadGraph([[1, 7, [0, 0, 500, 0]]]);
    expect(() => findRoadRoute(valid, { x: 0, z: 151 }, { x: 500, z: 0 })).toThrow("within 150 m");
  });
});
