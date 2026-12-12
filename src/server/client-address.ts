// The proxy in front of the app appends the address it saw to X-Forwarded-For, so the last entry is the one
// the client can't forge.
export function clientKey(request: Request, clientAddress: string): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  return forwarded || clientAddress;
}

// whether a request comes from this site's own pages (by host: behind the proxy the scheme seen here may differ)
export function sameSite(request: Request, url: URL): boolean {
  const origin = request.headers.get("origin");
  return origin === null || URL.parse(origin)?.host === url.host;
}
