import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TURNSTILE_TOKEN_HEADER } from "@/lib/turnstile-config";
import { requestCheck, verifyCheck } from "../turnstile";

const passed = { success: true, hostname: "startupfinance.tools", action: "ai" };
const fetchMock = vi.fn<typeof fetch>();
const answer = (body: unknown) => fetchMock.mockResolvedValueOnce(Response.json(body));
const ask = (token?: string) =>
  new Request("https://example.test/api", {
    method: "POST",
    headers: token === undefined ? {} : { [TURNSTILE_TOKEN_HEADER]: token },
  });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("TURNSTILE_SITE_KEY", "site-key");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "secret-key");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("requestCheck", () => {
  it("hands the site key to a caller with no token", async () => {
    const res = requestCheck(ask());
    expect(res?.status).toBe(403);
    expect((await res!.json()).turnstileSiteKey).toBe("site-key");
  });

  it("lets a caller with a token through to be verified", () => {
    expect(requestCheck(ask("tok"))).toBeNull();
  });

  // Half a configuration cannot check anyone, so it must not block anyone.
  it.each(["TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY"])("is off, and says so, without %s", async (name) => {
    vi.stubEnv(name, "");
    expect(requestCheck(ask())).toBeNull();
    expect(await verifyCheck(ask(), {})).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });
});

describe("keys", () => {
  // The site key goes to every visitor, so the secret must never sit in it.
  it("never sends out the secret when the two keys are swapped", async () => {
    vi.stubEnv("TURNSTILE_SITE_KEY", "1x0000000000000000000000000000000AA");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "1x00000000000000000000AA");
    expect(requestCheck(ask())).toBeNull();
    expect(await verifyCheck(ask("tok"), {})).toBeNull();
    expect(console.error).toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("1x00000");
  });

  it("ignores stray spaces around a pasted key", async () => {
    vi.stubEnv("TURNSTILE_SITE_KEY", " site-key ");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "secret-key\n");
    expect((await requestCheck(ask())!.json()).turnstileSiteKey).toBe("site-key");
    answer(passed);
    await verifyCheck(ask("tok"), {});
    expect(String(fetchMock.mock.calls[0]![1]!.body)).toBe("secret=secret-key&response=tok");
  });
});

describe("verifyCheck", () => {
  it("accepts a check solved on this site", async () => {
    answer(passed);
    expect(await verifyCheck(ask("tok"), {})).toBeNull();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(String(init!.body)).toBe("secret=secret-key&response=tok");
  });

  it.each([
    ["another site", { ...passed, hostname: "evil.example" }],
    ["a local page", { ...passed, hostname: "localhost" }],
    ["another feature", { ...passed, action: "signup" }],
    ["nothing (invalid)", { success: false, "error-codes": ["invalid-input-response"] }],
    ["an earlier request (replay)", { success: false, "error-codes": ["timeout-or-duplicate"] }],
    ["a malformed request", { success: false, "error-codes": ["bad-request"] }],
    ["an invalid token during a Cloudflare error", { success: false, "error-codes": ["internal-error", "invalid-input-response"] }],
    ["a truthy non-boolean success", { ...passed, success: "false" }],
  ])("refuses a check solved for %s", async (_name, body) => {
    answer(body);
    const res = await verifyCheck(ask("tok"), { "X-RateLimit-Limit": "20" });
    expect(res?.status).toBe(403);
    expect(res?.headers.get("x-ratelimit-limit")).toBe("20");
    expect((await res!.json()).turnstileSiteKey).toBe("site-key");
  });

  it("refuses an over-long token without asking Cloudflare", async () => {
    expect((await verifyCheck(ask("x".repeat(2049)), {}))?.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Cloudflare's firewall could answer such a token with an HTML page, which
  // would otherwise count as Cloudflare being broken and let the caller in.
  it.each(["<script>alert(1)</script>", "' OR 1=1--", "a b", "../../etc/passwd"])(
    "refuses %s without asking Cloudflare",
    async (token) => {
      fetchMock.mockResolvedValue(new Response("<html>blocked", { status: 403 }));
      expect((await verifyCheck(ask(token), {}))?.status).toBe(403);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  // None of these can be caused by the visitor. The daily caps still apply.
  it.each([
    ["is unreachable", () => fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"))],
    ["answers something that is not JSON", () => fetchMock.mockResolvedValueOnce(new Response("<html>"))],
    ["answers JSON that is not a verdict", () => answer(null)],
    ["has an internal error", () => answer({ success: false, "error-codes": ["internal-error"] })],
    ["rejects our secret", () => answer({ success: false, "error-codes": ["invalid-input-secret"] })],
  ])("lets the visitor through, and logs it, when Cloudflare %s", async (_name, arrange) => {
    arrange();
    expect(await verifyCheck(ask("tok"), {})).toBeNull();
    expect(console.error).toHaveBeenCalled();
  });

  it("never logs the secret or the token", async () => {
    answer({ success: false, "error-codes": ["invalid-input-secret"] });
    await verifyCheck(ask("tok-private"), {});
    answer({ success: false, "error-codes": ["invalid-input-response"] });
    await verifyCheck(ask("tok-private"), {});
    const logged = JSON.stringify([vi.mocked(console.error).mock.calls, vi.mocked(console.warn).mock.calls]);
    expect(logged).not.toMatch(/secret-key|tok-private/);
  });
});
