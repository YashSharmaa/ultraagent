/**
 * The nudge about ten minutes before a call (field round 1, B7; decisions PCN1 to PCN10), gathered
 * and sent. `planPrecall` runs inside the 15-minute help sweep on the calendar it already read: it
 * plans each call into the due-queue and puts each new one to Jev's worth-it question with the
 * sensitive set (KC1). `dispatchPrecall` runs every `tickMinutes` from
 * `agent/schedules/precall.ts` and reads only that queue, never the calendar (PCN3): for what is
 * due it reads the ledger (did it go, did the brief go, which warm line went last), their own
 * Granola notes for the call, a line from their memory and their open chasers, puts the words
 * together in `core/proactive/precall.ts` and sends through `reachPerson`, which holds it to help's
 * yes, quiet hours, a stop, the market's day cap and its own.
 */
import { helpKey } from "@core/proactive/worth-it";
import { turnPrompts } from "@agent/lib/registry/turn";
import { productionComposition } from "@compose/production";
import { precallNudge } from "@config/settings";
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import type { CalendarEvent } from "@core/ports/calendar";
import type { Ctl } from "@core/ports/common";
import { helpCopySchema, statusSwitchOn } from "@core/proactive/help";
import type { HelpCopy } from "@core/proactive/help";
import {
  callOfKey,
  noteFor,
  peopleOf,
  PrecallPlan,
  precallDueNow,
  precallEvents,
  precallLookBackMs,
  precallQuestions,
  precallSettingsSchema,
  precallState,
  precallText,
  precallWithheldBeforeAsking,
  pointsOf,
  readsPrecallWorthIt,
  rememberedFor,
  warmOfKey,
  warmSuffix,
} from "@core/proactive/precall";
import type {
  PrecallPerson,
  PrecallRow,
  WarmLine,
} from "@core/proactive/precall";
import { readsAsHealthFact } from "@core/safety/health";
import { asUntrustedData } from "@core/safety/untrusted";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { memoryDayOf, memoryOfPerson } from "@db/services/memory-page";
import { helpSaidTo, precallSaidTo } from "@db/services/proactive-help";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { onConnectedAccount } from "../google-workspace/client";
import { reachPerson } from "../messaging/proactive";
import { logFailure, traceMetric } from "../messaging/trace";
import { ownAddressOf } from "./busy";
import { openWith } from "./prep";
import { helpIsOn } from "./switch";

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;
/** The quick question races this, and a late answer says nothing, as help's does. */
const askLimitMs = 3000;
/** Their own address, read from their sent mail once a day at most. */
const ownForMs = dayMs;

/** The due-queue, owned here beside the dispatcher that reads it (PCN3). */
const plan = new PrecallPlan();
const ownAddresses = new Map<
  string,
  { readonly own: string | undefined; readonly until: number }
>();

/**
 * Whether the nudge is on for a market: help is, and the setting is at the market's status (PCN1;
 * FON1: the founders' at `internal`, cold audit control-plane-2).
 */
function precallIsOn(plane: ControlPlane, market: string) {
  return (
    statusSwitchOn(
      precallSettings().enabled,
      ownEntry(plane.markets, market)?.status
    ) && helpIsOn(plane, market)
  );
}

/** The settings, read through their schema each time, so a switch reads as a switch. */
function precallSettings() {
  return precallSettingsSchema.parse(precallNudge);
}

function copyOf(plane: ControlPlane): HelpCopy {
  return helpCopySchema.parse(
    Object.fromEntries(
      Object.entries(plane.copy.help).map(([key, text]) => [
        key,
        fillName(plane, text),
      ])
    )
  );
}

function ctlFor(market: string, subject: string, limitMs: number) {
  return (): Ctl => ({
    market,
    signal: AbortSignal.timeout(limitMs),
    correlationHash: subject,
  });
}

async function ownOf(person: PrecallPerson, now: number) {
  const held = ownAddresses.get(person.userId);
  if (held && held.until > now) return held.own;
  const own = await ownAddressOf({
    stack: productionComposition.stackFor(person.market),
    userId: person.userId,
    ctl: ctlFor(person.market, person.subject, precallSettings().readLimitMs),
  }).catch(() => undefined);
  ownAddresses.set(person.userId, { own, until: now + ownForMs });
  while (ownAddresses.size > 20_000) {
    const oldest = ownAddresses.keys().next().value;
    if (oldest === undefined) break;
    ownAddresses.delete(oldest);
  }
  return own;
}

async function askWorthIt(input: {
  readonly person: PrecallPerson;
  readonly row: PrecallRow;
  readonly now: number;
  readonly copy: HelpCopy;
}): Promise<"yes" | "no" | "unread"> {
  if (precallWithheldBeforeAsking(input.row, input.now)) return "no";
  // A registry this process cannot read is a question that failed: nothing goes (fail closed).
  const prompts = await turnPrompts({ market: input.person.market }).catch(
    (cause: unknown) => {
      logFailure("precall question", cause);
      return undefined;
    }
  );
  if (prompts === undefined) return "unread";
  const questions = precallQuestions(prompts, input.row, input.now);
  const result = await productionComposition
    .stackFor(input.person.market)
    .llm.decide(
      {
        route: "triage",
        // An invite's title is someone else's words, as help's are.
        family: "message",
        input: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: asUntrustedData(
                  JSON.stringify(
                    precallState({
                      row: input.row,
                      now: input.now,
                      zone: input.person.zone,
                      copy: input.copy,
                    })
                  )
                ),
              },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: helpKey(prompts),
      },
      ctlFor(input.person.market, input.person.subject, askLimitMs)()
    )
    .catch((cause: unknown) => {
      logFailure("precall question", cause);
      return undefined;
    });
  if (!result) return "unread";
  return readsPrecallWorthIt(input.row, input.now, result.answers)
    ? "yes"
    : "no";
}

/**
 * Plan this person's calls from the sweep's read, and ask about each new one. An unread answer is
 * asked again next sweep; a no holds for the call, whatever the sweep reads again.
 */
export async function planPrecall(input: {
  readonly person: PrecallPerson;
  readonly events: readonly CalendarEvent[];
  readonly plane: ControlPlane;
  readonly now: number;
}) {
  if (!precallIsOn(input.plane, input.person.market)) return;
  const own = await ownOf(input.person, input.now);
  const rows = precallEvents({
    events: input.events,
    now: input.now,
    own,
    timing: precallSettings(),
  });
  plan.plan(input.person, rows);
  const copy = copyOf(input.plane);
  for (const row of plan
    .unasked(input.person.userId)
    .slice(0, precallSettings().asksPerSweep)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One question at a time, as help asks.
    const verdict = await askWorthIt({
      person: input.person,
      row,
      now: input.now,
      copy,
    });
    if (verdict !== "unread") {
      plan.settleVerdict(input.person.userId, row.key, verdict);
    }
  }
}

/** Their own Granola note for the call, its points, or nothing. Never a calendar read. */
async function notesFor(person: PrecallPerson, row: PrecallRow, now: number) {
  const stack = productionComposition.stackFor(person.market);
  const ctl = ctlFor(
    person.market,
    person.subject,
    precallSettings().readLimitMs
  );
  if (!(await stack.available("meeting-notes", ctl()))) return undefined;
  const own = ownAddresses.get(person.userId)?.own;
  const since = new Date(
    now - precallSettings().notesBackDays * dayMs
  ).toISOString();
  const notes = await onConnectedAccount({
    userId: person.userId,
    provider: "granola",
    stack,
    ability: "meetings.read",
    ctl,
    execute: (gated, access, callCtl) =>
      gated.meetingNotes.list(
        { access, since, maxResults: precallSettings().notesMost },
        callCtl
      ),
  });
  const note = noteFor({ notes, row, now, own });
  if (!note) return undefined;
  const read = await onConnectedAccount({
    userId: person.userId,
    provider: "granola",
    stack,
    ability: "meetings.read",
    ctl,
    execute: (gated, access, callCtl) =>
      gated.meetingNotes.read({ access, noteId: note.id }, callCtl),
  });
  const points = pointsOf(read);
  return points.length === 0 ? undefined : { title: note.title, points };
}

/** One line of theirs from memory about the call. */
async function rememberedOf(
  person: PrecallPerson,
  row: PrecallRow,
  now: number
) {
  const scope = accessScopeForUser(`better-auth:${person.userId}`);
  const today = await memoryDayOf(db, scope, now);
  const entries = await memoryOfPerson(db, scope, today);
  return rememberedFor({
    lines: entries.map(({ text }) => text),
    row,
    own: ownAddresses.get(person.userId)?.own,
    readsAsHealth: readsAsHealthFact,
  });
}

/** A look's outcome for one call, by the names `channel.outcome` takes (PCN10). */
type PrecallOutcome = "sent" | "said" | "hold" | "drop" | "retry";

async function sendOne(input: {
  readonly person: PrecallPerson;
  readonly row: PrecallRow;
  readonly now: number;
  readonly copy: HelpCopy;
}): Promise<PrecallOutcome> {
  const { person, row, now } = input;
  const since = new Date(now - precallLookBackMs);
  const said = await precallSaidTo(db, { userId: person.userId, since });
  // Once a call, whichever wording went (PCN4).
  if (said.some((key) => callOfKey(key) === row.key)) return "said";
  const last: WarmLine | undefined = said
    .map(warmOfKey)
    .find((line) => line !== undefined);
  const helpSaid = await helpSaidTo(db, { userId: person.userId, since });
  const briefWent = helpSaid.has(row.prepKey);
  const people = peopleOf(row);
  const [note, remembered, open] = await Promise.all([
    notesFor(person, row, now).catch((cause: unknown) => {
      logFailure("precall notes", cause);
      return undefined;
    }),
    briefWent
      ? Promise.resolve(undefined)
      : rememberedOf(person, row, now).catch((cause: unknown) => {
          logFailure("precall memory", cause);
          return undefined;
        }),
    openWith(person.userId, people).catch(() => []),
  ]);
  const { text, warm } = precallText({
    row,
    now,
    copy: input.copy,
    briefWent,
    note,
    remembered,
    open,
    last,
  });
  const reached = await reachPerson({
    kind: "precall",
    conversationId: person.conversationId,
    key: `${row.key}${warmSuffix(warm)}`,
    text,
    askedForThisTime: false,
    dueAt: row.start - precallSettings().leadMinutes * minuteMs,
    // Code settled its lines, so they go as one message (WT12).
    whole: true,
  });
  if ("outcome" in reached) {
    return reached.outcome === "sent" ? "sent" : "drop";
  }
  // Talking just now, or the channel's budget: looked at again while the window is open.
  if (
    reached.action === "hold" &&
    (reached.reason === "busy" || reached.reason === "channel_budget")
  ) {
    return "retry";
  }
  return reached.action === "hold" ? "hold" : "drop";
}

/**
 * One look (PCN2): what is due now from the plan alone, each sent or settled. Counts only, and no
 * content. A call held for quiet hours or a cap is late by the time it could go, so it is let go.
 */
export async function dispatchPrecall(now = Date.now()) {
  const due = plan.due(now, precallSettings());
  const tally: Record<PrecallOutcome, number> = {
    sent: 0,
    said: 0,
    hold: 0,
    drop: 0,
    retry: 0,
  };
  if (due.length === 0) return tally;
  const { plane } = await productionComposition.source.effective();
  const copy = copyOf(plane);
  for (const { person, row } of due) {
    if (!precallIsOn(plane, person.market)) {
      plan.settle(person.userId, row.key);
      tally.drop += 1;
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- A look's handful, in a line.
    const outcome = await sendOne({ person, row, now, copy }).catch(
      (cause: unknown) => {
        logFailure("precall", cause);
        return "retry" as const;
      }
    );
    tally[outcome] += 1;
    const lastLook = !precallDueNow(
      row.start,
      now + precallSettings().tickMinutes * minuteMs,
      precallSettings()
    );
    if (outcome !== "retry" || lastLook) plan.settle(person.userId, row.key);
  }
  for (const [outcome, count] of Object.entries(tally)) {
    // Counts by outcome, kind `precall`, and nothing it said (OV8).
    if (count > 0) {
      traceMetric("channel.outcome", count, { kind: "precall", outcome });
    }
  }
  return tally;
}

/**
 * Whether a sweep that holds help reads the calendar anyway, to plan the nudge (PCN3): for a hold
 * that ends inside the plan's reach, such as being mid-conversation or help's own day cap, and not
 * through a night of quiet hours, which would read the calendar every quarter hour for nothing.
 */
export function precallReadsThroughHold(
  decision: { readonly until: number; readonly reason: string },
  now: number,
  plane: ControlPlane,
  market: string
) {
  if (!precallIsOn(plane, market)) return false;
  return (
    decision.reason === "daily_cap" ||
    decision.until - now <= precallSettings().planAheadMinutes * minuteMs
  );
}
