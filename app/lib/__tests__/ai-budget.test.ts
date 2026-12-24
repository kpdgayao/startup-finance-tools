import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiBudget } from "../ai-budget";

const from = (ip: string) =>
  new Request("https://example.test/api/ai/explain", { method: "POST", headers: { "x-real-ip": ip } });

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_ORIGIN_TOKEN", "");
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("AiBudget", () => {
  it("stops one visitor at their daily allowance without stopping others", () => {
    const budget = new AiBudget({ perVisitor: 2, total: 10 });
    expect([1, 2, 3].map(() => budget.spend(from("203.0.113.5")))).toEqual([true, true, false]);
    expect(budget.spend(from("203.0.113.6"))).toBe(true);
  });

  // The backstop for a caller who can change address on every request.
  it("stops everyone at the total, however many addresses are used", () => {
    const budget = new AiBudget({ perVisitor: 2, total: 3 });
    const results = [1, 2, 3, 4].map((n) => budget.spend(from(`203.0.113.${n}`)));
    expect(results).toEqual([true, true, true, false]);
  });

  it("does not let a refused visitor use up the shared total", () => {
    const budget = new AiBudget({ perVisitor: 1, total: 2 });
    for (let i = 0; i < 5; i++) budget.spend(from("203.0.113.5"));
    expect(budget.spend(from("203.0.113.6"))).toBe(true);
  });

  it("allows calls again after a day", () => {
    const budget = new AiBudget({ perVisitor: 1, total: 1 });
    budget.spend(from("203.0.113.5"));
    vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1);
    expect(budget.spend(from("203.0.113.5"))).toBe(true);
  });
});
