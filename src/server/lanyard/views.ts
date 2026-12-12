import { z } from "zod";
import { DISCORD_USER_ID } from "../../shared/profile";
import { getServerEnv } from "../env";
import { errorText } from "../log";

const userUrl = `https://api.lanyard.rest/v1/users/${DISCORD_USER_ID}`;
const viewResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    kv: z.object({ siteViews: z.string().regex(/^\d+$/).optional() }),
  }),
});

type SiteViewCounterOptions = {
  apiKey: string;
  fetch?: typeof globalThis.fetch;
  // how long counted views wait before they're written back, and how long after a failed read or write
  // Lanyard is left alone (ms)
  flushMs?: number;
  retryMs?: number;
};

export type SiteViewCounter = () => Promise<bigint>;

// The site's view count, kept in Lanyard's KV store (siteViews). Lanyard has no atomic increment, so this one
// server process owns the count: it reads it once, counts in memory, and writes the total back at most every
// flushMs, one write at a time. A view never waits on a write, so a burst of visits can't queue up behind
// Lanyard. While Lanyard can't be read, views fail fast (and the read is retried after retryMs); a failed
// write is retried after retryMs with whatever the total is by then. A crash can lose up to flushMs of views.
export function createSiteViewCounter({
  apiKey,
  fetch: fetchFn = globalThis.fetch,
  flushMs = 2_000,
  retryMs = 10_000,
}: SiteViewCounterOptions): SiteViewCounter {
  let views: bigint | undefined;
  let saved: bigint | undefined;
  let loading: Promise<bigint> | null = null;
  let failedAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing = false;

  const load = (): Promise<bigint> => {
    if (views !== undefined) return Promise.resolve(views);
    if (Date.now() - failedAt < retryMs) return Promise.reject(new Error("Lanyard siteViews unavailable"));
    loading ??= (async () => {
      const response = await fetchFn(userUrl, { cache: "no-store", signal: AbortSignal.timeout(5_000) });
      if (!response.ok) throw new Error(`Could not read Lanyard siteViews: ${response.status}`);
      const { data } = viewResponseSchema.parse(await response.json());
      saved = views = BigInt(data.kv.siteViews ?? "0");
      return views;
    })()
      .catch((error: unknown) => {
        failedAt = Date.now();
        throw error;
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  };

  const schedule = (ms: number): void => {
    timer ??= setTimeout(() => {
      timer = undefined;
      void flush();
    }, ms);
  };

  const flush = async (): Promise<void> => {
    if (writing || views === undefined || views === saved) return;
    writing = true;
    const total = views;
    try {
      const response = await fetchFn(`${userUrl}/kv/siteViews`, {
        method: "PUT",
        headers: { Authorization: apiKey, "Content-Type": "text/plain; charset=utf-8" },
        body: total.toString(),
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw new Error(`Could not write Lanyard siteViews: ${response.status}`);
      saved = total;
      if (views !== saved) schedule(flushMs);
    } catch (error) {
      console.error("Could not save site views", errorText(error));
      schedule(retryMs);
    } finally {
      writing = false;
    }
  };

  return async () => {
    await load();
    views = views! + 1n;
    schedule(flushMs);
    return views;
  };
}

let sharedCounter: SiteViewCounter | undefined;

export function recordSiteView(): Promise<bigint> {
  sharedCounter ??= createSiteViewCounter({
    apiKey: getServerEnv().LANYARD_API_KEY,
  });
  return sharedCounter();
}
