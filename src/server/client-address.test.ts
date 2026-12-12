import { describe, expect, test } from "bun:test";
import { clientKey } from "./client-address";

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
