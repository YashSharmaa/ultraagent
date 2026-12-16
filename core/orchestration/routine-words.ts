/**
 * The tasks our code sets a routine to, each one seed piece (registry batch 7b, the design's 3.3;
 * decision PRG239): a reminder's, a reply's, a reaction's, a booking's, an order's next look and a
 * chain's due item, so a routine's task is a seed's words, filled from the view of the run that
 * reads it, and a kill or a row of that seed reaches every routine that carries it. What stands in
 * a slot is framed words of the kind its seed names, made where they were read, or a value of a
 * form that holds no words (an order's id, a booking's key, a day). Pure.
 */
import type { FramedWords } from "../control-plane/registry/framed";
import { seedPiece } from "../control-plane/registry/pieces";
import type { SeedEntry } from "../control-plane/registry/pieces";

/** An order's next look: what to call, and to say nothing when nothing changed (`followOrder`). */
export function orderTrackTask(orderId: string): SeedEntry {
  return {
    seed: seedPiece("message/routine-words.order-track", { order: orderId }),
  };
}

/** A reminder to reply to someone about a thread, as a card's row or triage named them. */
export function replyReminderTask(
  who: FramedWords<"record">,
  subject: FramedWords<"record">
): SeedEntry {
  return {
    seed: seedPiece("message/routine-words.reply-reminder", { who, subject }),
  };
}

/**
 * A reminder set from one row of their inbox card (SXS3-15): to reply where a person wrote the row,
 * and to check it where nobody can be answered, the newest of several by their count, as
 * `remindWords` says it to them; whom and what about as the card's row keeps them.
 */
export function rowReminderTask(row: {
  readonly who: FramedWords<"record">;
  readonly subject: FramedWords<"record">;
  readonly reply: boolean;
  readonly count: number;
}): SeedEntry {
  if (row.reply) return replyReminderTask(row.who, row.subject);
  return row.count > 1
    ? {
        seed: seedPiece("message/routine-words.check-many-reminder", {
          who: row.who,
          subject: row.subject,
          count: row.count,
        }),
      }
    : {
        seed: seedPiece("message/routine-words.check-reminder", {
          who: row.who,
          subject: row.subject,
        }),
      };
}

/** A reminder of something, in their words or as a card's row keeps it. */
export function reminderTask(
  what: FramedWords<"person" | "record">
): SeedEntry {
  return { seed: seedPiece("message/routine-words.reminder", { what }) };
}

/** A reminder of what they reacted to, in our record's words of it, or of "a message" with none. */
export function reactionReminderTask(
  words: FramedWords<"record"> | undefined
): SeedEntry {
  return {
    seed:
      words === undefined
        ? seedPiece("message/routine-words.reaction-reminder-unnamed")
        : seedPiece("message/routine-words.reaction-reminder", { words }),
  };
}

/** A booking's reminder: its mark and key, by which a change or a cancel finds it. */
export function bookingReminderTask(key: string): SeedEntry {
  return {
    seed: seedPiece("message/routine-words.booking-reminder", { key }),
  };
}

/** A chain's due item, as an earlier step found it, and the day it is due. */
export function dueTask(title: FramedWords<"record">, date: string): SeedEntry {
  return { seed: seedPiece("message/routine-words.due", { title, date }) };
}
