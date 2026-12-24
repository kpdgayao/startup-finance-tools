import { describe, expect, it } from "vitest";
import { getSystemPrompt } from "@/lib/ai/prompts";
import { TOOLS } from "@/lib/constants";

const LIST = "OTHER TOOLS IN THIS TOOLKIT";
const founderTools = TOOLS.filter((t) => t.id !== "speaker-quotation");

// Asked to suggest tools without being told which exist, the model invented them.
describe("the tools the AI may suggest", () => {
  it.each(founderTools.map((t) => t.id))("%s is told every other founder tool by its real name", (id) => {
    const listed = getSystemPrompt(id).split(LIST)[1]?.match(/^- .+?(?=: )/gm);
    expect(listed).toEqual(founderTools.filter((t) => t.id !== id).map((t) => `- ${t.name}`));
  });

  it("are not offered to an event organizer reading a quotation", () => {
    const prompt = getSystemPrompt("speaker-quotation");
    expect(prompt).not.toContain(LIST);
    expect(prompt).not.toMatch(/other tools/i);
  });
});
