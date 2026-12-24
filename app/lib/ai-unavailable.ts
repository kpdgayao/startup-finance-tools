/**
 * What a visitor is told when the model cannot be reached. The provider's own
 * message stays in the server log: it has told the public about this account's
 * billing. The id ties a visitor's report to the log line.
 */
export function aiUnavailable(
  route: string,
  cause: unknown,
  headers: Record<string, string>
): Response {
  const requestId = crypto.randomUUID();
  console.error(`[${route}] AI call failed, request ${requestId}:`, String(cause));
  return Response.json(
    { error: "The AI assistant is not available right now. Please try again later.", requestId },
    { status: 503, headers }
  );
}
