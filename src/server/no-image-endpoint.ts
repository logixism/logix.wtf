import type { APIRoute } from "astro";

// Astro's on-demand image endpoint (/_image), switched off (see astro.config.ts): the site serves its images as
// they are, and the stock endpoint would resize any of them at any size and format on request.
export const GET: APIRoute = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
