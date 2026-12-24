import { describe, expect, it } from "vitest";
import { readJson } from "../read-json";

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request("https://example.test/api", {
    method: "POST",
    body,
    headers,
    duplex: "half",
  } as RequestInit);

describe("readJson", () => {
  it("returns the parsed body when it fits", async () => {
    expect(await readJson(post('{"a":"₱1"}'), 100)).toEqual({ ok: true, body: { a: "₱1" } });
  });

  it("refuses a body over the limit with 413", async () => {
    const result = await readJson(post(JSON.stringify({ a: "x".repeat(200) })), 100);
    expect(result).toMatchObject({ ok: false, status: 413 });
  });

  it("counts bytes, not characters", async () => {
    const result = await readJson(post(JSON.stringify({ a: "₱".repeat(40) })), 100);
    expect(result).toMatchObject({ ok: false, status: 413 });
  });

  // A chunked request declares no length, so the size has to be enforced while
  // reading, and reading has to stop rather than buffer the rest.
  it("stops reading an undeclared oversized stream", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(50).fill(97));
        if (pulled > 1000) controller.close();
      },
    });
    expect(await readJson(post(endless), 100)).toMatchObject({ ok: false, status: 413 });
    expect(pulled).toBeLessThan(10);
  });

  it("refuses malformed JSON with 400", async () => {
    expect(await readJson(post("{nope"), 100)).toMatchObject({ ok: false, status: 400 });
  });
});
