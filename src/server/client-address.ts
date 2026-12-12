// Who a request is from, for the per-visitor limits (the swarm's slots, the view counter's throttle).
// Coolify's proxy puts the address it saw last in X-Forwarded-For (it overwrites whatever the client sent), so
// the last entry can't be forged. logix.wtf is behind Cloudflare, though, so that address is a Cloudflare
// edge's, shared by everyone who came through it. When it is one of Cloudflare's (their published ranges:
// https://www.cloudflare.com/ips), the visitor's own address is in CF-Connecting-IP; a request straight to the
// origin can't use that header to pass as someone else. An IPv6 address counts by its /64, which a home
// usually gets whole.
const CLOUDFLARE = [
  "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18",
  "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13",
  "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
  "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32",
];

// an address as its bits (32 for IPv4, 128 for IPv6, an IPv4-mapped IPv6 one as IPv4), or null if it isn't one
function bits(address: string): { v6: boolean; n: bigint } | null {
  const dotted = (s: string): bigint | null => {
    const parts = s.split(".");
    if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) return null;
    return parts.reduce((n, p) => (n << 8n) | BigInt(p), 0n);
  };
  if (!address.includes(":")) {
    const n = dotted(address);
    return n === null ? null : { v6: false, n };
  }
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const groups = (s: string): string[] => (s ? s.split(":") : []);
  let head = groups(halves[0]), tail = halves.length === 2 ? groups(halves[1]) : [];
  // an IPv4 address in the last 32 bits (::ffff:1.2.3.4) is two groups
  const last = (tail.length ? tail : head).at(-1) ?? "";
  if (last.includes(".")) {
    const n = dotted(last);
    if (n === null) return null;
    const pair = [(n >> 16n).toString(16), (n & 0xffffn).toString(16)];
    if (tail.length) tail = [...tail.slice(0, -1), ...pair];
    else head = [...head.slice(0, -1), ...pair];
  }
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const all = [...head, ...Array<string>(missing).fill("0"), ...tail];
  if (!all.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  const n = all.reduce((acc, g) => (acc << 16n) | BigInt(Number.parseInt(g, 16)), 0n);
  // IPv4-mapped
  if (n >> 32n === 0xffffn) return { v6: false, n: n & 0xffffffffn };
  return { v6: true, n };
}

const RANGES = CLOUDFLARE.map((cidr) => {
  const [address, length] = cidr.split("/");
  const b = bits(address)!;
  return { v6: b.v6, shift: BigInt((b.v6 ? 128 : 32) - Number(length)), n: b.n };
});
const fromCloudflare = (address: string): boolean => {
  const b = bits(address);
  return !!b && RANGES.some((r) => r.v6 === b.v6 && b.n >> r.shift === r.n >> r.shift);
};
// the key an address counts under: itself, or for IPv6 its /64
const perHome = (address: string): string => {
  const b = bits(address);
  return b?.v6 ? `${(b.n >> 64n).toString(16)}::/64` : address;
};

export function clientKey(request: Request, clientAddress: string): string {
  const peer = request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || clientAddress;
  const visitor = request.headers.get("cf-connecting-ip")?.trim();
  return perHome(visitor && bits(visitor) && fromCloudflare(peer) ? visitor : peer);
}

// Whether a request comes from this site's own pages: by Sec-Fetch-Site where the browser sends one, else by
// its Origin against the Host it was sent to (by host: behind the proxy the scheme seen here may differ). Not
// against Astro's URL, which only takes its host from a Host in allowedDomains (localhost otherwise). No Origin
// at all is a request from outside a browser, which can say what it likes anyway.
export function sameSite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "none";
  const origin = request.headers.get("origin");
  return origin === null || URL.parse(origin)?.host === request.headers.get("host");
}
