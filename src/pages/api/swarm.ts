import type { APIRoute } from "astro";
import { clientKey, sameSite } from "../../server/client-address";
import { join, leave, move } from "../../server/swarm";
import type { SwarmHello } from "../../shared/swarm";

// The homepage's visitors (see ../../server/swarm): GET ?tab=&device= joins and streams where everyone is,
// POST {tab, x, y} moves you.
const encoder = new TextEncoder();
const status = (code: number): Response => new Response(null, { status: code, headers: { "Cache-Control": "no-store" } });

export const GET = (({ request, clientAddress, url }) => {
  // (Astro sends HEAD here too, and drops the body unread: that would join a member nobody listens to)
  if (request.method !== "GET") return status(405);
  if (!sameSite(request, url)) return status(403);
  const tab = url.searchParams.get("tab") ?? "";
  const joined = join(tab, url.searchParams.get("device") ?? "", clientKey(request, clientAddress));
  if (!joined) return status(409);

  let release = (): void => undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (chunk: string): void => {
        if (!closed) controller.enqueue(encoder.encode(chunk));
      };
      const keepAlive = setInterval(() => send(": keep-alive\n\n"), 15_000);
      release = (): void => {
        if (closed) return;
        closed = true;
        clearInterval(keepAlive);
        request.signal.removeEventListener("abort", abort);
        leave(tab);
      };
      const abort = (): void => {
        release();
        controller.close();
      };
      if (request.signal.aborted) {
        abort();
        return;
      }
      request.signal.addEventListener("abort", abort, { once: true });
      const hello: SwarmHello = { you: joined.pub, name: joined.name };
      send(`event: hello\ndata: ${JSON.stringify(hello)}\n\n`);
      joined.attach(send, () => {
        if (closed) return;
        release();
        controller.close();
      });
    },
    cancel() {
      release();
    },
  });
  return new Response(stream, {
    headers: {
      "Cache-Control": "no-cache, no-transform",
      "Content-Type": "text/event-stream; charset=utf-8",
      Connection: "keep-alive",
    },
  });
}) satisfies APIRoute;

export const POST = (async ({ request, url }) => {
  if (!sameSite(request, url)) return status(403);
  if (Number(request.headers.get("content-length") ?? 0) > 256) return status(413);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return status(400);
  }
  const { tab, x, y } = (body ?? {}) as Record<string, unknown>;
  if (typeof tab !== "string" || typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) {
    return status(400);
  }
  // 404: this tab isn't in the swarm (its stream closed), so it should join again
  return status(move(tab, x, y) ? 204 : 404);
}) satisfies APIRoute;
