import { describe, it, expect, afterEach } from "vitest"
import { resolveClientIp, toRateLimitBucket } from "../client-ip"

function req(headers: Record<string, string>): Request {
  return new Request("https://example.test/api/ai/explain", { headers })
}

const ORIGINAL_TOKEN = process.env.CLOUDFLARE_ORIGIN_TOKEN

afterEach(() => {
  if (ORIGINAL_TOKEN === undefined) delete process.env.CLOUDFLARE_ORIGIN_TOKEN
  else process.env.CLOUDFLARE_ORIGIN_TOKEN = ORIGINAL_TOKEN
})

describe("resolveClientIp — the Cloudflare path", () => {
  /**
   * The regression this whole change exists for. Railway appends the address
   * IT sees to the rightmost XFF position, and behind Cloudflare that address
   * is Cloudflare's edge — so reading rightmost XFF returned an edge IP for
   * every visitor on earth.
   */
  it("returns the visitor, not Cloudflare's edge", () => {
    const visitor = "203.0.113.77"
    const edge = "172.71.150.9"
    const ip = resolveClientIp(
      req({
        "cf-ray": "a357d9217953fd94-SIN",
        "x-forwarded-for": `${visitor}, ${edge}`,
        "cf-connecting-ip": visitor,
      }),
    )
    expect(ip).toBe(visitor)
    expect(ip).not.toBe(edge)
  })

  /**
   * If Cloudflare ever stops sending CF-Connecting-IP, falling through to XFF
   * would hand back the edge address and bucket every visitor together — the
   * exact outage this module prevents. `null` makes the caller fail open.
   */
  it("returns null on a Cloudflare request with no CF-Connecting-IP, rather than the edge IP", () => {
    const edge = "172.71.150.9"
    expect(
      resolveClientIp(req({ "cf-ray": "abc-SIN", "x-forwarded-for": `203.0.113.5, ${edge}` })),
    ).toBeNull()
  })
})

describe("resolveClientIp — off the Cloudflare path", () => {
  /**
   * The rightmost XFF entry Railway hands the app changes per request (an
   * internal hop, not the caller), so a limit keyed on it never fills up.
   * Railway documents X-Real-IP as the client's address.
   */
  it("prefers X-Real-IP, which Railway's edge sets, over any X-Forwarded-For entry", () => {
    expect(
      resolveClientIp(req({ "x-real-ip": "192.0.2.10", "x-forwarded-for": "9.9.9.9, 10.0.0.5" })),
    ).toBe("192.0.2.10")
  })

  // Railway's docs do not say it REPLACES a client-sent X-Real-IP. If an edge
  // ever appended to one, the whole string would be a key the caller could
  // rotate; the last entry is the one the edge wrote.
  it("reads only the last entry of a comma-separated X-Real-IP", () => {
    expect(resolveClientIp(req({ "x-real-ip": "10.0.0.7, 192.0.2.10" }))).toBe("192.0.2.10")
  })

  it("without X-Real-IP (local dev) falls back to the RIGHTMOST X-Forwarded-For entry", () => {
    expect(resolveClientIp(req({ "x-forwarded-for": "9.9.9.9, 10.0.0.5" }))).toBe("10.0.0.5")
  })

  it("never trusts the leftmost entry, which the client controls", () => {
    expect(resolveClientIp(req({ "x-forwarded-for": "6.6.6.6, 10.0.0.5" }))).not.toBe("6.6.6.6")
  })

  it("returns null when nothing names the caller", () => {
    expect(resolveClientIp(req({}))).toBeNull()
  })
})

describe("resolveClientIp — CLOUDFLARE_ORIGIN_TOKEN closes the forgery hole", () => {
  /**
   * Without the token, a caller who reaches the Railway origin directly can
   * forge CF-Connecting-IP — either to evade their own limit, or to set a
   * VICTIM's address and burn that victim's quota. Pinned as a test so the
   * known-weak default cannot change silently.
   */
  it("trusts a forged CF-Connecting-IP when no token is configured", () => {
    delete process.env.CLOUDFLARE_ORIGIN_TOKEN
    expect(
      resolveClientIp(req({ "cf-connecting-ip": "1.2.3.4", "x-forwarded-for": "10.0.0.9" })),
    ).toBe("1.2.3.4")
  })

  it("ignores a forged CF-Connecting-IP when the token is configured but absent", () => {
    process.env.CLOUDFLARE_ORIGIN_TOKEN = "s3cret"
    // Direct-to-origin forgery: falls through to the address Railway's edge
    // observed, which on that path is genuinely the caller's own.
    expect(
      resolveClientIp(
        req({ "cf-connecting-ip": "1.2.3.4", "x-real-ip": "192.0.2.10", "x-forwarded-for": "10.0.0.9" }),
      ),
    ).toBe("192.0.2.10")
  })

  it("ignores a forged CF-Connecting-IP when the token does not match", () => {
    process.env.CLOUDFLARE_ORIGIN_TOKEN = "s3cret"
    expect(
      resolveClientIp(
        req({
          "cf-connecting-ip": "1.2.3.4",
          "x-origin-token": "wrong",
          "x-real-ip": "192.0.2.10",
          "x-forwarded-for": "10.0.0.9",
        }),
      ),
    ).toBe("192.0.2.10")
  })

  // "wrong" differs from "s3cret" in LENGTH, so on its own it cannot tell a
  // real comparison from a length check. One character off must fail too.
  it("ignores a wrong token of the right length", () => {
    process.env.CLOUDFLARE_ORIGIN_TOKEN = "s3cret"
    expect(
      resolveClientIp(
        req({ "cf-connecting-ip": "1.2.3.4", "x-origin-token": "s3creT", "x-real-ip": "192.0.2.10" }),
      ),
    ).toBe("192.0.2.10")
  })

  /**
   * With the token configured, `cf-ray` proves nothing — anyone can send it.
   * Believing it sent a direct request with a bare `cf-ray` down the
   * "Cloudflare without CF-Connecting-IP" branch, which answers null, and a
   * null IP skips every per-IP limit: one forged header bought unlimited
   * per-IP attempts.
   */
  it("does not let a forged cf-ray switch off the per-IP limit when the token is configured", () => {
    process.env.CLOUDFLARE_ORIGIN_TOKEN = "s3cret"
    expect(resolveClientIp(req({ "cf-ray": "forged-SIN", "x-real-ip": "192.0.2.10" }))).toBe(
      "192.0.2.10",
    )
  })

  it("still answers null for a token-proven Cloudflare request with no CF-Connecting-IP", () => {
    process.env.CLOUDFLARE_ORIGIN_TOKEN = "s3cret"
    expect(
      resolveClientIp(req({ "cf-ray": "abc-SIN", "x-origin-token": "s3cret", "x-real-ip": "172.71.150.9" })),
    ).toBeNull()
  })

  it("trusts CF-Connecting-IP when the token matches", () => {
    process.env.CLOUDFLARE_ORIGIN_TOKEN = "s3cret"
    expect(
      resolveClientIp(
        req({ "cf-connecting-ip": "1.2.3.4", "x-origin-token": "s3cret", "x-forwarded-for": "10.0.0.9" }),
      ),
    ).toBe("1.2.3.4")
  })
})

describe("resolveClientIp — address normalisation", () => {
  it("strips a port from an IPv4 address", () => {
    expect(resolveClientIp(req({ "x-real-ip": "203.0.113.5:443" }))).toBe("203.0.113.5")
  })

  it("strips brackets and port from an IPv6 address", () => {
    expect(resolveClientIp(req({ "x-real-ip": "[2001:db8::1]:443" }))).toBe("2001:db8::1")
  })

  it("does not mangle a bare IPv6 address", () => {
    expect(resolveClientIp(req({ "x-real-ip": "2001:db8::1" }))).toBe("2001:db8::1")
  })

  it("treats an IPv4-mapped IPv6 address as IPv4", () => {
    expect(resolveClientIp(req({ "x-real-ip": "::ffff:203.0.113.5" }))).toBe("203.0.113.5")
  })

  it("strips a zone index", () => {
    expect(resolveClientIp(req({ "x-real-ip": "fe80::1%eth0" }))).toBe("fe80::1")
  })

  it("lowercases, so case cannot split one visitor into two buckets", () => {
    expect(resolveClientIp(req({ "x-real-ip": "2001:DB8::AB" }))).toBe("2001:db8::ab")
  })
})

describe("toRateLimitBucket — IPv6 must collapse to /64", () => {
  /**
   * The most practically exploitable weakness if this were missed: essentially
   * every ISP hands a subscriber a whole /64, so bucketing on the full address
   * lets one visitor take a fresh address per request — through the entirely
   * legitimate Cloudflare path — and the limit bounds nothing at all.
   */
  it("gives every address in a /64 the same bucket", () => {
    const bucket = toRateLimitBucket("2001:db8:1234:5678::1")
    for (const addr of [
      "2001:db8:1234:5678::2",
      "2001:db8:1234:5678:aaaa:bbbb:cccc:dddd",
      "2001:db8:1234:5678:ffff::9999",
    ]) {
      expect(toRateLimitBucket(addr)).toBe(bucket)
    }
  })

  it("gives a different /64 a different bucket", () => {
    expect(toRateLimitBucket("2001:db8:1234:5678::1")).not.toBe(
      toRateLimitBucket("2001:db8:1234:9999::1"),
    )
  })

  it("leaves IPv4 alone — /32 is already the subscriber", () => {
    expect(toRateLimitBucket("203.0.113.5")).toBe("203.0.113.5")
  })

  it("handles compressed forms consistently", () => {
    expect(toRateLimitBucket("2001:db8::1")).toBe(toRateLimitBucket("2001:0db8:0000:0000::5"))
  })
})
