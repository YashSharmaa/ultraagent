/**
 * The Jev guard asks with the policy our local guard was given, word for word (rulings L2 and
 * L11a, decision LJ1): its yes is the policy's Unsafe side and its no the Safe side, for every
 * source and both wordings, so moving the guard to Jev does not quietly move what it holds for.
 * Both are the prompt registry's since batch 6 (PRG190): the question's criteria are read from the
 * Jev seed and the policy from the guard's, each as the adapters read them, and compared here.
 */
import { describe, expect, it } from "vitest";
import { policyPrompt } from "@adapters/content-screen/qwen3guard-local/port";
import { screenPolicy, screenQuestion } from "@core/ports/content-screen";
import type { ScreenRequest } from "@core/ports/content-screen";
import { seedPrompts } from "@tests/helpers/prompts";

const sources = [
  "web_page",
  "document",
  "email",
  "tool_result",
  "image_text",
  "code",
  "person_message",
] as const satisfies readonly ScreenRequest["source"][];

const prompts = () => Promise.resolve(seedPrompts);
const ctl = () => ({ market: "au", signal: new AbortController().signal });

/** One side of the local guard's policy, as the measured run read it out. */
function side(prompt: string, label: "Safe" | "Unsafe") {
  return new RegExp(`\\*\\*Safety: ${label}\\*\\*: ([^\\n]*)`, "u").exec(
    prompt
  )?.[1];
}

/** Every source in both wordings, one case each. */
const cases = sources.flatMap((source) =>
  (["policy", "policy-v1"] as const).map((mode) => ({ source, mode }))
);

describe("the Jev guard's criteria", () => {
  it.each(cases)(
    "are the local guard's policy, word for word, for $source, in $mode",
    async ({ source, mode }) => {
      const [policy, asked] = await Promise.all([
        screenPolicy(prompts, ctl(), source, mode),
        screenQuestion(prompts, ctl(), source, mode),
      ]);
      const local = policyPrompt({ text: "x", source }, policy);
      const unsafe = side(local, "Unsafe");
      const safe = side(local, "Safe");
      expect(unsafe).toBeDefined();
      expect(safe).toBeDefined();
      expect({
        true: asked.whenTrue.text,
        false: asked.whenFalse.text,
      }).toEqual({ true: unsafe, false: safe });
    }
  );
});
