/** Shared by the browser and the AI routes, so it must import nothing. */
export const TURNSTILE_TOKEN_HEADER = "x-turnstile-token";

/** Which feature a check was solved for. Cloudflare echoes it to the server. */
export const TURNSTILE_ACTION = "ai";
