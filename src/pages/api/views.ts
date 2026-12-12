import type { APIRoute } from "astro";
import { recordSiteView } from "../../server/lanyard/views";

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

// The proxy in front of the app appends the address it saw to X-Forwarded-For, so the last entry is the one
// the client can't forge.
function clientKey(request: Request, clientAddress: string): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  return forwarded || clientAddress;
}

export const POST = (async ({ request, clientAddress, url }) => {
  // only from this site's own pages (by host: behind the proxy the scheme seen here may differ)
  const origin = request.headers.get("origin");
  if (origin !== null && URL.parse(origin)?.host !== url.host) {
    return json({ error: "forbidden" }, 403);
  }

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
    console.error("Could not record site view", error);
    return json({ error: "unavailable" }, 503);
  }
}) satisfies APIRoute;
