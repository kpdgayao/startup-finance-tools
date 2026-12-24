/**
 * Where the request actually came from.
 *
 * A shared module: other apps carry the same copy, so keep the logic in step
 * rather than editing it here alone.
 *
 * X-Forwarded-For is not usable on Railway. The leftmost entry is whatever the
 * client typed, and the rightmost is an internal hop that changes between
 * requests, so a limiter keyed on it hands one client several allowances.
 *
 * Through Cloudflare the visitor is CF-Connecting-IP; straight to
 * `*.up.railway.app` it is X-Real-IP, which Railway's edge sets. A caller on
 * the second path can forge the first header, which CLOUDFLARE_ORIGIN_TOKEN
 * closes. Until that is configured, the total in `ai-budget.ts` is what bounds
 * a caller who rotates it.
 */

/** Header a Cloudflare Transform Rule can inject to prove a request came through it. */
const ORIGIN_TOKEN_HEADER = "x-origin-token"

/**
 * The visitor's address, or `null` when none can be established.
 *
 * Returns the FULL address — good for logging. For rate-limit bucketing, pass
 * the result through `toRateLimitBucket`, which collapses IPv6 to its /64.
 */
export function resolveClientIp(request: Request): string | null {
  const headers = request.headers
  const cfConnectingIp = clean(headers.get("cf-connecting-ip"))
  const proof = cloudflareProof(request)

  if (proof === "PROVEN" || proof === "ASSUMED") {
    if (cfConnectingIp) return normalizeAddress(cfConnectingIp)
    // A Cloudflare-proxied request that somehow carries no usable
    // CF-Connecting-IP (a Managed Transform stripping it, a topology change).
    // Falling through here could hand back Cloudflare's own edge address and
    // quietly bucket every visitor together, which is the exact outage this
    // module exists to prevent. `null` makes callers fail open loudly instead.
    if (proof === "PROVEN" || headers.has("cf-ray")) return null
  }

  // Not (provably) behind Cloudflare — a request that reached the Railway origin
  // directly, or local dev. Railway's edge sets X-Real-IP to the address it
  // observed (documented: "for identifying client's remote IP"). The rightmost
  // X-Forwarded-For entry is NOT that on Railway (see the docblock above). It
  // stays only as the fallback for local dev, where nothing sets X-Real-IP and
  // Next fills XFF from the socket.
  const realIp = lastEntry(headers.get("x-real-ip"))
  if (realIp) return normalizeAddress(realIp)

  const xff = lastEntry(headers.get("x-forwarded-for"))
  return xff ? normalizeAddress(xff) : null
}

/** The last non-blank entry of a comma-separated header — the one the nearest hop wrote. */
function lastEntry(value: string | null): string {
  const parts = (value ?? "").split(",").map(clean).filter(Boolean)
  return parts[parts.length - 1] ?? ""
}

/**
 * Whether this request can be believed to have come through Cloudflare, and so
 * whether its `CF-Connecting-IP` can be believed.
 *
 * The hole this closes: anyone who reaches the Railway origin directly — its
 * `*.up.railway.app` hostname, bypassing Cloudflare — can set
 * `CF-Connecting-IP` (and `cf-ray`) to whatever they like. That is not only an
 * evasion route (rotate the header, get a fresh bucket per request); it is a
 * TARGETED LOCKOUT route, because they can set it to a VICTIM's address and
 * burn that victim's quota until the real person is refused. Turnstile does not
 * bound it either, since the rate limiter runs before the CAPTCHA check.
 *
 * - `PROVEN` — `CLOUDFLARE_ORIGIN_TOKEN` is set and the request carries it as
 *   `X-Origin-Token`, which a Cloudflare Transform Rule injects.
 * - `FORGED_OR_DIRECT` — the token is set and the request does not carry it:
 *   whatever Cloudflare headers it has were written by the caller, so none of
 *   them is believed, `cf-ray` included (a bare forged `cf-ray` used to send it
 *   down the null branch, and a null IP skips every per-IP limit).
 * - `ASSUMED` — no token configured: the Cloudflare headers are trusted as-is.
 *   The weaker behaviour, kept as the default so enabling the limiter does not
 *   depend on a dashboard change nobody has made yet.
 */
function cloudflareProof(request: Request): "PROVEN" | "FORGED_OR_DIRECT" | "ASSUMED" {
  const expected = process.env.CLOUDFLARE_ORIGIN_TOKEN
  if (!expected) return "ASSUMED"
  return sameSecret(clean(request.headers.get(ORIGIN_TOKEN_HEADER)), expected)
    ? "PROVEN"
    : "FORGED_OR_DIRECT"
}

/**
 * Constant-time string equality for the origin token. `===` stops at the first
 * differing character; this module is import-free (Edge-safe), so no
 * node:crypto `timingSafeEqual`. The length check leaks only the length.
 */
function sameSecret(given: string, expected: string): boolean {
  if (given.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i)
  return diff === 0
}

/**
 * The key a rate limiter should bucket on.
 *
 * IPv6 IS COLLAPSED TO ITS /64, and this is not cosmetic. Essentially every
 * residential ISP and VPS provider hands a customer a whole /64 — 2^64
 * addresses. Bucketing on the full address would let an IPv6 visitor take a
 * fresh address per request, through the entirely legitimate Cloudflare path,
 * and the limit would bound nothing at all. The /64 is the smallest unit that
 * reliably maps to one subscriber.
 *
 * IPv4 is returned unchanged: /32 is already the subscriber.
 */
export function toRateLimitBucket(ip: string): string {
  if (!ip.includes(":")) return ip
  return ipv6Prefix64(ip)
}

/** Trim, lowercase, and strip a zone id / brackets / trailing port. */
function normalizeAddress(value: string): string {
  let address = value.trim().toLowerCase()

  // "[2001:db8::1]:443" or "[2001:db8::1]"
  if (address.startsWith("[")) {
    const close = address.indexOf("]")
    if (close > 0) address = address.slice(1, close)
  } else if (!address.includes("::") && address.split(":").length === 2) {
    // "203.0.113.5:443" — an IPv4 with a port. A bare IPv6 always has more
    // than one colon, so this cannot strip half an address by mistake.
    address = address.split(":")[0]
  }

  // Zone index, e.g. "fe80::1%eth0"
  const zone = address.indexOf("%")
  if (zone > 0) address = address.slice(0, zone)

  // IPv4-mapped IPv6: "::ffff:203.0.113.5" is an IPv4 client.
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address)
  if (mapped) return mapped[1]

  return address
}

/** First four hextets of an IPv6 address, as a stable `/64` bucket string. */
function ipv6Prefix64(address: string): string {
  const halves = address.split("::")
  let groups: string[]

  if (halves.length === 2) {
    const head = halves[0] ? halves[0].split(":") : []
    const tail = halves[1] ? halves[1].split(":") : []
    const gap = Math.max(0, 8 - head.length - tail.length)
    groups = [...head, ...new Array(gap).fill("0"), ...tail]
  } else {
    groups = address.split(":")
  }

  const prefix = groups
    .slice(0, 4)
    .map((group) => {
      const trimmed = (group || "0").replace(/^0+(?=.)/, "")
      return trimmed === "" ? "0" : trimmed
    })

  while (prefix.length < 4) prefix.push("0")
  return `${prefix.join(":")}::/64`
}

function clean(value: string | null | undefined): string {
  return value?.trim() ?? ""
}
