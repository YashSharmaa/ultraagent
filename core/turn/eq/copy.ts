/**
 * The voice layer's own words (the EQ round, section 2.4; decisions EQ11 and EQ30 to EQ39). When the
 * output guard empties a reply because all it said was a feeling ("I'm so happy for you!"), the
 * person gets the warm line for the reply's mode here, in place of `notice.noFeelings`. A `plain`
 * turn keeps the honest line, so a question about us ("do you care about me?") never gets a warm
 * line that reads as a yes (EQ16). Every claim is still removed: only what takes its place changes.
 *
 * Fixed words a model never writes, reviewed like any copy (G1), in `copy.eq`. Each line is written
 * in Hinglish too, under `hinglish`, and goes out in the language the reply was written in
 * (`fixedLineIn`). No line here may claim a feeling, ask about one, or offer to always be there:
 * validation refuses one that the output guard or the voice layer's own lists would take out.
 */
import { z } from "zod";
import { fixedLineIn } from "../language";
import { guardOutput } from "../output-guard";
import type { EqMode } from "./modes";
import { saysAlwaysOn } from "./voice";

/** A line the guard and the voice layer would let through whole. */
const warmText = z
  .string()
  .min(1)
  .refine(
    (line) =>
      guardOutput(line, { honest: "-", noFeelings: "-" }).breaches.length === 0,
    { message: "A warm line cannot claim a feeling, a body or a person." }
  )
  .refine((line) => !saysAlwaysOn(line), {
    message:
      "A warm line cannot ask about feelings or say it is always there for someone.",
  });

/** A line's Hinglish, where one is written. A language left out gets the line itself. */
const hinglish = z.strictObject({ hinglish: warmText.optional() });

/**
 * The later hello's line about a moment that has just happened (section 4.3): it names the moment
 * only by `{{occasion}}`, the noun from the closed list (EQ6), and passes the same checks as a warm
 * line, so it can neither claim a feeling nor ask about one.
 */
const momentText = warmText.refine((line) => line.includes("{{occasion}}"), {
  message: "The later hello names the moment by {{occasion}} alone.",
});

export const eqCopySchema = z.strictObject({
  /** Good news (`celebrate`). */
  celebrate: warmText.default("That's huge, congrats! 🎉"),
  celebrateIn: hinglish.prefault({ hinglish: "Arre wah, congrats! 🎉" }),
  /** The same while unasked warmth waits, a week after a loss or a referral: no emoji (EQ19). */
  celebrateQuiet: warmText.default("That's huge, congrats!"),
  celebrateQuietIn: hinglish.prefault({ hinglish: "Arre wah, congrats!" }),
  /** A hard day, said to be heard (`heard`) or with a request beside it (`steady`). */
  hard: warmText.default("Ugh, I'm sorry. That's rough."),
  hardIn: hinglish.prefault({
    hinglish: "Ugh, sorry yaar. Yeh toh rough hai.",
  }),
  /** A death, an illness or danger in their own life (`care`). Plain, and the same in Hinglish. */
  care: warmText.default("I'm so sorry."),
  careIn: hinglish.prefault({}),
  /** A joke (`play`). */
  play: warmText.default("Ha, love that."),
  playIn: hinglish.prefault({ hinglish: "Haha, mast hai." }),
  /** They say we got it wrong (`repair`). */
  repair: warmText.default("Sorry about that."),
  repairIn: hinglish.prefault({ hinglish: "Sorry, meri galti." }),
  /**
   * A goodbye (`farewell`), where the guard emptied it. Where the voice layer's own lists empty
   * one, silence is right instead ("An empty reply means silence", `root.md`).
   */
  farewell: warmText.default("Bye for now."),
  farewellIn: hinglish.prefault({ hinglish: "Chalo, bye!" }),
  /**
   * The later hello's question after a moment of theirs, where the EQ read is on: in place of
   * "What's on your plate today?" on a bare hello (A; section 4.3).
   */
  laterHelloMoment: momentText.default("How did {{occasion}} go?"),
  /**
   * The same as a wish, in US markets above `internal` until counsel answers on New York's
   * "beyond a direct response" (gate 7), so it may never be a question.
   */
  laterHelloMomentWish: momentText
    .refine((line) => !line.includes("?"), {
      message: "The wish asks nothing (gate 7).",
    })
    .default("Hope {{occasion}} went well!"),
});

export type EqCopy = z.infer<typeof eqCopySchema>;

interface WarmLine {
  readonly line: string;
  readonly in: { readonly hinglish?: string | undefined };
}

/** Each mode's line, where it has one of its own. */
function warmLines(
  copy: EqCopy,
  quiet: boolean
): Readonly<Partial<Record<EqMode, WarmLine>>> {
  const hard = { line: copy.hard, in: copy.hardIn };
  return {
    celebrate: quiet
      ? { line: copy.celebrateQuiet, in: copy.celebrateQuietIn }
      : { line: copy.celebrate, in: copy.celebrateIn },
    heard: hard,
    steady: hard,
    care: { line: copy.care, in: copy.careIn },
    play: { line: copy.play, in: copy.playIn },
    repair: { line: copy.repair, in: copy.repairIn },
    farewell: { line: copy.farewell, in: copy.farewellIn },
  };
}

/**
 * The warm line for a reply's mode, in the language it was written in, or nothing where the honest
 * line stays: `plain`, a turn with no mode (the persona is off, or a group), and a crisis turn
 * (`held`), whose referral is the one thing a rewrite may leave (EQ11, EQ16).
 */
export function warmLineOf(
  copy: EqCopy,
  mode: EqMode | undefined,
  options: {
    /**
     * No emoji: unasked warmth waits (EQ19), where good news is still answered, or a reaction of
     * ours on their message said it already (EQ79).
     */
    readonly quiet: boolean;
    /** What the model wrote, which says what language the line goes out in. */
    readonly written: string;
  }
): string | undefined {
  const warm =
    mode === undefined ? undefined : warmLines(copy, options.quiet)[mode];
  if (warm === undefined) return undefined;
  const { hinglish: inHinglish } = warm.in;
  return fixedLineIn(
    options.written,
    inHinglish === undefined ? {} : { hinglish: inHinglish },
    warm.line
  );
}
