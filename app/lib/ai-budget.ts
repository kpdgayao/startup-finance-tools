import { RateLimiter } from "./rate-limit";

const DAY_MS = 24 * 60 * 60 * 1000;

export const DAILY_LIMIT_MESSAGE =
  "The AI assistant has reached its limit for today. Please try again tomorrow.";

/**
 * How many paid model calls are allowed in any 24 hours.
 *
 * The per-minute limiters stop bursts, not a patient caller who stays under
 * them. Spend it only once a request is valid and about to reach the model, so
 * junk cannot use it up.
 *
 * In memory, because this app has no database: a deploy or restart resets it,
 * and it is per instance (production runs one). The hard ceiling is the
 * monthly spend limit in the Anthropic Console.
 */
export class AiBudget {
  private readonly visitors: RateLimiter;
  private readonly total: RateLimiter;

  constructor(limits: { perVisitor: number; total: number }) {
    this.visitors = new RateLimiter(limits.perVisitor, DAY_MS);
    this.total = new RateLimiter(limits.total, DAY_MS);
  }

  spend(request: Request): boolean {
    return this.visitors.check(request).allowed && this.total.checkKey("all").allowed;
  }
}

/** One budget for both AI routes. 150 leaves room for a workshop on one Wi-Fi. */
export const aiBudget = new AiBudget({ perVisitor: 150, total: 300 });
