import { TURNSTILE_ACTION, TURNSTILE_TOKEN_HEADER } from "@/lib/turnstile-config";

/**
 * Cloudflare Turnstile in front of the AI routes: proof that a browser solved
 * a challenge. It makes the daily caps in ai-budget.ts harder to use up; it
 * does not replace them.
 *
 * Fails open when the fault is Cloudflare's or our configuration's, since no
 * visitor can cause that and the caps still hold. Fails closed on everything
 * a caller controls, a missing token included.
 *
 * Both keys are read per request, so setting or clearing them in Railway needs
 * no rebuild. With either one missing the check is off.
 */
const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const HOSTNAME = "startupfinance.tools";
const TIMEOUT_MS = 5_000;
const MAX_TOKEN_LENGTH = 2048; // Cloudflare's documented ceiling

// "bad-request" is left out on purpose: a strange enough token might cause it.
const OUR_SIDE_ERRORS = new Set(["missing-input-secret", "invalid-input-secret", "internal-error"]);

function keys() {
  const siteKey = process.env.TURNSTILE_SITE_KEY;
  const secret = process.env.TURNSTILE_SECRET_KEY;
  return siteKey && secret ? { siteKey, secret } : null;
}

function refuse(siteKey: string, headers: Record<string, string> = {}): Response {
  return Response.json(
    { error: "The security check did not go through. Please try again.", turnstileSiteKey: siteKey },
    { status: 403, headers }
  );
}

/**
 * Asks a caller without a token for one. Runs before the rate limiter: it
 * costs nothing, and counting it would halve the allowance a workshop room on
 * one Wi-Fi shares.
 */
export function requestCheck(request: Request): Response | null {
  const configured = keys();
  if (!configured) {
    console.error("[turnstile] TURNSTILE_SITE_KEY or TURNSTILE_SECRET_KEY is not set; only the caps protect the AI routes");
    return null;
  }
  return request.headers.get(TURNSTILE_TOKEN_HEADER) ? null : refuse(configured.siteKey);
}

/** Null when the caller may proceed. Runs after the rate limiter, before the budget. */
export async function verifyCheck(request: Request, headers: Record<string, string>): Promise<Response | null> {
  const configured = keys();
  if (!configured) return null;
  const { siteKey, secret } = configured;

  const token = request.headers.get(TURNSTILE_TOKEN_HEADER) ?? "";
  if (!token || token.length > MAX_TOKEN_LENGTH) return refuse(siteKey, headers);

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

  if (result.success === true && result.hostname === HOSTNAME && result.action === TURNSTILE_ACTION) return null;

  const codes = Array.isArray(result["error-codes"]) ? result["error-codes"] : [];
  // Every code, not some: one about the token means Cloudflare did judge it.
  if (result.success !== true && codes.length > 0 && codes.every((code) => OUR_SIDE_ERRORS.has(code))) {
    console.error("[turnstile] could not verify; letting the visitor through:", codes.join(", "));
    return null;
  }

  console.warn("[turnstile] refused:", { codes, hostname: result.hostname, action: result.action });
  return refuse(siteKey, headers);
}
