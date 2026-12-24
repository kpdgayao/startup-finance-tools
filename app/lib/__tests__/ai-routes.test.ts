import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AUDIENCE_PROFILES, ORGANIZER_TYPES } from "@/lib/speaking/rate-card";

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
/** Streams "Hello founder", then ends the way `ending` says. */
const streamEnding = (ending: string) => (res: ServerResponse) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (type: string, data: object) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send("message_start", {
    message: { id: "m", type: "message", role: "assistant", model: "x", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } },
  });
  // The model thinks first, in a block of its own.
  send("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "", signature: "" } });
  send("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "private reasoning" } });
  send("content_block_delta", { index: 0, delta: { type: "signature_delta", signature: "sig" } });
  send("content_block_stop", { index: 0 });
  send("content_block_start", { index: 1, content_block: { type: "text", text: "" } });
  send("content_block_delta", { index: 1, delta: { type: "text_delta", text: "Hello " } });
  send("content_block_delta", { index: 1, delta: { type: "text_delta", text: "founder" } });
  if (ending === "still writing") return;
  if (ending === "closed early") return res.end();
  if (ending === "connection broken") return setTimeout(() => res.destroy(), 20);
  if (ending === "overloaded_error") {
    send("error", { error: { type: ending, message: CREDIT_ERROR } });
    return res.end();
  }
  send("content_block_stop", { index: 1 });
  send("message_delta", { delta: { stop_reason: ending, stop_sequence: null }, usage: { output_tokens: 2 } });
  send("message_stop", {});
  res.end();
};
const streamHello = streamEnding("end_turn");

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
  vi.stubEnv("ANTHROPIC_MODEL", "");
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

describe.each([
  ["explain", explainBody],
  ["intake", intakeBody],
] as const)("the model behind %s", (route, body) => {
  const sent = async () => {
    reply = creditError;
    await call(route, body);
    return JSON.parse(received[0]);
  };

  // Its thinking counts toward max_tokens, and the same text is about 30% more
  // tokens than on Haiku 4.5, so the old limits would cut answers off.
  it("is Haiku 5.5, thinking lightly, with room to finish", async () => {
    const request = await sent();
    expect(request.model).toBe("claude-haiku-5-5");
    expect(request.output_config).toEqual({ effort: "medium" });
    expect(request.max_tokens).toBeGreaterThanOrEqual(3_000);
  });

  // Haiku 4.5 answers 400 to an effort level, and it is the way back.
  it("can be overridden, without settings that model may refuse", async () => {
    vi.stubEnv("ANTHROPIC_MODEL", "claude-haiku-4-5-20251001");
    const request = await sent();
    expect(request.model).toBe("claude-haiku-4-5-20251001");
    expect(request).not.toHaveProperty("output_config");
  });
});

// Given only the id, the model took "practitioners" for anyone who practises
// something, and cooperative officers were quoted the accountants' premium.
describe("who the description reader thinks is in the room", () => {
  const sent = async () => {
    reply = creditError;
    await call("intake", intakeBody);
    return JSON.parse(received[0]);
  };

  it("is chosen from the form's own wording, not from bare ids", async () => {
    const { description } = (await sent()).tools[0].input_schema.properties.audienceProfile;
    for (const { id, label, detail } of AUDIENCE_PROFILES) {
      expect(description).toContain(`"${id}": ${label} (${detail})`);
    }
  });

  it("is not a premium audience on a title like officers alone", async () => {
    expect((await sent()).system).toMatch(/- "audienceProfile"[^\n]*Officers, managers and members of a cooperative[^\n]*"non-specialist"/);
  });
});

// "The treasurers of 20 cooperatives" was read as 20 people, and a smaller
// room is a lower price.
describe("how the description reader counts the room", () => {
  it("is told that a number of organizations is not a headcount", async () => {
    reply = creditError;
    await call("intake", intakeBody);
    const { system, tools } = JSON.parse(received[0]);
    expect(system).toMatch(/- "audienceSize" counts PEOPLE[^\n]*"the treasurers of 20 cooperatives"[^\n]*leave it out/);
    expect(tools[0].input_schema.properties.audienceSize.description).toMatch(/people.*never.*organizations/i);
    expect(tools[0].input_schema.required).not.toContain("audienceSize");
  });
});

// Left blank, the organizer is priced as a company. Telling the model to leave
// the audience out for cooperative officers made it skip the cooperative too.
describe("who the description reader thinks is organizing", () => {
  const sent = async () => {
    reply = creditError;
    await call("intake", intakeBody);
    return JSON.parse(received[0]);
  };

  it("is chosen from the form's own wording, not from bare ids", async () => {
    const { description } = (await sent()).tools[0].input_schema.properties.organizerType;
    for (const { id, label, detail } of ORGANIZER_TYPES) {
      expect(description).toContain(`"${id}": ${label} (${detail})`);
    }
  });

  it("must be answered, along with the other fields that set the price", async () => {
    const { required, properties } = (await sent()).tools[0].input_schema;
    for (const field of ["organizerType", "audienceProfile", "complexity"]) {
      expect(required).toContain(field);
      expect(properties[field].enum).toContain("unstated");
    }
  });

  const read = async (description: string, input: object) => {
    reply = (res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id: "m", type: "message", role: "assistant", model: "x", stop_reason: "tool_use", stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
        content: [{ type: "tool_use", id: "t", name: "draft_engagement", input }],
      }));
    };
    const res = await call("intake", { description, today: "2026-12-24" });
    expect(res.status).toBe(200);
    return (await res.json()).draft;
  };
  const unstated = { organizerType: "unstated", audienceProfile: "unstated", complexity: "unstated", assumptions: [] };

  it("leaves an unstated field out, so the form keeps its default", async () => {
    expect(await read("A one-day workshop on cash flow for 30 people.", unstated)).toEqual({ assumptions: [] });
  });

  it.each(["Cooperative supervisors need a budgeting course.", "Training for 30 co-op treasurers.", "Staff of three COOPERATIVES in Benguet."])(
    "is a cooperative when the model overlooks one, and says so: %s",
    async (description) => {
      const draft = await read(description, { ...unstated, assumptions: [{ field: "organizerType", note: "Not stated." }] });
      expect(draft.organizerType).toBe("cooperative");
      expect(draft.assumptions).toEqual([{ field: "organizerType", note: expect.stringContaining("cooperative") }]);
    }
  );

  it("is never overruled when the model did name one", async () => {
    const draft = await read("The province invites 60 cooperative officers.", { ...unstated, organizerType: "government" });
    expect(draft.organizerType).toBe("government");
    expect(draft.assumptions).toEqual([]);
  });
});

describe("/api/ai/explain", () => {
  it("streams the explanation", async () => {
    reply = streamHello;
    const res = await call("explain", explainBody);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("Hello founder");
  });

  // Each of these used to reach the visitor as if the answer were complete, or
  // as a bare network error, and none of them left a line in the log.
  it.each(["max_tokens", "refusal", "closed early", "connection broken", "overloaded_error"])(
    "says so, and logs why, when the answer is cut off: %s",
    async (ending) => {
      reply = streamEnding(ending);
      const text = await (await call("explain", explainBody)).text();
      expect(text).toMatch(/^Hello founder\n\n.*stopped before the end/);
      expect(text).not.toContain(CREDIT_ERROR);
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("cut off"), expect.any(String));
    }
  );

  it("adds nothing to an answer that finished", async () => {
    reply = streamHello;
    expect(await (await call("explain", explainBody)).text()).toBe("Hello founder");
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("cut off"), expect.any(String));
  });

  it("logs nothing when it is the visitor who left", async () => {
    reply = streamEnding("still writing");
    const reader = (await call("explain", explainBody)).body!.getReader();
    await reader.read();
    await reader.cancel();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("cut off"), expect.any(String));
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

  it("checks a visitor once, then lets them keep asking", async () => {
    verdict = { success: true, hostname: "startupfinance.tools", action: "ai" };
    const first = await call(route, body, { "x-turnstile-token": "good" });
    const cookie = first.headers.get("set-cookie")!.split(";")[0];
    verdict = { success: false, "error-codes": ["invalid-input-response"] };
    expect((await call(route, body, { cookie })).status).not.toBe(403);
    expect(received).toHaveLength(2);
  });

  it("still counts a visitor with a pass against the limits", async () => {
    verdict = { success: true, hostname: "startupfinance.tools", action: "ai" };
    const first = await call(route, body, { "x-turnstile-token": "good" });
    const cookie = first.headers.get("set-cookie")!.split(";")[0];
    const { aiBudget } = await import("../ai-budget");
    vi.spyOn(aiBudget, "spend").mockReturnValue(false);
    expect((await call(route, body, { cookie })).status).toBe(429);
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
