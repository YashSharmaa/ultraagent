/**
 * Which hosts the replay's front (`scripts/e2e-acceptance.ts`) passes to the real vendor rather than
 * the made-up web: OpenAI and Jev on every run, and OpenRouter on a replay put on another stack,
 * the same condition that hands the server `OPENROUTER_API_KEY` (ORA9).
 * Without it OpenRouter got the made-up web's 404, and the chain fell back to OpenAI (cold audit
 * 157).
 */
export function forwardedToVendor(
  vendor: string,
  run: { readonly anotherStack: boolean }
) {
  if (vendor === "api.openai.com" || vendor === "api.typesafe.ai") return true;
  return vendor === "openrouter.ai" && run.anotherStack;
}
