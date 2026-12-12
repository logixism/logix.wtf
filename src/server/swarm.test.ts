import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { join, move } from "./swarm";
import type { Joined } from "./swarm";

const hex = (n: number) => n.toString(16).padStart(32, "0");
let serial = 0;
// a tab joining from `address`: what it's been sent, its latest token, and its release
function tab(address: string) {
  const id = hex(++serial), got: string[] = [];
  const joined = join(id, hex(1_000_000 + serial), address) as Joined;
  expect(joined).not.toBeNull();
  let ack = "";
  joined.attach((chunk) => {
    got.push(chunk);
    const token = chunk.match(/^event: ack\ndata: (\w+)/)?.[1];
    if (token) ack = token;
  });
  const snapshots = () => got.filter((c) => c.startsWith("data: ")).length;
  return { id, joined, got, snapshots, ack: () => ack };
}

describe("swarm", () => {
  const open: Joined[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    for (const j of open.splice(0)) j.release();
    vi.useRealTimers();
  });

  test("a tab that never echoes its token stops getting snapshots; one that does keeps getting them", () => {
    const reader = tab("1.1.1.1"), stalled = tab("2.2.2.2");
    open.push(reader.joined, stalled.joined);
    // both report every second, only the reader echoing what it's been sent; the reader keeps moving
    for (let s = 0; s < 60; s++) {
      move(reader.id, (s % 10) / 10, 0.5, reader.ack());
      move(stalled.id, 0.5, 0.5);
      vi.advanceTimersByTime(1000);
    }
    const atMinute = stalled.snapshots();
    for (let s = 0; s < 30; s++) {
      move(reader.id, (s % 10) / 10, 0.6, reader.ack());
      move(stalled.id, 0.5, 0.5);
      vi.advanceTimersByTime(1000);
    }
    // the stalled tab got snapshots for its first 30 s only, then nothing more (just its tokens)
    expect(stalled.snapshots()).toBe(atMinute);
    expect(stalled.snapshots()).toBeLessThan(reader.snapshots() / 2);
    expect(stalled.got.filter((c) => c.startsWith("event: ack")).length).toBeGreaterThan(10);
  });

  test("echoing a token brings the snapshots back", () => {
    const watcher = tab("3.3.3.3"), mover = tab("4.4.4.4");
    open.push(watcher.joined, mover.joined);
    for (let s = 0; s < 40; s++) {
      move(mover.id, (s % 10) / 10, 0.5, mover.ack());
      move(watcher.id, 0.5, 0.5);
      vi.advanceTimersByTime(1000);
    }
    const before = watcher.snapshots();
    move(watcher.id, 0.5, 0.5, watcher.ack());
    move(mover.id, 0.3, 0.3, mover.ack());
    vi.advanceTimersByTime(200);
    expect(watcher.snapshots()).toBeGreaterThan(before);
  });

  test("a stale tab's slot is held until its stream closes", () => {
    const tabs = Array.from({ length: 6 }, () => tab("5.5.5.5"));
    // nobody reports for a minute: they all go stale and leave the swarm
    vi.advanceTimersByTime(60_000);
    expect(move(tabs[0].id, 0.5, 0.5)).toBe(false);
    // but their streams are still open, so the address has no room
    expect(join(hex(++serial), hex(2_000_000 + serial), "5.5.5.5")).toBeNull();
    tabs[0].joined.release();
    const again = join(hex(++serial), hex(2_000_000 + serial), "5.5.5.5");
    expect(again).not.toBeNull();
    open.push(...tabs.slice(1).map((t) => t.joined), again!);
  });
});
