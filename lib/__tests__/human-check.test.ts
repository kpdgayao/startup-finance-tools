import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TURNSTILE_TOKEN_HEADER } from "@/lib/turnstile-config";

const challenged = () => Response.json({ error: "Check needed", turnstileSiteKey: "site-key" }, { status: 403 });
let withHumanCheck: typeof import("@/lib/human-check").withHumanCheck;

beforeEach(async () => {
  vi.resetModules(); // the loaded script is per page load
  ({ withHumanCheck } = await import("@/lib/human-check"));
});

const signal = new AbortController().signal;
const solver = () => {
  let n = 0;
  return vi.fn(async () => `tok-${++n}`);
};

describe("withHumanCheck", () => {
  it("runs no check when the server does not ask for one", async () => {
    const solve = solver();
    const send = vi.fn(async () => new Response("ok"));
    expect(await (await withHumanCheck(send, signal, solve)).text()).toBe("ok");
    expect(send).toHaveBeenCalledExactlyOnceWith({});
    expect(solve).not.toHaveBeenCalled();
  });

  it("solves the check and resends with the token when asked", async () => {
    const solve = solver();
    const send = vi.fn().mockResolvedValueOnce(challenged()).mockResolvedValueOnce(new Response("ok"));
    expect(await (await withHumanCheck(send, signal, solve)).text()).toBe("ok");
    expect(solve).toHaveBeenCalledExactlyOnceWith("site-key", signal);
    expect(send).toHaveBeenLastCalledWith({ [TURNSTILE_TOKEN_HEADER]: "tok-1" });
  });

  // The pass is a cookie scripts cannot read, so only the server knows.
  it("lets the server decide whether the next call needs a check", async () => {
    const solve = solver();
    const send = vi.fn().mockResolvedValueOnce(challenged()).mockImplementation(async () => new Response("ok"));
    await withHumanCheck(send, signal, solve);
    await withHumanCheck(send, signal, solve);
    expect(send).toHaveBeenLastCalledWith({});
    expect(solve).toHaveBeenCalledOnce();
  });

  it("gives up after one refused token and returns the readable refusal", async () => {
    const solve = solver();
    const send = vi.fn(async () => challenged());
    const res = await withHumanCheck(send, signal, solve);
    expect(send).toHaveBeenCalledTimes(2);
    expect((await res.json()).error).toBe("Check needed");
  });

  it("passes a 403 from anything else straight back", async () => {
    const solve = solver();
    const res = await withHumanCheck(async () => new Response("<html>blocked", { status: 403 }), signal, solve);
    expect(await res.text()).toBe("<html>blocked");
    expect(solve).not.toHaveBeenCalled();
  });

  // The owner may have turned the check off or changed its keys since.
  it("asks the server again after a check that could not be solved", async () => {
    const send = vi.fn().mockResolvedValueOnce(challenged()).mockImplementation(async () => new Response("ok"));
    const broken = vi.fn().mockRejectedValue(new Error("no such widget"));
    await expect(withHumanCheck(send, signal, broken)).rejects.toThrow("no such widget");
    expect(await (await withHumanCheck(send, signal, broken)).text()).toBe("ok");
    expect(send).toHaveBeenLastCalledWith({});
  });
});

describe("while Cloudflare's script is loading", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("stops at once when the visitor closes the panel", async () => {
    vi.stubGlobal("document", { createElement: () => ({ remove() {} }), head: { append() {} } });
    const controller = new AbortController();
    const pending = withHumanCheck(async () => challenged(), controller.signal);
    setTimeout(() => controller.abort(), 20);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  }, 1_000);
});
