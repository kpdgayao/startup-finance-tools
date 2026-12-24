/**
 * The largest body any route accepts. The biggest legitimate one is a
 * 4,000-character event description, about 12 KB when every character is a
 * three-byte one. Before this limit a 500 KB body went straight to the model.
 */
export const MAX_BODY_BYTES = 16_384;

export type ReadJsonResult =
  | { ok: true; body: unknown }
  | { ok: false; status: 400 | 413; error: string; headers?: Record<string, string> };

/**
 * Read a JSON body, giving up as soon as it passes the limit. Counted while
 * reading because Content-Length is absent on a chunked request.
 */
export async function readJson(
  request: Request,
  maxBytes: number = MAX_BODY_BYTES
): Promise<ReadJsonResult> {
  const reader = request.body?.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;

  try {
    while (reader) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        // The rest of the body is never read, which ends this connection. The
        // header stops a proxy from reusing it for someone else's request.
        return {
          ok: false,
          status: 413,
          error: "That is too much text to send at once.",
          headers: { Connection: "close" },
        };
      }
      text += decoder.decode(value, { stream: true });
    }
    return { ok: true, body: JSON.parse(text + decoder.decode()) };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON body." };
  }
}
