import type { APIRoute } from "astro";
import { clientKey, sameSite } from "../../server/client-address";
import { recordSiteView } from "../../server/lanyard/views";
import { errorText } from "../../server/log";

// "Count me again" on the homepage's visitor counter. Every homepage load already counts a view; this adds
// one more, at most once every few seconds per address, and returns the new total as a decimal string.
const THROTTLE_MS = 3_000;
const lastCounted = new Map<string, number>();

const json = (body: Record<string, string>, status: number): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
    },
  });

export const POST = (async ({ request, clientAddress }) => {
  if (!sameSite(request)) return json({ error: "forbidden" }, 403);

  const now = Date.now();
  const key = clientKey(request, clientAddress);
  if (now - (lastCounted.get(key) ?? -Infinity) < THROTTLE_MS) {
    return json({ error: "too many requests" }, 429);
  }
  lastCounted.set(key, now);
  if (lastCounted.size > 10_000) {
    for (const [address, at] of lastCounted) {
      if (now - at >= THROTTLE_MS) lastCounted.delete(address);
    }
  }

  try {
    return json({ views: (await recordSiteView()).toString() }, 200);
  } catch (error) {
    console.error("Could not record site view", errorText(error));
    return json({ error: "unavailable" }, 503);
  }
}) satisfies APIRoute;
