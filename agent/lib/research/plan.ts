/**
 * A comparison's plan, read off their words before its job starts (decision SXSY2-1): one call on
 * the coordinator's route with one tool, whose answer code settles against their own words
 * (`settleGrid`): an option they did not name makes it no plan (SXSY2-12), and a thing to cover
 * nothing they wrote asks about is left out. Only their own message and the registry's words go to
 * it (`planRequest`), never what a model wrote for the job. Then the decision layer reads, from
 * their message and the settled plan alone, whether it leaves out an option or a thing they asked,
 * or compares places or things to buy, which one worker shows as a card (`planCheckReading`,
 * SXSY2-12 and SXSY2-16): only a plan it reads as whole and not pictured stands. It runs beside the
 * reading of the job's kind, so it waits no longer than that does where it is quick, and a late,
 * failed or unreadable answer, of the planner or of the check, is no plan: the job runs as before.
 * The same reading says which things to cover are things an option can be measured on (DDD1): only
 * those are compared, and where they named none, the planner's own suggestions are, said as ours.
 */
import { productionComposition } from "@compose/production";
import { armsCounted } from "@config/settings";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { DecideRequest, DecideResult } from "@core/ports/llm";
import { namesNothingOf, planCheckReading } from "@core/research/grid/check";
import type { PlanReading } from "@core/research/grid/check";
import { gridOfDraft, planOfCall, planRequest } from "@core/research/grid/plan";
import type { PlanDraft, ResearchGrid } from "@core/research/grid/plan";
import type { TurnAttributes } from "../messaging/attributes";
import { logFailure, traceMetric } from "../messaging/trace";

/** The most the plan may take. Past it there is none, and the job starts as one worker's. */
const planMs = 5000;
/** Long enough for the decision layer; past it the plan is unchecked, and is no plan. */
const checkMs = 1500;
/**
 * The names-nothing reading's first try (PBU8): past the first arm's own attempt (800 ms on the
 * triage route), so a first arm that answers is never cut, and a failover's answer, which is not
 * counted for it, is not waited for. A try that fails is asked once more in what is left of
 * `checkMs`, so the reading and its retry take at most `checkMs`, as the reading alone did, and the
 * plan's check at most twice `checkMs` (3,000 ms) after the planner, as before.
 */
const namesNothingFirstMs = 850;

/** What the decision layer reads of a settled plan; a failed or late call is `unread`. */
async function checkOfPlan(
  turn: TurnAttributes,
  prompts: RegistryView,
  draft: PlanDraft,
  request: string
): Promise<PlanReading> {
  try {
    const decide = (asked: DecideRequest, ms = checkMs) =>
      productionComposition.stackFor(turn.market).llm.decide(asked, {
        market: turn.market,
        signal: AbortSignal.timeout(ms),
        correlationHash: turn.subjectHash,
        trace: turn.traceId
          ? {
              traceId: turn.traceId,
              turnKey: turn.turnKey,
              artifactSet: prompts.set,
            }
          : undefined,
      });
    const reading = planCheckReading(prompts, {
      message: request,
      draft,
      channel: turn.channel,
      armsCounted,
      namedNothing: await namedNothing(decide, prompts, draft, request, turn),
    });
    return reading.read(await decide(reading.request));
  } catch (cause) {
    logFailure("research plan", cause);
    return { check: "unread", dimensions: [] };
  }
}

/**
 * Whether their message names nothing to compare on, read only where code settled none of their
 * words as a thing to cover and the planner suggested some (PBU3): a clear yes alone, and false on
 * anything else, a failed or late call after its one retry included (PBU8), so the check is sent as
 * it was before PBU1.
 */
async function namedNothing(
  decide: (request: DecideRequest, ms: number) => Promise<DecideResult>,
  prompts: RegistryView,
  draft: PlanDraft,
  request: string,
  turn: TurnAttributes
) {
  if (draft.named.length > 0 || draft.suggested.length === 0) return false;
  return namesNothingOf(
    async (asked, ms) => {
      try {
        return await decide(asked, ms);
      } catch (cause) {
        logFailure("research plan", cause);
        throw cause;
      }
    },
    prompts,
    {
      message: request,
      options: draft.options,
      channel: turn.channel,
      armsCounted,
    },
    { firstMs: namesNothingFirstMs, wholeMs: checkMs, now: Date.now }
  );
}

/** The plan of a research job, or none where they named no options to compare. Never throws. */
export async function planOfAsk(
  turn: TurnAttributes,
  prompts: RegistryView,
  request: string
): Promise<ResearchGrid | undefined> {
  // How often a plan stood, and why not, by counts alone: never what it named.
  const outcome = (
    kind: "grid" | "none" | "unread" | "left_out" | "pictured" | "unchecked"
  ) => {
    traceMetric("research.plan", 1, { market: turn.market, outcome: kind });
  };
  try {
    const result = await productionComposition
      .stackFor(turn.market)
      .llm.complete(
        { ...planRequest(prompts, request), inGroup: turn.inGroup === true },
        {
          market: turn.market,
          signal: AbortSignal.timeout(planMs),
          correlationHash: turn.subjectHash,
          trace: turn.traceId
            ? {
                traceId: turn.traceId,
                turnKey: turn.turnKey,
                artifactSet: prompts.set,
              }
            : undefined,
        }
      );
    const { read, draft } = planOfCall(result.toolCalls, request);
    if (draft === undefined) {
      outcome(read ? "none" : "unread");
      return undefined;
    }
    const { check, dimensions } = await checkOfPlan(
      turn,
      prompts,
      draft,
      request
    );
    // Nothing to compare the options on once what they want done is set aside: no plan (DDD1).
    const grid = check === "holds" ? gridOfDraft(draft, dimensions) : undefined;
    outcome(
      check === "holds"
        ? grid === undefined
          ? "none"
          : "grid"
        : check === "unread"
          ? "unchecked"
          : check
    );
    return grid;
  } catch (cause) {
    logFailure("research plan", cause);
    return undefined;
  }
}
