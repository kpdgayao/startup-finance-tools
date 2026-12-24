import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The routes run for real against a local stand-in for the Anthropic API, so
// these cover what a visitor receives rather than how the SDK is called.
const CREDIT_ERROR = "Your credit balance is too low to access the Anthropic API.";
let server: Server;
let received: string[] = [];
let reply: (res: ServerResponse) => void;

const creditError = (res: ServerResponse) => {
  res.writeHead(400, { "content-type": "application/json" });
  res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: CREDIT_ERROR } }));
};
const streamHello = (res: ServerResponse) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (type: string, data: object) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send("message_start", {
    message: { id: "m", type: "message", role: "assistant", model: "x", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } },
  });
  send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  send("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Hello " } });
  send("content_block_delta", { index: 0, delta: { type: "text_delta", text: "founder" } });
  send("content_block_stop", { index: 0 });
  send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } });
  send("message_stop", {});
  res.end();
};

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push(body);
      reply(res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  received = [];
  vi.resetModules(); // each test gets fresh limiters
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
  vi.stubEnv("ANTHROPIC_BASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv("CLOUDFLARE_ORIGIN_TOKEN", "");
  vi.stubEnv("TURNSTILE_SITE_KEY", "");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const call = async (route: "explain" | "intake", body: unknown, headers: Record<string, string> = {}) => {
  const { POST } =
    route === "explain"
      ? await import("../../api/ai/explain/route")
      : await import("../../api/speaking/intake/route");
  return POST(
    new Request("https://example.test/api", {
      method: "POST",
      headers: { "x-real-ip": "203.0.113.5", ...headers },
      body: JSON.stringify(body),
    })
  );
};
const explainBody = { toolId: "break-even", data: { price: 100 } };
const intakeBody = { description: "A one-day bookkeeping workshop for forty owners.", today: "2026-12-24" };

describe("/api/ai/explain", () => {
  it("streams the explanation", async () => {
    reply = streamHello;
    const res = await call("explain", explainBody);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("Hello founder");
  });

  it("answers 413 to an oversized body without calling the model", async () => {
    reply = streamHello;
    const res = await call("explain", { toolId: "break-even", data: { x: "y".repeat(100_000) } });
    expect(res.status).toBe(413);
    expect(received).toHaveLength(0);
    // The unread rest of the body ends this connection. Saying so stops the
    // proxy from handing it to the next visitor, whose request would fail.
    expect(res.headers.get("connection")).toBe("close");
  });

  // Indented JSON grows with the square of the nesting depth.
  it("does not inflate deeply nested input on its way to the model", async () => {
    reply = streamHello;
    let nested: unknown = 1;
    for (let i = 0; i < 1500; i++) nested = [nested];
    await call("explain", { toolId: "break-even", data: { nested } });
    expect(received).toHaveLength(1);
    expect(received[0].length).toBeLessThan(40_000);
  });

  it("refuses a toolId that only exists on Object.prototype", async () => {
    reply = streamHello;
    const res = await call("explain", { toolId: "constructor", data: {} });
    expect(res.status).toBe(400);
    expect(received).toHaveLength(0);
  });
});

describe.each([
  ["explain", explainBody],
  ["intake", intakeBody],
] as const)("%s when the AI provider fails", (route, body) => {
  it("answers 503 without repeating the provider's message", async () => {
    reply = creditError;
    const res = await call(route, body);
    const text = await res.text();
    expect(res.status).toBe(503);
    expect(text).not.toMatch(/credit|anthropic|billing/i);
    expect(JSON.parse(text).requestId).toBeTruthy();
  });

  it("logs the real cause for the owner", async () => {
    reply = creditError;
    await call(route, body);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).toContain("credit balance");
  });

  it("does not name the missing key to a visitor", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const res = await call(route, body);
    expect(res.status).toBe(503);
    expect(await res.text()).not.toMatch(/anthropic|key/i);
  });
});

describe.each([
  ["explain", explainBody],
  ["intake", intakeBody],
] as const)("%s with the human check on", (route, body) => {
  let verdict: object;
  beforeEach(() => {
    vi.stubEnv("TURNSTILE_SITE_KEY", "site-key");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "secret-key");
    reply = streamHello;
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) =>
      String(url).startsWith("https://challenges.cloudflare.com/") ? Response.json(verdict) : realFetch(url, init)
    );
  });

  // Asking for the check must not use up the allowance a workshop room shares.
  it("asks every caller without a token for one, at no cost", async () => {
    const { aiBudget } = await import("../ai-budget");
    const spend = vi.spyOn(aiBudget, "spend");
    for (let i = 0; i < 40; i++) expect((await call(route, body)).status).toBe(403);
    expect(spend).not.toHaveBeenCalled();
    expect(received).toHaveLength(0);
  });

  it("does not spend the budget or call the model on a refused token", async () => {
    const { aiBudget } = await import("../ai-budget");
    const spend = vi.spyOn(aiBudget, "spend");
    verdict = { success: false, "error-codes": ["invalid-input-response"] };
    expect((await call(route, body, { "x-turnstile-token": "bad" })).status).toBe(403);
    expect(spend).not.toHaveBeenCalled();
    expect(received).toHaveLength(0);
  });

  it("limits how often a caller can have tokens checked", async () => {
    verdict = { success: false, "error-codes": ["invalid-input-response"] };
    const statuses = [];
    for (let i = 0; i < 25; i++) statuses.push((await call(route, body, { "x-turnstile-token": "bad" })).status);
    expect(statuses.at(-1)).toBe(429);
  });

  it("calls the model once the check passes", async () => {
    verdict = { success: true, hostname: "startupfinance.tools", action: "ai" };
    await call(route, body, { "x-turnstile-token": "good" });
    expect(received).toHaveLength(1);
  });
});

describe("daily budget", () => {
  it("is shared by both AI routes", async () => {
    const { aiBudget } = await import("../ai-budget");
    vi.spyOn(aiBudget, "spend").mockReturnValue(false);
    for (const [route, body] of [["explain", explainBody], ["intake", intakeBody]] as const) {
      expect((await call(route, body)).status).toBe(429);
    }
    expect(received).toHaveLength(0);
  });
});

describe("every API route", () => {
  const root = path.resolve(__dirname, "../../api");
  const routes = fs
    .readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith("route.ts"));

  it.each(routes)("%s is rate limited and size limited", (file) => {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    expect(source).toContain("rateLimiter.check(request)");
    expect(source).toContain("readJson(request");
    if (source.includes("@anthropic-ai/sdk")) {
      expect(source).toContain("aiBudget.spend(request)");
      expect(source).toContain("requestCheck(request)");
      expect(source).toContain("verifyCheck(request");
    }
  });
});
