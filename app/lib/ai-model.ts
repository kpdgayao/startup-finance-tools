/**
 * The model behind both AI routes, read per request so ANTHROPIC_MODEL needs no
 * rebuild. An override is sent without an effort level, because older models,
 * Haiku 4.5 included, answer 400 to one. It must accept a forced tool call,
 * which the speaker quotation relies on and the larger current models refuse.
 */
export function aiModel(): { model: string; output_config?: { effort: "low" } } {
  const override = process.env.ANTHROPIC_MODEL;
  return override ? { model: override } : { model: "claude-haiku-5-5", output_config: { effort: "low" } };
}
