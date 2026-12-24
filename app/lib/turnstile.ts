import { createHmac, timingSafeEqual } from "node:crypto";
import { TURNSTILE_ACTION, TURNSTILE_TOKEN_HEADER } from "@/lib/turnstile-config";
import { resolveClientIp, toRateLimitBucket } from "./client-ip";
import { RateLimiter } from "./rate-limit";

/**
 * Cloudflare Turnstile in front of the AI routes: proof that a browser solved
 * a challenge. It makes the daily caps in ai-budget.ts harder to use up; it
 * does not replace them.
 *
 * Fails open when Cloudflare is at fault, or our secret is wrong or missing,
 * since no visitor can cause that and the caps still hold. Fails closed on
 * everything a caller controls, a missing token included.
 *
 * A wrong SITE key fails closed too, and silently: only the browser finds out.
 * After changing the keys, press an AI button on the live site.
 *
 * Once checked, a visitor carries a signed pass for an hour, because Cloudflare
 * takes seconds and starts asking for clicks when it is run again and again. A
 * pass works from one address and for 20 requests, so a script that solves a
 * check or two cannot spend the whole site's daily budget.
 *
 * Both keys are read per request, so setting or clearing them in Railway needs
 * no rebuild. With either one missing the check is off.
 */
const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const HOSTNAME = "startupfinance.tools";
const TIMEOUT_MS = 5_000;
const PASS_COOKIE = "ai-pass";
const PASS_SECONDS = 60 * 60;
const passUses = new RateLimiter(20, PASS_SECONDS * 1000);

// Up to Cloudflare's documented length, in the characters its tokens use.
// Anything else might draw an HTML block page from Cloudflare's own firewall,
// and an answer that is not JSON counts as Cloudflare being broken.
const TOKEN_SHAPE = /^[\w.-]{1,2048}$/;

// "bad-request" is left out on purpose: a strange enough token might cause it.
const OUR_SIDE_ERRORS = new Set(["missing-input-secret", "invalid-input-secret", "internal-error"]);

function keys() {
  const siteKey = process.env.TURNSTILE_SITE_KEY?.trim();
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  // The site key goes to every visitor. Secrets are the longer of the two, so
  // this catches a swapped pair before the secret is handed out.
  return siteKey && secret && siteKey.length < secret.length ? { siteKey, secret } : null;
}

function refuse(siteKey: string, headers: Record<string, string> = {}): Response {
  return Response.json(
    { error: "The security check did not go through. Please try again.", turnstileSiteKey: siteKey },
    { status: 403, headers }
  );
}

/** Signed with the Turnstile secret, so changing that ends every pass. */
function signPass(request: Request, secret: string, expires: number): string {
  const ip = resolveClientIp(request);
  const visitor = ip ? toRateLimitBucket(ip) : "unknown";
  return createHmac("sha256", secret).update(`${PASS_COOKIE}|${expires}|${visitor}`).digest("base64url");
}

/** The signature of the caller's pass, or null without a valid one. */
function readPass(request: Request, secret: string): string | null {
  const cookie = request.headers.get("cookie") ?? "";
  const [, expires, signature] = cookie.match(/(?:^|;\s*)ai-pass=(\d{1,15})\.([\w-]{43})(?:;|$)/) ?? [];
  if (!signature || Number(expires) <= Date.now()) return null;
  const expected = signPass(request, secret, Number(expires));
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ? signature : null;
}

/**
 * Asks a caller without a token or a pass for a check. Runs before the rate limiter: it
 * costs nothing, and counting it would halve the allowance a workshop room on
 * one Wi-Fi shares.
 */
export function requestCheck(request: Request): Response | null {
  const configured = keys();
  if (!configured) {
    console.error("[turnstile] TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are not both set, or are swapped; only the caps protect the AI routes");
    return null;
  }
  if (request.headers.get(TURNSTILE_TOKEN_HEADER) || readPass(request, configured.secret)) return null;
  return refuse(configured.siteKey);
}

/**
 * Null when the caller may proceed. Runs after the rate limiter, before the
 * budget. Adds a new pass to `headers`, which the route sends with its answer.
 */
export async function verifyCheck(request: Request, headers: Record<string, string>): Promise<Response | null> {
  const configured = keys();
  if (!configured) return null;
  const { siteKey, secret } = configured;
  const pass = readPass(request, secret);
  if (pass && passUses.checkKey(pass).allowed) return null;

  const token = request.headers.get(TURNSTILE_TOKEN_HEADER) ?? "";
  if (!TOKEN_SHAPE.test(token)) return refuse(siteKey, headers);

  let result: { success?: unknown; hostname?: unknown; action?: unknown; "error-codes"?: unknown };
  try {
    const res = await fetch(SITEVERIFY_URL, {
      method: "POST",
      body: new URLSearchParams({ secret, response: token }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    result = await res.json();
    if (typeof result !== "object" || result === null || !("success" in result)) {
      throw new Error(`unexpected answer, status ${res.status}`);
    }
  } catch (err) {
    console.error("[turnstile] could not verify; letting the visitor through:", String(err));
    return null;
  }

  if (result.success === true && result.hostname === HOSTNAME && result.action === TURNSTILE_ACTION) {
    const expires = Date.now() + PASS_SECONDS * 1000;
    headers["Set-Cookie"] =
      `${PASS_COOKIE}=${expires}.${signPass(request, secret, expires)}; ` +
      `Path=/api; Max-Age=${PASS_SECONDS}; HttpOnly; Secure; SameSite=Strict`;
    return null;
  }

  const codes = Array.isArray(result["error-codes"]) ? result["error-codes"] : [];
  // Every code, not some: one about the token means Cloudflare did judge it.
  if (result.success !== true && codes.length > 0 && codes.every((code) => OUR_SIDE_ERRORS.has(code))) {
    console.error("[turnstile] could not verify; letting the visitor through:", codes.join(", "));
    return null;
  }

  console.warn("[turnstile] refused:", { codes, hostname: result.hostname, action: result.action });
  return refuse(siteKey, headers);
}
