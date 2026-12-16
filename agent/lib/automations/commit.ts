/**
 * Commit steps that keep their own approvals (decision AT4; A-10's "If I tap Book, take it to the
 * step before payment and put it on my calendar"). The first step is the run's offer: a tap on a
 * pick takes it to the step before payment through the offer machinery as every card's yes does
 * (CC1, ER6), and the browser asks at any press that commits, bound to the total (BK1). Once that tap
 * is taken, the next step asks on its own, with exactly what it will do: the calendar's title and
 * day, [Add it] [No thanks]. That tap is the person's yes to exactly what it showed, so code makes
 * the event, on the ledger first, and nothing else. Nothing here pays, and nothing goes unasked.
 */
import { z } from "zod";
import { outcomeUnknown } from "@core/ports/acting";
import { formats } from "@core/ports/formats";
import { productionComposition } from "@compose/production";
import { commitStepButtons } from "@core/automations/keys";
import { dateShown, fill } from "@core/automations/words";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { automationRuns } from "@db/schema/automations";
import {
  askRunStep,
  readAutomation,
  runOfOffer,
  settleRunStep,
} from "@db/services/automations";
import type { AutomationRunRow, RunStep } from "@db/services/automations";
import type { OfferRow } from "@db/services/offers";
import { eq } from "drizzle-orm";
import { onConnectedAccount } from "../google-workspace/client";
import { workMailboxOf } from "../work/mailbox";
import { reachPerson } from "../messaging/proactive";
import { logFailure, newTraceId, traceMetric } from "../messaging/trace";
import { automationCopyOf } from "./switch";

const runStepSchema = z.object({
  kind: z.literal("calendar"),
  title: z.string().min(1).max(80),
  day: formats.isoDate(),
  departs: z
    .string()
    .regex(/^\d{2}:\d{2}$/u)
    .optional(),
  zone: z.string().min(1).max(64),
});

const choicesSchema = z.object({
  kind: z.literal("choices"),
  options: z
    .array(runStepSchema.extend({ pick: z.number().int().min(1).max(6) }))
    .max(6),
});

/** What each pick's calendar step would add, kept on the run until a tap takes one. */
export async function keepRunChoices(input: {
  readonly runId: string;
  readonly steps: readonly (RunStep & { readonly pick: number })[];
}) {
  await db
    .update(automationRuns)
    .set({ step: { kind: "choices", options: input.steps } })
    .where(eq(automationRuns.id, input.runId));
}

/** The step a run waits on their tap for, as it was asked. */
function askedStepOf(run: Pick<AutomationRunRow, "step">): RunStep | undefined {
  const parsed = runStepSchema.safeParse(run.step);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Their tap took a run's offer (`runOffer` started the browser on that pick): the next step asks
 * on its own, now, with exactly what it will add. Nothing when the offer is not a run's, or its
 * automation has no step after the first.
 */
export async function afterOfferTaken(input: {
  readonly offer: Pick<OfferRow, "id" | "source" | "conversationId">;
  readonly pick: number;
}) {
  if (input.offer.source !== "automation") return;
  const run = await runOfOffer(db, input.offer.id);
  if (!run) return;
  const choices = choicesSchema.safeParse(run.step);
  if (!choices.success) return;
  const chosen = choices.data.options.find(
    (option) => option.pick === input.pick
  );
  if (!chosen) return;
  const automation = await readAutomation(db, run.automationId);
  if (!automation) return;
  const { pick: _pick, ...step } = chosen;
  if (!(await askRunStep(db, { runId: run.id, step }))) return;
  const { plane } = await productionComposition.source.effective();
  const copy = automationCopyOf(plane);
  const text = fillName(
    plane,
    fill(copy.calendarAsk, { title: step.title, day: dayText(step) })
  );
  await reachPerson({
    kind: "report",
    conversationId: automation.conversationId,
    key: `automation:${automation.id}:step:${run.id}`,
    text,
    // Their own tap asked for what comes next, just now.
    askedForThisTime: true,
    requestedAt: Date.now(),
    buttons: commitStepButtons(run.id, copy),
    whole: true,
  });
  traceMetric("automation.step", 1, {
    market: automation.market,
    outcome: "asked",
    kind: "calendar",
  });
}

/** The tap took an offer: the next step is asked behind it, and nothing waits on that. */
export function afterOfferTakenSoon(
  input: Parameters<typeof afterOfferTaken>[0]
) {
  void afterOfferTaken(input).catch((cause: unknown) => {
    logFailure("automation step", cause);
  });
}

function dayText(step: RunStep) {
  const day = dateShown(step.day);
  if (step.departs === undefined) return day;
  const [hours = "0", minutes = "00"] = step.departs.split(":");
  const hour = Number(hours);
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${day}, ${String(twelve)}:${minutes} ${hour >= 12 ? "pm" : "am"}`;
}

/** An event's start and end: an all-day day, or two hours from a time where they are. */
function eventTimes(step: RunStep) {
  if (step.departs === undefined) {
    const next = new Date(
      Date.parse(`${step.day}T00:00:00Z`) + 24 * 60 * 60_000
    )
      .toISOString()
      .slice(0, 10);
    return { start: step.day, end: next, timeZone: undefined };
  }
  const [hours = "0", minutes = "00"] = step.departs.split(":");
  const endHour = Math.min(23, Number(hours) + 2);
  return {
    start: `${step.day}T${step.departs}:00`,
    end: `${step.day}T${String(endHour).padStart(2, "0")}:${minutes}:00`,
    timeZone: step.zone,
  };
}

/**
 * [Add it] or [No thanks] under a run's next step. A yes makes exactly the event it showed, once,
 * on the ledger first; a second tap finds nothing asked. What to say back.
 */
export async function answerRunStep(input: {
  readonly run: AutomationRunRow;
  readonly yes: boolean;
  readonly subject: string;
  readonly channel: string;
}): Promise<string> {
  const { plane } = await productionComposition.source.effective();
  const copy = automationCopyOf(plane);
  const step = askedStepOf(input.run);
  const automation = await readAutomation(db, input.run.automationId);
  if (!step || !automation) return copy.gone;
  if (!input.yes) {
    const declined = await settleRunStep(db, {
      runId: input.run.id,
      from: "asked",
      to: "declined",
    });
    return declined ? copy.calendarLeft : copy.gone;
  }
  // Settled first, so a second tap finds nothing waiting and adds nothing more.
  const settled = await settleRunStep(db, {
    runId: input.run.id,
    from: "asked",
    to: "done",
  });
  if (!settled) return copy.gone;
  const times = eventTimes(step);
  try {
    await productionComposition.ledger.require({
      type: "connector.write",
      actor: { kind: "user" },
      subject: input.subject,
      market: automation.market,
      channel: input.channel,
      effectClass: "irreversible",
      target: { kind: "automation", id: automation.id },
      traceId: newTraceId(),
      reasonCode: "automation_calendar",
      dedupeKey: `automation.calendar:${input.run.id}`,
    });
    // Their Google Calendar, or their Outlook calendar where that is what they have (F07, CWK7).
    await onConnectedAccount({
      userId: automation.userId,
      provider: await workMailboxOf(automation.userId),
      stack: productionComposition.stackFor(automation.market),
      ability: "calendar.write",
      ctl: () => ({
        market: automation.market,
        signal: AbortSignal.timeout(20_000),
        correlationHash: input.subject,
      }),
      execute: (gated, access, ctl) =>
        gated.calendar.createEvent(
          {
            access,
            calendarId: "primary",
            event: {
              summary: step.title,
              start: times.start,
              end: times.end,
              timeZone: times.timeZone,
              attendees: [],
            },
            idempotencyId: `automation-${input.run.id}`,
          },
          ctl
        ),
    });
    traceMetric("automation.step", 1, {
      market: automation.market,
      outcome: "done",
      kind: "calendar",
    });
    return fillName(
      plane,
      fill(copy.calendarAdded, { title: step.title, day: dayText(step) })
    );
  } catch (cause) {
    logFailure("automation calendar", cause);
    // It did not go, or its answer was lost and it may have (ONP10): either way it waits on their
    // tap again, so only their own [Add it] adds it; nothing of ours adds it by itself.
    await settleRunStep(db, { runId: input.run.id, from: "done", to: "asked" });
    if (outcomeUnknown(cause)) {
      return fill(copy.calendarMaybeAdded, { title: step.title });
    }
    const notConnected =
      cause instanceof Error &&
      /connect|not connected|no account|grant/iu.test(cause.message);
    return notConnected ? copy.calendarNoAccount : copy.calendarNotAdded;
  }
}
