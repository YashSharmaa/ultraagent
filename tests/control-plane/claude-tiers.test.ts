/**
 * Two adapters reach the same models, one directly and one through Bedrock. A lint rule
 * keeps adapters from importing each other, so each holds its own copy of what a route's
 * tier means on Claude, and this keeps a rule change from landing in only one.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as direct from "@adapters/llm/anthropic/tiers";
import * as bedrock from "@adapters/llm/bedrock-anthropic/tiers";

const source = (adapter: string) =>
  readFileSync(
    new URL(`../../adapters/llm/${adapter}/tiers.ts`, import.meta.url),
    "utf8"
  );

describe("what a route's tier means on Claude", () => {
  it("is the same file in both adapters", () => {
    expect(source("anthropic")).toBe(source("bedrock-anthropic"));
  });

  it.each([
    ["claude-opus-5-5", "eu.anthropic.claude-opus-5-5"],
    ["claude-sonnet-5-5", "au.anthropic.claude-sonnet-5-5"],
    ["claude-haiku-5-5", "eu.anthropic.claude-haiku-5-5"],
  ])("treats %s and %s alike, whatever the prefix", (plain, regional) => {
    const spec = { reasoning: "none", verbosity: "low" } as const;
    expect(direct.claudeTier(plain, { model: plain, ...spec })).toEqual(
      bedrock.claudeTier(regional, { model: regional, ...spec })
    );
    expect(direct.rejectsForcedTool(plain)).toBe(
      bedrock.rejectsForcedTool(regional)
    );
  });
});
