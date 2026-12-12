import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { createSiteViewCounter } from "./views";

// let pending promise chains (a fake fetch resolving, then the counter's own continuations) run
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

// a fake Lanyard: a stored count, call log, and switches to make reads or writes fail, or hold writes open
function lanyard(start = "41") {
  const state = { stored: start, reads: 0, writes: [] as string[], readFails: false, writeFails: false, hold: null as Promise<void> | null };
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") {
      if (state.hold) await state.hold;
      if (state.writeFails) return new Response("no", { status: 500 });
      state.writes.push(String(init.body));
      state.stored = String(init.body);
      return new Response("", { status: 204 });
    }
    state.reads++;
    if (state.readFails) return new Response("no", { status: 503 });
    return Response.json({ success: true, data: { kv: { siteViews: state.stored } } });
  }) as typeof globalThis.fetch;
  return { state, fetch };
}

describe("site view counter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("a burst of views reads once, counts at once, and writes the total back once", async () => {
    const { state, fetch } = lanyard();
    const count = createSiteViewCounter({ apiKey: "k", fetch, flushMs: 20, retryMs: 50 });
    const totals = await Promise.all(Array.from({ length: 50 }, () => count()));
    expect(state.reads).toBe(1);
    expect(totals.toSorted((a, b) => Number(a - b))).toEqual(Array.from({ length: 50 }, (_, i) => 42n + BigInt(i)));
    expect(state.writes).toEqual([]);
    vi.advanceTimersByTime(20);
    await settle();
    expect(state.writes).toEqual(["91"]);
  });

  test("views counted while a write is in flight are written next", async () => {
    const { state, fetch } = lanyard();
    const gate = Promise.withResolvers<void>();
    state.hold = gate.promise;
    const count = createSiteViewCounter({ apiKey: "k", fetch, flushMs: 10, retryMs: 50 });
    await count();
    vi.advanceTimersByTime(10);
    await settle(); // the write of 42 is under way, held open
    await count();
    await count();
    state.hold = null;
    gate.resolve();
    await settle();
    expect(state.writes).toEqual(["42"]);
    vi.advanceTimersByTime(10);
    await settle();
    expect(state.writes).toEqual(["42", "44"]);
  });

  test("a failed write keeps the views and retries with the newer total", async () => {
    const { state, fetch } = lanyard();
    state.writeFails = true;
    const count = createSiteViewCounter({ apiKey: "k", fetch, flushMs: 10, retryMs: 40 });
    await count();
    vi.advanceTimersByTime(10);
    await settle();
    expect(state.writes).toEqual([]);
    state.writeFails = false;
    await count();
    vi.advanceTimersByTime(40);
    await settle();
    expect(state.writes).toEqual(["43"]);
  });

  test("while Lanyard can't be read, views fail fast without hammering it, then recover", async () => {
    const { state, fetch } = lanyard();
    state.readFails = true;
    const count = createSiteViewCounter({ apiKey: "k", fetch, flushMs: 10, retryMs: 40 });
    await expect(count()).rejects.toThrow();
    for (let i = 0; i < 5; i++) await expect(count()).rejects.toThrow();
    expect(state.reads).toBe(1);
    state.readFails = false;
    vi.advanceTimersByTime(40);
    expect(await count()).toBe(42n);
    expect(state.reads).toBe(2);
  });
});
