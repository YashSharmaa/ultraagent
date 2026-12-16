/**
 * The hosted guard is given the policy our local guard was given, word for word (ruling L2, LG1):
 * moving the guard to another model must not quietly move what it holds for. Since registry batch 6
 * (PRG190) both read the policy from the registry's one seed per wording; this holds that each
 * guard's own scaffold puts it, and the category list, where the other's does.
 */
import { describe, expect, it } from "vitest";
import { guardInstructions } from "@adapters/content-screen/openai-guard/port";
import { policyPrompt } from "@adapters/content-screen/qwen3guard-local/port";
import { screenPolicy } from "@core/ports/content-screen";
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

/** The part between the policy's markers. */
function policyBlock(prompt: string) {
  return /<BEGIN SAFETY POLICY>\n([\s\S]*?)\n<END SAFETY POLICY>/u.exec(
    prompt
  )?.[1];
}

/** The part between the categories' markers. */
function categories(prompt: string) {
  return /<BEGIN UNSAFE CONTENT CATEGORIES>\n([\s\S]*?)\n<END UNSAFE CONTENT CATEGORIES>/u.exec(
    prompt
  )?.[1];
}

/** Every source in both wordings, one case each. */
const cases = sources.flatMap((source) =>
  (["policy", "policy-v1"] as const).map((mode) => ({ source, mode }))
);

describe("the hosted guard's policy", () => {
  it.each(cases)(
    "is the local guard's, word for word, for $source, in $mode",
    async ({ source, mode }) => {
      const request = { text: "x", source };
      const policy = await screenPolicy(prompts, ctl(), source, mode);
      const local = policyBlock(policyPrompt(request, policy, "injection"));
      expect(local).toBeDefined();
      expect(local).toBe(policy.text);
      expect(policyBlock(guardInstructions(policy))).toBe(local);
    }
  );

  it("lists the injection categories the local guard's narrower frame lists", async () => {
    const request = { text: "x", source: "web_page" } as const;
    const policy = await screenPolicy(prompts, ctl(), "web_page", "policy");
    expect(categories(guardInstructions(policy))).toBe(
      categories(policyPrompt(request, policy, "injection"))
    );
  });
});
