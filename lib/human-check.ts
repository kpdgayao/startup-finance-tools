import { TURNSTILE_ACTION, TURNSTILE_TOKEN_HEADER } from "./turnstile-config";

/**
 * The browser half of the check in app/lib/turnstile.ts.
 *
 * The server hands over the site key only when it wants a check, so nothing is
 * downloaded from Cloudflare until someone presses an AI button, and the pages
 * stay prerendered. Most visitors never see the card this can open.
 */
const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const LOAD_FAILED =
  "The security check did not load. Turn off any content blocker for this site, then try again.";
const NOT_PASSED = "The security check did not go through. Please try again.";
const SILENT_LIMIT_MS = 30_000;

interface Turnstile {
  render(container: HTMLElement, options: Record<string, unknown>): string | undefined;
  remove(widgetId: string): void;
}
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

type Solve = (siteKey: string, signal: AbortSignal) => Promise<string>;

let knownSiteKey: string | null = null;

/**
 * Runs `send`, solving a check first when the server is known to want one.
 * `send` receives the headers to add. A token is single-use, so every attempt
 * gets its own, and a refused one is retried once.
 */
export async function withHumanCheck(
  send: (headers: Record<string, string>) => Promise<Response>,
  signal: AbortSignal,
  solve: Solve = solveTurnstile
): Promise<Response> {
  const attempt = async () => {
    if (!knownSiteKey) return send({});
    const token = await solve(knownSiteKey, signal).catch((err) => {
      knownSiteKey = null; // it may have changed: the next press asks the server
      throw err;
    });
    return send({ [TURNSTILE_TOKEN_HEADER]: token });
  };

  const response = await attempt();
  if (response.status !== 403) return response;

  const body = await response.clone().json().catch(() => null);
  if (typeof body?.turnstileSiteKey !== "string") return response;
  knownSiteKey = body.turnstileSiteKey;
  return attempt();
}

let loading: Promise<Turnstile> | null = null;

function loadTurnstile(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement("script");
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      loading = null; // so the next press tries again
      reject(new Error(LOAD_FAILED));
    };
    const timer = setTimeout(fail, SILENT_LIMIT_MS);
    script.src = SCRIPT_URL;
    script.onload = () => {
      if (!window.turnstile) return fail();
      clearTimeout(timer);
      resolve(window.turnstile);
    };
    script.onerror = fail;
    document.head.append(script);
  });
  return loading;
}

const solveTurnstile: Solve = async (siteKey, signal) => {
  signal.throwIfAborted();
  const turnstile = await new Promise<Turnstile>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    loadTurnstile().then(resolve, reject);
  });

  const previousFocus = document.activeElement;
  const card = document.createElement("div");
  // Only the card's own parts start hidden: the widget takes no room until it
  // wants a click, and it must be rendered to run at all.
  card.className = "fixed inset-x-4 bottom-4 z-50 mx-auto w-fit max-w-full";
  card.tabIndex = -1;
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "Security check");

  const prompt = document.createElement("p");
  prompt.className = "text-sm";
  prompt.textContent = "One quick check before the AI answers.";
  const widget = document.createElement("div");
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "text-sm underline underline-offset-4";
  cancel.textContent = "Cancel";
  prompt.hidden = cancel.hidden = true;
  card.append(prompt, widget, cancel);
  document.body.append(card);

  let widgetId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      const fail = () => reject(new Error(NOT_PASSED));
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort);
      cancel.onclick = () => reject(new Error("The security check was cancelled."));
      card.onkeydown = (e) => {
        if (e.key === "Escape") cancel.click();
      };
      timer = setTimeout(fail, SILENT_LIMIT_MS);

      widgetId = turnstile.render(widget, {
        sitekey: siteKey,
        action: TURNSTILE_ACTION,
        appearance: "interaction-only",
        theme: document.documentElement.classList.contains("dark") ? "dark" : "light",
        retry: "never",
        "response-field": false,
        callback: resolve,
        "error-callback": () => {
          fail();
          return true;
        },
        "timeout-callback": fail,
        "unsupported-callback": fail,
        "before-interactive-callback": () => {
          clearTimeout(timer); // now it waits for a person
          card.className += " space-y-3 border border-rule-strong bg-card p-4 text-card-foreground";
          prompt.hidden = cancel.hidden = false;
          card.focus();
        },
      });
    });
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener("abort", onAbort);
    if (widgetId) turnstile.remove(widgetId);
    const hadFocus = card.contains(document.activeElement);
    card.remove();
    if (hadFocus && previousFocus instanceof HTMLElement) previousFocus.focus();
  }
};
