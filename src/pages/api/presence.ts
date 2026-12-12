import type { APIRoute } from "astro";
import { clientKey } from "../../server/client-address";
import { getPresenceService } from "../../server/presence";
import type { PresenceView } from "../../shared/types";

type PresenceUpdates = {
  subscribe(listener: (presence: PresenceView) => void): () => void;
};

type IntervalTimers = Pick<
  typeof globalThis,
  "setInterval" | "clearInterval"
>;

const encoder = new TextEncoder();

// (onRelease: called once, when the stream has ended)
export function createPresenceEventStream(
  source: PresenceUpdates,
  signal: AbortSignal,
  onRelease: () => void = () => undefined,
  timers: IntervalTimers = globalThis,
): ReadableStream<Uint8Array> {
  let cleanup = (): void => undefined;

  return new ReadableStream({
    start(controller) {
      let unsubscribe: (() => void) | undefined;
      let keepAlive: ReturnType<typeof globalThis.setInterval> | undefined;
      let closed = false;

      const release = (): void => {
        if (closed) return;
        closed = true;
        signal.removeEventListener("abort", abort);
        unsubscribe?.();
        if (keepAlive !== undefined) timers.clearInterval(keepAlive);
        onRelease();
      };

      const abort = (): void => {
        release();
        controller.close();
      };

      cleanup = release;
      if (signal.aborted) {
        abort();
        return;
      }

      unsubscribe = source.subscribe((presence) => {
        if (closed) return;
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(presence)}\n\n`),
        );
      });
      keepAlive = timers.setInterval(() => {
        if (!closed) controller.enqueue(encoder.encode(": keep-alive\n\n"));
      }, 15_000);
      signal.addEventListener("abort", abort, { once: true });
    },

    cancel() {
      cleanup();
    },
  });
}

// Open streams, from each address and in all, so nobody can hold the server's connections open: a page has
// one, so a few per address leave room for several tabs.
const MAX_STREAMS = 500;
const MAX_PER_ADDRESS = 8;
const perAddress = new Map<string, number>();
let open = 0;

// (Astro sends HEAD here too, and drops the body unread: that would subscribe a stream nobody reads, forever)
export const GET = (({ request, clientAddress }) => {
  if (request.method !== "GET") return new Response(null, { status: 405 });
  const key = clientKey(request, clientAddress);
  if (open >= MAX_STREAMS || (perAddress.get(key) ?? 0) >= MAX_PER_ADDRESS) {
    return new Response(null, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "30" } });
  }
  open++;
  perAddress.set(key, (perAddress.get(key) ?? 0) + 1);
  const release = (): void => {
    open--;
    const left = (perAddress.get(key) ?? 1) - 1;
    if (left > 0) perAddress.set(key, left);
    else perAddress.delete(key);
  };
  return new Response(createPresenceEventStream(getPresenceService(), request.signal, release), {
    headers: {
      "Cache-Control": "no-cache, no-transform",
      "Content-Type": "text/event-stream; charset=utf-8",
      Connection: "keep-alive",
    },
  });
}) satisfies APIRoute;
