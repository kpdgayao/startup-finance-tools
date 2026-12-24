import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimiter } from "../rate-limit";

function req(headers: Record<string, string>): Request {
  return new Request("https://example.test/api/ai/explain", { method: "POST", headers });
}

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_ORIGIN_TOKEN", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("RateLimiter", () => {
  // The rightmost X-Forwarded-For entry on Railway is an internal hop that
  // changes between requests, so keying on it gives one client several allowances.
  it("counts one visitor once, however the internal hop changes", () => {
    const limiter = new RateLimiter(2, 60_000);
    const hop = (n: number) => req({ "x-real-ip": "203.0.113.5", "x-forwarded-for": `203.0.113.5, 100.64.0.${n}` });
    expect(limiter.check(hop(1)).allowed).toBe(true);
    expect(limiter.check(hop(2)).allowed).toBe(true);
    expect(limiter.check(hop(3)).allowed).toBe(false);
  });

  it("does not make two visitors behind the same hop share an allowance", () => {
    const limiter = new RateLimiter(1, 60_000);
    const from = (ip: string) => req({ "x-real-ip": ip, "x-forwarded-for": `${ip}, 100.64.0.1` });
    expect(limiter.check(from("203.0.113.5")).allowed).toBe(true);
    expect(limiter.check(from("203.0.113.6")).allowed).toBe(true);
  });

  it("treats a whole IPv6 /64 as one visitor", () => {
    const limiter = new RateLimiter(1, 60_000);
    expect(limiter.check(req({ "x-real-ip": "2001:db8:636b:183c::1" })).allowed).toBe(true);
    expect(limiter.check(req({ "x-real-ip": "2001:db8:636b:183c::2" })).allowed).toBe(false);
  });

  // A direct caller can forge the address, at any length up to Node's 16 KB.
  it("does not keep more of a forged address than a real one could need", () => {
    const limiter = new RateLimiter(1, 60_000);
    const long = "9".repeat(10_000);
    expect(limiter.check(req({ "cf-connecting-ip": `${long}1` })).allowed).toBe(true);
    expect(limiter.check(req({ "cf-connecting-ip": `${long}2` })).allowed).toBe(false);
  });

  it("still limits callers it cannot identify", () => {
    const limiter = new RateLimiter(1, 60_000);
    expect(limiter.check(req({})).allowed).toBe(true);
    expect(limiter.check(req({})).allowed).toBe(false);
  });
});
