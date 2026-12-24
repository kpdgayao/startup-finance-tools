import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

describe("security headers", () => {
  it.each([
    ["Strict-Transport-Security", /max-age=\d{8}/],
    ["X-Content-Type-Options", /^nosniff$/],
    // Same-origin framing stays allowed: responsive checks load pages in iframes.
    ["X-Frame-Options", /^SAMEORIGIN$/],
    ["Referrer-Policy", /^strict-origin-when-cross-origin$/],
  ])("every path sends %s", async (key, value) => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const all = rules.find((rule) => rule.source === "/(.*)");
    expect(all?.headers.find((h) => h.key === key)?.value).toMatch(value);
  });

  it("lets the image optimizer read only the portrait the site uses", () => {
    expect(nextConfig.images?.remotePatterns).toBeUndefined();
    expect(nextConfig.images?.localPatterns).toEqual([{ pathname: "/about-portrait.jpg", search: "" }]);
  });
});
