/**
 * A booking's fields, read before it is put to the person for their yes (ST item 5; decisions SX3,
 * SX5, WVR7). One decision call asks Jev, for each of the date, time, party and place, whether the
 * value filled is what they asked for by their latest word; the act / ask / hand-off rule then reads
 * each chance against that field's certified line in the thresholds file and the market's map.
 *
 * It never replaces the yes: the commit gate asks for every booking whatever this reads (SX5). What
 * it gives is which value is in doubt, as closed codes on the turn's row and a count by field and
 * call, so the question can lead with it. On at `internal` alone (FD1), where Jev reads it on the
 * `open-retention` exception until a zero-retention agreement is recorded on its declaration.
 */
import { fieldReads } from "@config/settings";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import {
  bookingFields,
  fieldChance,
  fieldQuestion,
} from "@core/conformal/fields";
import type { BookingField } from "@core/conformal/fields";
import type { LlmMessage } from "@core/ports/llm";
import { decideStep } from "@core/turn/act-ask";
import { languageKeyOf } from "@core/turn/language";
import type { StepCall, StepWeight } from "@core/turn/act-ask";
import { db } from "@db";
import { recentTranscript } from "@db/services/messaging";
import type { TurnAttributes } from "../messaging/attributes";
import { logFailure, recordTag, traceMetric } from "../messaging/trace";
import { turnPrompts } from "../registry/turn";
import { actAskThresholdsFor, fieldReadingFor } from "./thresholds";

/** The tag a field reading is kept under on the turn's row, by the call it was for. */
const fieldsTagPrefix = "fields:";

export interface FieldCall {
  readonly field: BookingField;
  readonly call: StepCall["call"];
}

/**
 * The fields whose call was `ask`, by the call they were read for, so the question that follows in
 * the same process can lead with the value in doubt (WVR7, R3BX). Bounded as `whyHeld` is, and each
 * entry is taken once.
 */
const fieldDoubts = new Map<string, readonly BookingField[]>();
const fieldDoubtsLimit = 500;

function noteFieldDoubts(callId: string, calls: readonly FieldCall[]) {
  const doubts = calls
    .filter((one) => one.call === "ask")
    .map((one) => one.field);
  if (doubts.length === 0) return;
  fieldDoubts.set(callId, doubts);
  const oldest = fieldDoubts.keys().next().value;
  if (fieldDoubts.size > fieldDoubtsLimit && oldest !== undefined) {
    fieldDoubts.delete(oldest);
  }
}

/** The fields in doubt for this call, in the order they are read; empty once taken or never read. */
export function takeFieldDoubts(callId: string): readonly BookingField[] {
  const doubts = fieldDoubts.get(callId) ?? [];
  fieldDoubts.delete(callId);
  return doubts;
}

/**
 * The language a map is chosen by, from their latest words (WVR8): a script or Hindi in Latin
 * letters by `languageKeyOf`, plain ASCII words as English, anything else none, so no map fitted
 * on another language's rows is applied.
 */
export function calibrationLanguage(words: string) {
  const key = languageKeyOf(words);
  if (key !== undefined) return key;
  return /\p{L}/u.test(words) && /^[\x20-\x7E\s]*$/u.test(words)
    ? "en"
    : undefined;
}

/** Today's date where the place is, as an ISO date; UTC where its zone is unknown or wrong. */
export function todayIn(zone: string | undefined, now = Date.now()) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: zone ?? "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return new Date(now).toISOString().slice(0, 10);
  }
}

/** The four values a table booking proposes, from its place-local `YYYY-MM-DDTHH:MM`. */
export function proposedFields(input: {
  readonly venue: string;
  readonly at: string;
  readonly partySize: number;
}): Readonly<Record<BookingField, string>> {
  return {
    date: input.at.slice(0, 10),
    time: input.at.slice(11, 16),
    party_size: String(input.partySize),
    venue: input.venue,
  };
}

/**
 * Each field's call from its reading, by the rule, at the file's costs for a booking field. A
 * field with no reading is one the rule fails closed on (asks); one with a fee is the person's.
 */
export function fieldCalls(input: {
  readonly market: string;
  readonly chances: Readonly<Partial<Record<BookingField, number>>>;
  readonly weight: StepWeight;
  readonly language?: string | undefined;
  readonly asked?: number | undefined;
}): readonly FieldCall[] {
  const thresholds = actAskThresholdsFor("booking_field");
  return bookingFields.map((field) => {
    const reading = fieldReadingFor({
      field,
      market: input.market,
      language: input.language,
      chance: input.chances[field],
    });
    const { call } = decideStep(
      {
        weight: input.weight,
        rightChance: reading.rightChance,
        statedChance: reading.statedChance,
        line: reading.line,
        askFixes: true,
        asked: input.asked ?? 0,
      },
      thresholds
    );
    return { field, call };
  });
}

async function fieldReadsOn(market: string) {
  const { plane } = await productionComposition.source.effective();
  return ownEntry(plane.markets, market)?.status === "internal"
    ? fieldReads.byStatus.internal
    : fieldReads.byStatus.otherwise;
}

/**
 * Read a booking's fields for this turn, keep the calls on the turn's row by the call's id and count
 * them. Undefined where it does not run or nothing came back; it never throws and never holds the
 * question up past its deadline.
 */
export async function readBookingFields(input: {
  readonly turn: TurnAttributes;
  readonly callId: string | undefined;
  readonly proposed: Readonly<Record<BookingField, string>>;
  readonly today: string;
  readonly withFee: boolean;
}): Promise<readonly FieldCall[] | undefined> {
  const { turn } = input;
  try {
    if (!(await fieldReadsOn(turn.market))) return undefined;
    const rows = await recentTranscript(
      db,
      turn.conversationId,
      fieldReads.transcriptLines
    );
    // Another person's line is neither theirs nor ours, and no booking field comes from it (A2).
    const conversation: LlmMessage[] = rows
      .filter(({ fromPerson }) => !fromPerson)
      .map((row) => ({
        role: row.direction === "in" ? "user" : "assistant",
        content: [{ type: "text", text: row.body }],
      }));
    // The words are the turn's view of the registry: one this process cannot read fails as the
    // call does (decision PRG80).
    const prompts = await turnPrompts(turn);
    const questions = bookingFields.map((field) =>
      fieldQuestion(prompts, {
        field,
        proposed: input.proposed[field],
        today: input.today,
      })
    );
    const result = await productionComposition.stackFor(turn.market).llm.decide(
      {
        route: "triage",
        family: "message",
        input: conversation,
        questions,
        oneJudgment: questions,
        promptCacheKey: "booking-fields-v2",
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(fieldReads.deadlineMs),
        correlationHash: turn.subjectHash,
        trace:
          turn.traceId === undefined
            ? undefined
            : { traceId: turn.traceId, artifactSet: prompts.set },
      }
    );
    const chances = Object.fromEntries(
      bookingFields.flatMap((field) => {
        const chance = fieldChance(result.answers, field);
        return chance === undefined ? [] : [[field, chance]];
      })
    );
    const calls = fieldCalls({
      market: turn.market,
      chances,
      weight: input.withFee ? "books_with_fee" : "reversible",
      language: calibrationLanguage(
        rows.findLast((row) => row.direction === "in")?.body ?? ""
      ),
    });
    for (const one of calls) {
      traceMetric("fields.read", 1, {
        market: turn.market,
        kind: one.field,
        outcome: one.call,
      });
    }
    if (input.callId !== undefined) {
      noteFieldDoubts(input.callId, calls);
      recordTag(
        turn.turnKey,
        `${fieldsTagPrefix}${input.callId}`,
        calls.map((one) => `${one.field}.${one.call}`).join(",")
      );
    }
    return calls;
  } catch (cause) {
    logFailure("booking fields", cause);
    return undefined;
  }
}
