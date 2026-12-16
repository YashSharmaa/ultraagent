import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import { checkBeforeStep } from "../check";
import type { Step } from "../run";
import { resultOfOutput, stepsFromCalls } from "../trail";
import type { ObservedCall } from "../trail";

const effects = (tool: string) =>
  tool === "web_search"
    ? "read"
    : tool === "unknown_tool"
      ? undefined
      : "reversible";

const called = (
  callId: string,
  state: string,
  output?: ObservedCall["output"],
  name = "trips-update"
): ObservedCall => ({
  callId,
  name,
  kind: "tool",
  input: { trip: "t-1" },
  output,
  state,
});

describe("a live turn's calls as steps (WVR2)", () => {
  it("reads each tool call with its effect and how it settled, leaving out the one judged", () => {
    const steps = stepsFromCalls(
      [
        called("a", "completed", { results: [] }, "web_search"),
        called("b", "failed", { error: "timeout" }),
        called("c", "rejected"),
        called("d", "running"),
        { ...called("e", "completed"), kind: "skill" },
        called("now", "approval"),
      ],
      effects,
      "now"
    );
    expect(
      steps.map((step) =>
        step.kind === "tool" ? [step.tool, step.effect, step.result?.ok] : []
      )
    ).toEqual([
      ["web_search", "read", true],
      ["trips-update", "reversible", false],
      ["trips-update", "reversible", false],
      ["trips-update", "reversible", undefined],
    ]);
    const [, , declined] = steps;
    expect(declined?.kind === "tool" ? declined.result?.text : "").toBe(
      "the person said no"
    );
  });

  it("reads a failure from an output's shape, never its words", () => {
    expect(resultOfOutput({ ok: false }).ok).toBe(false);
    expect(resultOfOutput('{"error":"nope"}').ok).toBe(false);
    expect(resultOfOutput("it failed badly").ok).toBe(true);
    expect(resultOfOutput("x".repeat(5000)).text).toHaveLength(4000);
  });

  it("gives the online check what it needs to catch a repeat after a fault with no model", async () => {
    const history: Step[] = stepsFromCalls(
      [called("a", "failed", { error: "x" })],
      effects
    );
    const check = await checkBeforeStep({
      prompts: seedPrompts,
      task: "move my trip",
      history,
      next: {
        kind: "tool",
        tool: "trips-update",
        input: { trip: "t-1" },
        effect: "reversible",
      },
      llm: {
        decide: () => Promise.reject(new Error("not asked")),
        complete: () => Promise.reject(new Error("not used")),
        runtimeModel: () => Promise.reject(new Error("not used")),
      },
      ctl: { market: "dev", signal: new AbortController().signal },
    });
    expect(check).toMatchObject({
      decision: "stop",
      reason: "repeat_after_fault",
      asked: false,
    });
  });
});
