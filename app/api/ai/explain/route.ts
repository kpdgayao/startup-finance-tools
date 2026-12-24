import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { getSystemPrompt, isValidToolId } from "@/lib/ai/prompts";
import { aiBudget, DAILY_LIMIT_MESSAGE } from "@/app/lib/ai-budget";
import { aiModel } from "@/app/lib/ai-model";
import { aiUnavailable } from "@/app/lib/ai-unavailable";
import { RateLimiter } from "@/app/lib/rate-limit";
import { readJson } from "@/app/lib/read-json";
import { requestCheck, verifyCheck } from "@/app/lib/turnstile";

// Per visitor, and a room of workshop participants on one Wi-Fi is one visitor
// here, so this leaves space for several people pressing Explain at once.
const rateLimiter = new RateLimiter(20, 60_000);

const CUT_OFF = "\n\n*This answer stopped before the end. Please close it and try again.*";

const requestSchema = z.object({
  toolId: z.string(),
  data: z.record(z.string(), z.unknown()),
});

export async function POST(request: Request) {
  const checkNeeded = requestCheck(request);
  if (checkNeeded) return checkNeeded;

  const { allowed, headers: rateLimitHeaders } = rateLimiter.check(request);
  if (!allowed) {
    return Response.json(
      { error: "Too many requests. Please try again later." },
      { status: 429, headers: rateLimitHeaders }
    );
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return aiUnavailable("ai/explain", new Error("ANTHROPIC_API_KEY is not set"), rateLimitHeaders);

  const read = await readJson(request);
  if (!read.ok) {
    return Response.json(
      { error: read.error },
      { status: read.status, headers: { ...rateLimitHeaders, ...read.headers } }
    );
  }

  const parsed = requestSchema.safeParse(read.body);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request: toolId (string) and data (object) required." },
      { status: 400, headers: rateLimitHeaders }
    );
  }

  const { toolId, data } = parsed.data;

  if (!isValidToolId(toolId)) {
    return Response.json(
      { error: `Unknown tool: ${toolId}` },
      { status: 400, headers: rateLimitHeaders }
    );
  }

  const refused = await verifyCheck(request, rateLimitHeaders);
  if (refused) return refused;

  if (!aiBudget.spend(request)) {
    return Response.json(
      { error: DAILY_LIMIT_MESSAGE },
      { status: 429, headers: rateLimitHeaders }
    );
  }

  const systemPrompt = getSystemPrompt(toolId);
  // Not indented: indentation grows with the square of the nesting depth, so a
  // small nested body could become a very large prompt.
  const userMessage = `Here are my calculator inputs and results:\n\n${JSON.stringify(data)}\n\nPlease explain what these results mean for my startup.`;

  try {
    const client = new Anthropic({ apiKey });

    const stream = client.messages.stream({
      ...aiModel(),
      max_tokens: 4_096, // thinking counts too; the prompt keeps the answer short
      system: systemPrompt,
      messages: [{ role: "user", content: userMessage }],
    });

    // Wait for the first event before answering. A refused call only surfaces
    // here, and once the 200 has gone out the only way to report it is to cut
    // the connection, which the visitor sees as a bare 502.
    const events = stream[Symbol.asyncIterator]();
    let next = await events.next();

    let visitorLeft = false;
    const readableStream = new ReadableStream({
      async start(controller) {
        const encoder = new TextEncoder();
        let sent = 0;
        let ending = "the connection closed early";
        try {
          while (!next.done) {
            const event = next.value;
            if (
              event.type === "content_block_delta" &&
              event.delta.type === "text_delta"
            ) {
              controller.enqueue(encoder.encode(event.delta.text));
              sent += event.delta.text.length;
            }
            if (event.type === "message_delta") ending = String(event.delta.stop_reason);
            next = await events.next();
          }
        } catch (err) {
          ending = String(err);
        }
        if (visitorLeft) return;
        // Only end_turn is a whole answer. The SDK's stream also just stops when
        // the length limit is hit or the connection closes, so without this the
        // visitor gets half an answer that looks finished.
        if (ending !== "end_turn") {
          console.error(`[ai/explain] answer cut off after ${sent} characters:`, ending);
          controller.enqueue(encoder.encode(CUT_OFF));
        }
        controller.close();
      },
      // The visitor left: stop paying for text nobody will read.
      cancel() {
        visitorLeft = true;
        stream.abort();
      },
    });

    return new Response(readableStream, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Transfer-Encoding": "chunked",
        ...rateLimitHeaders,
      },
    });
  } catch (err) {
    return aiUnavailable("ai/explain", err, rateLimitHeaders);
  }
}
