/**
 * Before a deep dive, one short message with the plan and one or two questions with choices, and
 * Start and Change (decision SXSY2-10). A reference coding harness asks a few structured questions
 * with choices before long work, and lays out its plan for a yes it cannot give itself (the
 * techniques only, written fresh). An acceptance run of 2026-11-26 found a deep dive that went
 * straight in, asked nothing, and came back with Otter missing.
 *
 * It comes only before a comparison planned as a grid of two options and two things at least, never
 * in a group, never while a plan put to them stands unanswered nor within half an hour of one going
 * or being answered, and only for what their words leave out and the pick turns on: how many people
 * will use it, the apps it must work with, what matters most. Each is read on the decision layer
 * from their own words and the plan (`scopeReading`), never from a word list; a reading that fails
 * or is late asks nothing, and the job starts as before. The message is an offer of ours (a tool
 * offer bound to the job's own words and to the plan they are shown, SXSY2-15), so a tap on Start,
 * an answer, a choice or a typed yes starts it through `start_task` (F88, KA4), on that very plan
 * (`boundPlanOf`); Change closes it and asks what to change.
 */
import { productionComposition } from "@compose/production";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { ControlPlane } from "@core/control-plane/types";
import { offerAnswerKey } from "@core/errands/model";
import type { OfferSlots } from "@core/errands/model";
import { offerKey } from "@core/living/keys";
import type { ButtonRows } from "@core/ports/channel";
import { boundPlanText, planOfBound } from "@core/research/grid/plan";
import type { ResearchGrid } from "@core/research/grid/plan";
import { scopeReading } from "@core/research/scope";
import type { ScopeAsk } from "@core/research/scope";
import { fillName, guardLinesFor } from "@core/turn/entry";
import { guardOutput } from "@core/turn/output-guard";
import { settleCase } from "@core/turn/style-guard";
import { db } from "@db";
import {
  planOfferAnswered,
  planPutLately,
  takeOffer,
} from "@db/services/offers";
import type { TurnAttributes } from "../messaging/attributes";
import { sendOwed } from "../messaging/delivery";
import { logFailure, traceMetric } from "../messaging/trace";
import { keepOfferFor } from "../errands/offers";

/**
 * A plan put to them keeps a second one away for this long after it went or was answered, and for
 * as long as it stands unanswered (`planPutLately`, SXSY2-15).
 */
const scopedWithinMs = 30 * 60_000;
/** Long enough for the decision layer; past it nothing is asked, and the job starts. */
const scopeAskMs = 1500;
/** The job's own words a Start carries, within an offer's bound value. */
const mostBoundChars = 2000;

/** Names joined as a list is said: "Granola, Otter and Fireflies". */
function listed(names: readonly string[]) {
  return new Intl.ListFormat("en-GB", {
    style: "long",
    type: "conjunction",
  }).format(names);
}

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
}

/** What their words leave out and the pick turns on, at most two, or undefined on no reading. */
async function whatToAsk(
  turn: TurnAttributes,
  prompts: RegistryView,
  grid: ResearchGrid,
  message: string
): Promise<readonly ScopeAsk[] | undefined> {
  try {
    const reading = scopeReading(prompts, {
      message,
      grid,
      channel: turn.channel,
    });
    const result = await productionComposition
      .stackFor(turn.market)
      .llm.decide(reading.request, {
        market: turn.market,
        signal: AbortSignal.timeout(scopeAskMs),
        correlationHash: turn.subjectHash,
        trace: turn.traceId
          ? {
              traceId: turn.traceId,
              turnKey: turn.turnKey,
              artifactSet: prompts.set,
            }
          : undefined,
      });
    return reading.read(result.answers);
  } catch (cause) {
    logFailure("research scope", cause);
    return undefined;
  }
}

/** The words a question is asked in, and its choices, from the copy and the plan. */
function askWords(
  copy: ControlPlane["copy"]["tasks"],
  grid: ResearchGrid,
  ask: ScopeAsk
) {
  switch (ask) {
    case "team":
      return { line: copy.scopeTeam, choices: copy.scopeTeamChoices };
    case "tools":
      return { line: copy.scopeTools, choices: copy.scopeToolChoices };
    default:
      return {
        line: copy.scopePriority,
        choices: grid.items.map(({ name }) => name),
      };
  }
}

/**
 * The job's own words an offer binds, and the plan they are shown (SXSY2-15), so a Start starts
 * that very job on that very plan; none where the plan would not fit in a bound value, and then
 * nothing is shown and the job starts at once.
 */
function boundStart(
  start: {
    readonly label: string;
    readonly firstLine?: string | undefined;
    readonly assignment: string;
  },
  grid: ResearchGrid
): OfferSlots | undefined {
  const plan = boundPlanText(grid);
  if (plan === undefined) return undefined;
  const slots = {
    scope: "plan",
    kind: "research",
    label: start.label,
    assignment: start.assignment.slice(0, mostBoundChars),
    plan,
  };
  return start.firstLine === undefined
    ? slots
    : { ...slots, first_line: start.firstLine };
}

/** A job's label as a person would read it: case, width and spacing aside. */
function labelKey(label: string) {
  return label.normalize("NFKC").toLowerCase().replaceAll(/\s+/gu, " ").trim();
}

/**
 * The plan they were shown that this start takes up (SXSY2-15): the plan offer this turn answers,
 * by a tap on it or as the reply to the last thing we said, open or taken by a yes of this turn,
 * whose bound label is this start's, and the plan it bound. Their Start, a choice, their answer or
 * a typed yes then starts exactly what they saw, with no second reading of their words, at any
 * time while the offer stands. A start under another label, or a turn after anything else we said,
 * is none, and is planned as any start is. A read that fails is none. Never throws.
 */
export async function boundPlanOf(
  turn: TurnAttributes,
  start: { readonly label: string }
): Promise<
  { readonly offerId: string; readonly grid: ResearchGrid } | undefined
> {
  const offer = await planOfferAnswered(db, {
    conversationId: turn.conversationId,
    turnKey: turn.turnKey,
    now: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("research scope", cause);
    return undefined;
  });
  // The offer's own label is the job's as it was bound (`keepOffer` keeps it whole at this length).
  if (offer === undefined || labelKey(offer.label) !== labelKey(start.label)) {
    return undefined;
  }
  const plan = planOfBound(offer.slots.plan);
  // Its scope message said whether the things to check were ours, so the job it starts does not
  // say it again (CNX6): only a lead whose plan they never saw says so.
  return plan === undefined
    ? undefined
    : { offerId: offer.id, grid: { options: plan.options, items: plan.items } };
}

/** Their start took up the plan it was shown: taken, if their yes had not taken it already. */
export async function planTaken(offerId: string) {
  await takeOffer(db, { offerId, now: Date.now() }).catch((cause: unknown) => {
    logFailure("research scope", cause);
  });
}

/** What `start_task` hands back once the plan went: nothing started, and the turn ends there. */
interface ScopedAnswer {
  readonly started: false;
  readonly note: string;
  readonly asked: true;
}

/**
 * The plan and its questions, sent, with the offer a Start or an answer takes up; or undefined
 * where none is asked, and the job starts at once. `start` is the job as `start_task` was given it,
 * which the offer binds so a Start starts that very job.
 */
export async function scopeFirst(input: {
  readonly turn: TurnAttributes;
  readonly plane: ControlPlane;
  readonly prompts: RegistryView;
  readonly grid: ResearchGrid;
  readonly request: string;
  readonly start: {
    readonly label: string;
    readonly firstLine?: string | undefined;
    readonly assignment: string;
  };
}): Promise<ScopedAnswer | undefined> {
  const { turn, plane, prompts, grid } = input;
  if (turn.inGroup === true) return undefined;
  const outcome = (kind: "asked" | "said" | "lately" | "failed") => {
    traceMetric("research.scope", 1, { market: turn.market, outcome: kind });
  };
  const lately = await planPutLately(db, {
    conversationId: turn.conversationId,
    now: Date.now(),
    withinMs: scopedWithinMs,
  }).catch((cause: unknown) => {
    logFailure("research scope", cause);
    return true;
  });
  if (lately) {
    outcome("lately");
    return undefined;
  }
  // The plan is bound to the offer, so a Start starts it as shown; one that cannot be is not shown.
  const slots = boundStart(input.start, grid);
  if (slots === undefined) {
    outcome("failed");
    return undefined;
  }
  const asks = await whatToAsk(turn, prompts, grid, input.request);
  if (asks === undefined) {
    outcome("failed");
    return undefined;
  }
  const [first, second] = asks;
  if (first === undefined) {
    outcome("said");
    return undefined;
  }
  // The model's note is read before anything goes, so a seed this process lacks sends nothing.
  const note = prompts.text("note/research.scoped").text;
  const copy = plane.copy.tasks;
  const asked = askWords(copy, grid, first);
  // Things to check that are ours, where they named none, are said as ours (DDD1).
  const plan = fill(
    grid.derived === true ? copy.scopePlanDerived : copy.scopePlan,
    {
      options: listed(grid.options),
      items: listed(grid.items.map(({ name }) => name)),
    }
  );
  const questions = [
    asked.line,
    ...(second === undefined ? [] : [askWords(copy, grid, second).line]),
  ].join(" ");
  const { text } = guardOutput(
    settleCase(fillName(plane, [plan, questions, copy.scopeTap].join("\n"))),
    guardLinesFor(plane, turn.market),
    { personaOff: turn.personaOff }
  );
  const key = `${turn.turnKey}:reply:scope`;
  const offer = await keepOfferFor({
    conversationId: turn.conversationId,
    draft: {
      source: "help",
      action: "tool",
      tool: "start_task",
      label: input.start.label,
      line: text,
      slots,
    },
    messageKey: key,
  });
  // Without its offer a tap could start nothing, so nothing is asked and the job starts now.
  if (offer === undefined) {
    outcome("failed");
    return undefined;
  }
  const buttons: ButtonRows = [
    asked.choices.slice(0, 4).map((label, at) => ({
      kind: "callback" as const,
      label: label.slice(0, 64),
      value: offerKey(at + 1),
    })),
    [
      {
        kind: "callback",
        label: copy.scopeStart,
        value: offerAnswerKey(offer.id, "y"),
      },
      {
        kind: "callback",
        label: copy.scopeChange,
        value: offerAnswerKey(offer.id, "n"),
      },
    ],
  ];
  await sendOwed({
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.market,
    subjectHash: turn.subjectHash,
    turnKey: turn.turnKey,
    key,
    body: text,
    bubbles: [text],
    buttons,
  });
  outcome("asked");
  return { started: false, asked: true, note };
}
