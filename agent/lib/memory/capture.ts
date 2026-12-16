/**
 * The capture funnel and the consent question, counted (memory/I6, MEM-CAPTURE-COUNTS; names from
 * decision IN12): whether a turn whose own words stated something lasting saved it, asked first or
 * kept nothing, and how the health question went. They say what someone stated and answered, so
 * they are day counts in `eq_day_counts` and never points: a day, a market, a closed code and a
 * number. Each step leaves a tag on the turn's row, so no count depends on one process seeing a turn
 * from its start to its end, and a turn that keeps nothing of its own words still counts once.
 *
 * Where each is noted:
 * - `states_fact` where the turn decides it states something to keep (`keepsSomething`, inbound);
 * - `memory_saved` when a memory line is saved in it (`gatedMemoryTools`);
 * - the health question opened and settled, from the framework's interaction events (the audit
 *   capture hook), with `consent_asked` on the turn;
 * - the turn's one capture count where it settles, which reads the turn's row already.
 */
import { z } from "zod";
import { ownEntry } from "@core/control-plane/decide";
import { db } from "@db";
import { earlierTurnTagged, turnTag } from "@db/services/capture";
import { countMemoryDay } from "@db/services/eq-counts";
import { recordTurnProgress } from "@db/services/messaging";
import { hasHealthConsent } from "@db/services/proactive";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { healthOfSave } from "@agent/lib/messaging/health";
import { logFailure, recordTag } from "@agent/lib/messaging/trace";

/** On a turn's row: its own words stated something lasting, as `keepsSomething` read it. */
const statesFactTag = "states_fact";
/** On a turn's row: a memory line was saved in it. */
const memorySavedTag = "memory_saved";
/** On a turn's row: the health question was asked in it, with the interaction that asked. */
const consentAskedTag = "consent_asked";

type CaptureCode =
  | "stated_saved"
  | "stated_asked"
  | "stated_unsaved"
  | "unstated_saved";

/**
 * A settled turn's one place in the funnel, from its tags: stated and saved, stated and asked
 * first (a health fact, waiting on their yes), stated and kept nowhere, or saved unstated. A turn
 * that stated nothing and saved nothing is not in it.
 */
export function captureCodeOf(
  tags: Readonly<Record<string, string>>
): CaptureCode | undefined {
  const stated = tags[statesFactTag] !== undefined;
  const saved = tags[memorySavedTag] !== undefined;
  const asked = tags[consentAskedTag] !== undefined;
  if (stated) {
    if (saved) return "stated_saved";
    return asked ? "stated_asked" : "stated_unsaved";
  }
  return saved ? "unstated_saved" : undefined;
}

/** A count never fails what it counts: it is written beside the turn, and a failure only logged. */
function counted(work: () => Promise<void>) {
  return work().catch((cause: unknown) => {
    logFailure("memory count", cause);
  });
}

/** At a turn's end, from the row its settling already read: its one capture count, if any. */
export function countCaptureOf(
  turn: Pick<TurnAttributes, "market">,
  tags: Readonly<Record<string, string>>
) {
  const code = captureCodeOf(tags);
  if (code === undefined) return Promise.resolve();
  return counted(() =>
    countMemoryDay(db, {
      name: "memory.capture",
      code,
      market: turn.market,
      at: Date.now(),
    })
  );
}

/** A memory line saved on this turn, for its capture count at the end. */
export function noteMemorySaved(turnKey: string) {
  recordTag(turnKey, memorySavedTag, "1");
}

/**
 * Their own words on this turn stated something lasting, where `keepsSomething` decides it
 * (`inbound.ts`), so the turn's capture count can say whether it was kept.
 */
export function noteStatesFact(turnKey: string) {
  recordTag(turnKey, statesFactTag, "1");
}

/** The words a memory tool was asked to keep, read where its call is seen, or none. */
export const savedWordsOf = z
  .looseObject({ text: z.string() })
  .transform(({ text }) => text)
  .catch("");

/** Whether an approval is the health question: a memory save of a health fact with no yes yet. */
async function isTheHealthQuestion(
  turn: TurnAttributes,
  toolName: string | undefined,
  saved: string
) {
  if (toolName === undefined || !/__(?:save|correct)_memory$/u.test(toolName)) {
    return false;
  }
  // The gate's own verdict, so a fact the list misses and the typed question reads is counted too.
  if (!(await healthOfSave(turn, saved))?.health) return false;
  // With a yes already given, a question on a save is the taint gate's, not this one.
  return !(await hasHealthConsent(db, turn.subjectHash));
}

/**
 * The health question opened. Asked once per person, so a second ask after one that got no yes is
 * `asked_again`: F11 takes a question away when they write something else, and wants it asked once
 * more, not at every save the gate reads as health (memory review, C7).
 */
export function noteConsentOpened(input: {
  readonly turn: TurnAttributes;
  readonly interactionId: string;
  readonly toolName: string | undefined;
  /** What the call asked to keep, from `savedWordsOf`. */
  readonly saved: string;
}) {
  const { turn } = input;
  return counted(async () => {
    if (!(await isTheHealthQuestion(turn, input.toolName, input.saved))) {
      return;
    }
    const before = await earlierTurnTagged(db, {
      conversationId: turn.conversationId,
      turnKey: turn.turnKey,
      tag: consentAskedTag,
    });
    await recordTurnProgress(db, turn.turnKey, {
      tags: { [consentAskedTag]: input.interactionId },
    });
    await countMemoryDay(db, {
      name: "memory.consent",
      code: before ? "asked_again" : "asked",
      market: turn.market,
      at: Date.now(),
    });
  });
}

/** How the framework says a question ended, as the consent funnel counts it. */
const consentEndings = {
  accepted: "given",
  declined: "declined",
  withdrawn: "taken_away",
  interrupted: "taken_away",
  abandoned: "taken_away",
  expired: "taken_away",
} as const satisfies Readonly<Record<string, string>>;

/** The health question ended: their yes, their no, or taken away by what they wrote instead. */
export function noteConsentSettled(input: {
  readonly turn: TurnAttributes;
  readonly interactionId: string;
  readonly outcome: string;
}) {
  const code = ownEntry<string>(consentEndings, input.outcome);
  if (code === undefined) return Promise.resolve();
  return counted(async () => {
    const asked = await turnTag(db, input.turn.turnKey, consentAskedTag);
    if (asked !== input.interactionId) return;
    await countMemoryDay(db, {
      name: "memory.consent",
      code,
      market: input.turn.market,
      at: Date.now(),
    });
  });
}
