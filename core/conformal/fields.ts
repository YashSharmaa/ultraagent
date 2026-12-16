/**
 * The typed question a field gate reads (decision SX3): after the model fills a booking tool's
 * field, Jev is asked whether that value is what the person asked for, and its chance goes through
 * the field's act gate. One question per field, so each field has its own measured line, and the
 * prompt never carries anything but the conversation and the value proposed.
 */
import { slotFromClock } from "@core/control-plane/registry/slot-text";
import { calendarFrom } from "./calendar";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion } from "@core/ports/llm";
import { chanceOfYes } from "@core/turn/chance";

export const bookingFields = ["date", "time", "party_size", "venue"] as const;
export type BookingField = (typeof bookingFields)[number];

/** Each field's seed (decision PRG80). */
const fieldArtifacts = {
  date: "question/booking-field.date",
  time: "question/booking-field.time",
  party_size: "question/booking-field.party-size",
  venue: "question/booking-field.venue",
} as const satisfies Readonly<Record<BookingField, string>>;

export const fieldQuestionId = (field: BookingField) => `field_${field}_right`;

/**
 * A 24-hour time with its 12-hour reading beside it, so "07:00" can never pass for 7pm: on the
 * first wording Jev read 07:00 as right for "7pm" at 0.96 to 0.99 on every such row (decision SX3).
 */
function spokenTime(value: string) {
  const match = /^(\d{1,2}):(\d{2})$/u.exec(value.trim());
  if (!match) return value;
  const hour = Number(match[1]);
  const minute = match[2] ?? "00";
  if (hour > 23) return value;
  const half = hour < 12 ? "am" : "pm";
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  const said =
    hour === 0 && minute === "00"
      ? "midnight"
      : hour === 12 && minute === "00"
        ? "noon"
        : `${String(twelve)}${minute === "00" ? "" : `:${minute}`}${half}`;
  return `${value} (${said})`;
}

/**
 * Whether the proposed value is what the person asked for. A yes needs the conversation to say it
 * or to settle it beyond doubt; a value the person never gave, or one they changed later, is a no.
 */
export function fieldQuestion(
  prompts: RegistryView,
  input: {
    readonly field: BookingField;
    readonly proposed: string;
    /** Today's date where they are, as an ISO date. */
    readonly today: string;
  }
): DecideQuestion {
  const proposed =
    input.field === "time" ? spokenTime(input.proposed) : input.proposed;
  // The value, which a model filled from a page or a chat, is framed by the seed as data (PRG82).
  return asDecideQuestion(
    prompts.question(fieldArtifacts[input.field], {
      proposed,
      // The days from today, where they are: the clock's, as slot text (PRG101).
      calendar: slotFromClock(calendarFrom(input.today)),
    })
  );
}

/**
 * The chance a field reading is right: the stated chance of yes, read the one way every site reads
 * it (`chanceOfYes`). A bare value with no chance is undefined, which a field gate reads as "ask".
 */
export function fieldChance(
  answers: readonly DecideAnswer[],
  field: BookingField
) {
  return chanceOfYes(answers.find(({ id }) => id === fieldQuestionId(field)));
}
