import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import sitemap from "@/app/sitemap";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const NOTICE = "app/privacy/page.tsx";

function sources(): string[] {
  return ["app", "components", "lib"].flatMap((root) =>
    readdirSync(join(ROOT, root), { recursive: true, encoding: "utf8" })
      .map((f) => `${root}/${f.split(sep).join("/")}`)
      .filter((f) => /\.tsx?$/.test(f) && !f.includes("__tests__") && f !== NOTICE)
  );
}

describe("privacy notice", () => {
  it("can be reached from the footer and the sitemap", () => {
    expect(read("components/layout/footer.tsx")).toContain('href="/privacy"');
    expect(sitemap().map((p) => p.url)).toContain("https://startupfinance.tools/privacy");
  });

  it("names every outside service the code uses", () => {
    const notice = read(NOTICE);
    for (const name of ["Google Analytics", "Anthropic", "Cloudflare Turnstile"]) {
      expect(notice).toContain(name);
    }
  });

  it("covers every file that saves to the browser for later", () => {
    const found = sources().filter((f) => /\blocalStorage\.setItem\(/.test(read(f)));
    expect(
      found.sort(),
      `A new file saves what a visitor typed. Reread "Saved on your device" in ${NOTICE}.`
    ).toEqual([
      "app/tools/compliance-checklist/page.tsx",
      "app/tools/fundraising-guide/page.tsx",
      "lib/speaking/use-quotation-storage.ts",
    ]);
  });
});
