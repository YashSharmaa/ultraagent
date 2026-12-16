/**
 * Their standing needs, for a job's worker (SXS2-P1-5): what they told us that bears on plans made
 * for them, by the tag the save that kept it gave the line and never by a reading of its words: a
 * diet, an access need and a budget (`[need ...]`), a fact about their health (`[health]`), and a
 * family day coming up (a moment of that kind). Never what was worked out and never said, and never
 * a line past its last day. No model picks which bear on a job: each goes, and the worker weighs it.
 * On the acceptance run (04, 58) a dinner idea missed the sister's birthday, and a restaurant job
 * never heard of the diet kept for them. Pure.
 */
import { momentOf } from "./moments";
import { isHealthLine } from "../rights/memory";
import type { MemoryEntry } from "../rights/memory";

/** The most lines a worker is handed, the newest kept first. */
const mostNeeds = 12;
/** The most kept health needs a job's hand-back is read against, the newest kept first. */
const mostHealthNeeds = 3;
/** The most of one line's words. */
const needChars = 200;

function within(words: string) {
  const one = words.replaceAll(/\s+/gu, " ").trim();
  return one.length <= needChars ? one : `${one.slice(0, needChars - 1)}…`;
}

/**
 * One standing need: by the tag the save that kept it gave the line, and their saved words alone.
 * Its line's words of ours (the tag's name, "health:", "family day" and its day) are the registry's
 * (`message/worker.need*`), never written here (the registry release's fix round, PRG307).
 */
export type StandingNeedLine =
  | {
      readonly kind: "need";
      readonly need: NonNullable<MemoryEntry["need"]>;
      readonly words: string;
    }
  | { readonly kind: "health"; readonly words: string }
  | {
      readonly kind: "family_day";
      /** Its day, as `YYYY-MM-DD`. */
      readonly day: string;
      readonly words: string;
    };

/** One need a line, newest kept first. None where nothing is kept. */
export function standingNeedsOf(
  entries: readonly MemoryEntry[],
  /** Today on their clock, as `YYYY-MM-DD` (`memoryToday`). */
  today: string
): readonly StandingNeedLine[] {
  const lines = entries
    .filter(
      (entry) =>
        entry.kind !== "inferred" &&
        (entry.until === undefined || entry.until >= today)
    )
    .toSorted((one, other) => other.index - one.index)
    .flatMap((entry): StandingNeedLine[] => {
      const moment = momentOf(entry);
      if (moment !== undefined) {
        return moment.kind === "family_day" &&
          moment.words !== undefined &&
          moment.day >= today
          ? [
              {
                kind: "family_day",
                day: moment.day,
                words: within(moment.words),
              },
            ]
          : [];
      }
      if (entry.need !== undefined) {
        return [{ kind: "need", need: entry.need, words: within(entry.text) }];
      }
      return entry.health === true
        ? [{ kind: "health", words: within(entry.text) }]
        : [];
    });
  return lines.slice(0, mostNeeds);
}

/**
 * Their kept needs that touch their health, for a job's hand-back (decision SXR3I-93): a fact about
 * their health (`isHealthLine`: its tag, or the word list's floor for a line kept before the tag),
 * a diet and a way of getting about (`[need diet]`, `[need access]`), each in their own saved words,
 * newest first. Never a budget, never what was worked out and never said, never a line past its
 * last day, and never a moment, which is a day and not a need. What reads these only ever keeps a
 * line in the message, so a false yes costs a line said, never a line lost. Pure.
 */
export function healthNeedsOf(
  entries: readonly MemoryEntry[],
  /** Today on their clock, as `YYYY-MM-DD` (`memoryToday`). */
  today: string
): readonly string[] {
  return entries
    .filter(
      (entry) =>
        entry.kind !== "inferred" &&
        (entry.until === undefined || entry.until >= today) &&
        momentOf(entry) === undefined &&
        (isHealthLine(entry) ||
          entry.need === "diet" ||
          entry.need === "access")
    )
    .toSorted((one, other) => other.index - one.index)
    .map((entry) => within(entry.text))
    .filter((text) => text !== "")
    .slice(0, mostHealthNeeds);
}
