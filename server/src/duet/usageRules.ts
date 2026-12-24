// The web app uses this too, so nothing from Node here.

/** "Weekly · Fable" is a limit on one family of models only. */
export function windowApplies(label: string, model: string | null | undefined): boolean {
  const families = label.toLowerCase().match(/fable|opus|sonnet|haiku|gemini|claude|gpt/g);
  return !families || !model || families.some((f) => model.toLowerCase().includes(f));
}
