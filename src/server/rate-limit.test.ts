import { describe, expect, it } from "vitest";
import { rateLimitKey } from "./rate-limit";

describe("rate limit key", () => {
  it("an IPv4 address is its own bucket", () => {
    expect(rateLimitKey("203.0.113.7")).toBe("203.0.113.7");
    expect(rateLimitKey(" 203.0.113.7 ")).toBe("203.0.113.7");
  });

  it("every IPv6 address in one /64 shares a bucket, however it is written", () => {
    const one = rateLimitKey("2405:201:8005:6c1a:1d2e:3f40:5a6b:7c8d");
    expect(one).toBe("2405:201:8005:6c1a::/64");
    for (const same of [
      "2405:0201:8005:6c1a:0000:0000:0000:0001",
      "2405:201:8005:6C1A::1",
      "2405:201:8005:6c1a:ffff:ffff:ffff:ffff",
      "2405:201:8005:6c1a::a%en0",
    ]) {
      expect(rateLimitKey(same), same).toBe(one);
    }
  });

  it("the next /64 is another bucket", () => {
    expect(rateLimitKey("2405:201:8005:6c1b::1")).not.toBe(rateLimitKey("2405:201:8005:6c1a::1"));
    expect(rateLimitKey("::1")).toBe("0:0:0:0::/64");
    expect(rateLimitKey("2001:db8::")).toBe("2001:db8:0:0::/64");
  });

  it("an IPv4 address written as IPv6 counts as that IPv4 address", () => {
    expect(rateLimitKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(rateLimitKey("::ffff:cb00:7107")).toBe("203.0.113.7");
    // NAT64 is a real IPv6 network, not a mapped address.
    expect(rateLimitKey("64:ff9b::203.0.113.7")).toBe("64:ff9b:0:0::/64");
  });

  it("no address is one shared bucket; text that does not parse is still a key", () => {
    expect(rateLimitKey(undefined)).toBe("unknown");
    expect(rateLimitKey("")).toBe("unknown");
    expect(rateLimitKey("1:2:3::4::5")).toBe("1:2:3::4::5");
    expect(rateLimitKey("::ffff:300.0.0.1")).toBe("::ffff:300.0.0.1");
    expect(rateLimitKey("1:2:3:4:5:6:7:8:9")).toBe("1:2:3:4:5:6:7:8:9");
  });
});
