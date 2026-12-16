/**
 * What a model reads about someone at the start of a turn. It goes as a message and not in the
 * prompt, because the prompt is what must be followed and this is what was true when it was
 * written. It says what each kind of entry is for, which no tool description can do for a model
 * that has nothing to call yet.
 *
 * Moments, something coming up in their life, never go in with what they told you. Only those
 * near now go at all, in two short sections of their own (the EQ round's plan, section 4.3): what
 * is coming up from yesterday to tomorrow, and what has just happened and has not been raised. The
 * rest stays on the memory page and in "what do you know about me", so less goes to a model
 * vendor on each turn. With no `MomentRecall`, as during a warmth hold (EQ19), neither goes.
 */
import { joinRegistered } from "../control-plane/registry/join";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { RegisteredText } from "../ports/registered-text";
import { isHealthLine } from "../rights/memory";
import type { MemoryEntry } from "../rights/memory";
import {
  comingUpOf,
  justHappenedOf,
  momentDayWords,
  momentsIn,
} from "./moments";
import type { Moment } from "./moments";

/** An entry as a model reads it, with its number so it can be changed or taken out. */
function line(prompts: RegistryView, entry: MemoryEntry): RegisteredText {
  const { index, text } = entry;
  const names = entry.reliesOn.join(", ");
  const [first, ...rest] = entry.earlier;
  // What goes in brackets after it, each in our words: until when, what it leans on, and what it
  // used to say, oldest first, the first opening the brackets and each after it joined by "; ".
  const opened =
    entry.until !== undefined
      ? prompts.text("note/memory.recall.line.until", {
          index,
          text,
          until: entry.until,
        })
      : entry.reliesOn.length > 0
        ? prompts.text("note/memory.recall.line.leans-on", {
            index,
            text,
            names,
          })
        : first !== undefined
          ? prompts.text("note/memory.recall.line.before", {
              index,
              text,
              until: first.until,
              earlier: first.text,
            })
          : undefined;
  if (opened === undefined) {
    return prompts.text("note/memory.recall.line", { index, text });
  }
  const leans =
    entry.until !== undefined && entry.reliesOn.length > 0
      ? [prompts.text("note/memory.recall.more.leans-on", { names })]
      : [];
  const earlier =
    entry.until !== undefined || entry.reliesOn.length > 0
      ? entry.earlier
      : rest;
  return joinRegistered(
    [
      opened,
      ...leans,
      ...earlier.map(({ until, text: said }) =>
        prompts.text("note/memory.recall.more.before", {
          until,
          earlier: said,
        })
      ),
      prompts.text("note/memory.recall.close"),
    ],
    ""
  );
}

/**
 * What a turn's recall reads moments with: their clock, and whether a question about one is
 * allowed or only a wish, in US markets above `internal` until counsel answers (gate 7).
 */
export interface MomentRecall {
  readonly now: number;
  readonly zone: string | undefined;
  readonly wishOnly: boolean;
}

function momentLine(
  prompts: RegistryView,
  moment: Moment,
  recall: MomentRecall,
  over: "ahead" | "happened"
): RegisteredText {
  const day = momentDayWords(moment);
  const { index } = moment;
  if (moment.words === undefined) {
    return prompts.text(
      over === "ahead"
        ? "note/memory.recall.check-in.ahead"
        : recall.wishOnly
          ? "note/memory.recall.check-in.wish"
          : "note/memory.recall.check-in",
      { index, day }
    );
  }
  return prompts.text(
    moment.asked
      ? "note/memory.recall.moment.asked"
      : "note/memory.recall.moment",
    { index, words: moment.words, day }
  );
}

/** A section: its heading and its lines, one to a line, or nothing where it has none. */
function section(
  title: RegisteredText,
  lines: readonly RegisteredText[]
): readonly RegisteredText[] {
  return lines.length === 0 ? [] : [joinRegistered([title, ...lines], "\n")];
}

function momentSections(
  prompts: RegistryView,
  entries: readonly MemoryEntry[],
  recall: MomentRecall | undefined
) {
  if (!recall) return [];
  const moments = momentsIn(entries);
  const comingUp = comingUpOf(moments, recall.now, recall.zone);
  const justHappened = justHappenedOf(moments, recall.now, recall.zone);
  return [
    ...section(
      prompts.text("note/memory.recall.coming-up"),
      comingUp.map((moment) => momentLine(prompts, moment, recall, "ahead"))
    ),
    ...section(
      prompts.text(
        recall.wishOnly
          ? "note/memory.recall.just-happened-wish"
          : "note/memory.recall.just-happened"
      ),
      justHappened.map((moment) =>
        momentLine(prompts, moment, recall, "happened")
      )
    ),
  ];
}

/**
 * The document a turn recalls. Nothing in it depends on the message: memory search's ranking for
 * this message goes in the turn's note (`rankedLinesNote`, SP-R), so the document is byte for byte
 * the same from turn to turn unless a line was saved or forgotten, and the vendor's cache holds it
 * (SPB1). Moments near now change it too: by the day, and on a turn that leaves them out (a crisis
 * turn, a warmth hold), each of which changes it for that turn alone (G7V7).
 *
 * Every word of ours in it is a `note/memory.recall.*` seed's, and what they told us fills their
 * slots (the cold check on batch 7b, decision PRG256): it is registered text, which eve takes only
 * through the registry's door, as a memory's recall is patched to take (`EveModelWords`).
 */
export function recallText(
  prompts: RegistryView,
  entries: readonly MemoryEntry[],
  moments?: MomentRecall
): RegisteredText {
  if (entries.length === 0) return prompts.text("note/memory.recall.empty");
  const kept = entries.filter((entry) => entry.moment === undefined);
  const lines = (of: readonly MemoryEntry[]) =>
    of.map((entry) => line(prompts, entry));
  return joinRegistered(
    [
      prompts.text("note/memory.recall.heading"),
      ...section(
        prompts.text("note/memory.recall.rules"),
        lines(kept.filter(({ kind }) => kind === "rule"))
      ),
      ...section(
        prompts.text("note/memory.recall.health"),
        lines(
          kept.filter((entry) => entry.kind === "said" && isHealthLine(entry))
        )
      ),
      ...section(
        prompts.text("note/memory.recall.said"),
        lines(
          kept.filter((entry) => entry.kind === "said" && !isHealthLine(entry))
        )
      ),
      ...section(
        prompts.text("note/memory.recall.inferred"),
        lines(kept.filter(({ kind }) => kind === "inferred"))
      ),
      ...momentSections(prompts, entries, moments),
    ],
    "\n\n"
  );
}
