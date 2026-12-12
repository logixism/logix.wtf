import { describe, expect, test } from "bun:test";
import { clientKey, sameSite } from "./client-address";

const key = (headers: Record<string, string>, clientAddress = "10.0.0.9") => clientKey(new Request("https://logix.wtf/", { headers }), clientAddress);

describe("clientKey", () => {
  test("a visitor through Cloudflare counts as themselves", () => {
    expect(key({ "x-forwarded-for": "162.158.1.20", "cf-connecting-ip": "203.0.113.7" })).toBe("203.0.113.7");
    expect(key({ "x-forwarded-for": "2606:4700:10::ac43:1", "cf-connecting-ip": "203.0.113.7" })).toBe("203.0.113.7");
  });

  test("CF-Connecting-IP sent straight to the origin is ignored", () => {
    expect(key({ "x-forwarded-for": "198.51.100.4", "cf-connecting-ip": "203.0.113.7" })).toBe("198.51.100.4");
    // (the proxy appends the address it saw; earlier entries are the client's own)
    expect(key({ "x-forwarded-for": "162.158.1.20, 198.51.100.4", "cf-connecting-ip": "203.0.113.7" })).toBe("198.51.100.4");
  });

  test("a malformed CF-Connecting-IP falls back to the proxy's address", () => {
    expect(key({ "x-forwarded-for": "162.158.1.20", "cf-connecting-ip": "not an address" })).toBe("162.158.1.20");
  });

  test("an IPv6 visitor counts by their /64", () => {
    const a = key({ "x-forwarded-for": "104.16.0.1", "cf-connecting-ip": "2001:db8:aa:bb:1::5" });
    const b = key({ "x-forwarded-for": "104.16.0.1", "cf-connecting-ip": "2001:db8:aa:bb:ffff:ffff:ffff:ffff" });
    const other = key({ "x-forwarded-for": "104.16.0.1", "cf-connecting-ip": "2001:db8:aa:bc::5" });
    expect(a).toBe(b);
    expect(a).not.toBe(other);
  });

  test("an IPv4-mapped peer is matched as IPv4", () => {
    expect(key({ "x-forwarded-for": "::ffff:162.158.1.20", "cf-connecting-ip": "203.0.113.7" })).toBe("203.0.113.7");
  });

  test("without a proxy, the socket's address", () => {
    expect(key({}, "192.0.2.1")).toBe("192.0.2.1");
  });
});

describe("sameSite", () => {
  const req = (headers: Record<string, string>) => new Request("http://localhost:4321/api/swarm", { method: "POST", headers });

  test("the site's own pages, under any host it's reached by", () => {
    expect(sameSite(req({ "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(sameSite(req({ host: "logix.wtf", origin: "https://logix.wtf" }))).toBe(true);
    // (behind the proxy the request arrives over http)
    expect(sameSite(req({ host: "1.example.sslip.io", origin: "http://1.example.sslip.io" }))).toBe(true);
  });

  test("other sites are refused", () => {
    expect(sameSite(req({ "sec-fetch-site": "cross-site", host: "logix.wtf", origin: "https://logix.wtf" }))).toBe(false);
    expect(sameSite(req({ "sec-fetch-site": "same-site" }))).toBe(false);
    expect(sameSite(req({ host: "logix.wtf", origin: "https://evil.example" }))).toBe(false);
    expect(sameSite(req({ host: "logix.wtf", origin: "https://logix.wtf.evil.example" }))).toBe(false);
  });
});
