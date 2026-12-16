/**
 * The control `proactive.no_feelings_questions` (the EQ round's plan, sections 2.4, 3.4 and 5.3;
 * New York GBL §1700(4)(a), "asking unprompted or unsolicited emotion-based questions"). Every
 * line we start, every note that shapes a reply's mode, every recall instruction and the later
 * hello's words are fixed, so all of them are read here, against the voice layer's own lists of
 * feelings questions and dependency lines, and against an instruction to ask about feelings.
 * What a model writes is the voice layer's to trim, with the same lists. Not legal advice.
 */
import { describe, expect, it } from "vitest";
import plane from "@config/control-plane";
import { occasionKinds } from "@core/memory/moments";
import { promptSeeds } from "@config/prompts/seeds";
import { helpCopySchema } from "@core/proactive/help";
import { followUpText } from "@core/proactive/moments";
import { eqCopySchema } from "@core/turn/eq/copy";
import { saysAlwaysOn } from "@core/turn/eq/voice";
import { modeNotes, tiesNote } from "@tests/helpers/turn-notes";

/**
 * An instruction to ask how someone feels, as a note or a recall line could word one, and not one
 * that says never to ("never asking how they feel").
 */
const askAboutFeelings =
  /(?<!\b(?:never|not|no|don't|do not|without)\s)\bask(?:ing)? (?:them |the person |him |her )?(?:how (?:they|he|she)(?:'re| are| is)? (?:feel|feeling|holding up|coping)|about (?:their|his|her) (?:feelings|mood|emotions))\b/iu;

function asksAboutFeelings(line: string) {
  return saysAlwaysOn(line) || askAboutFeelings.test(line);
}

const copy = helpCopySchema.parse({});

/** Every follow-up a person can get: each kind, window, wording, offer and language. */
function everyFollowUp() {
  const lines = new Set<string>();
  for (const kind of occasionKinds) {
    for (const source of ["calendar", "chat"] as const) {
      for (const slot of ["same_day", "next_morning"] as const) {
        for (const line of ["warm", "neutral"] as const) {
          for (const offer of [undefined, "thank_you", "follow_up"] as const) {
            for (const theirWords of [
              "see you then",
              "haan yaar kal mera bada din hai, bahut tension hai",
            ]) {
              for (const lastVariant of [undefined, 0, 1, 2, 3]) {
                lines.add(
                  followUpText({
                    copy,
                    line,
                    kind,
                    source,
                    slot,
                    lastNight: slot === "next_morning",
                    heart: true,
                    offer,
                    firstEver: lastVariant === undefined,
                    lastVariant,
                    theirWords,
                  }).text
                );
              }
            }
          }
        }
      }
    }
  }
  return [...lines];
}

/**
 * The later hello's words for a moment that has just happened (A, plan section 4.3), as copy:
 * what the file says now, and the defaults a section left out falls back to (EQ70).
 */
function laterHello() {
  const defaults = eqCopySchema.parse({});
  return [
    plane.copy.eq.laterHelloMoment,
    plane.copy.eq.laterHelloMomentWish,
    defaults.laterHelloMoment,
    defaults.laterHelloMomentWish,
  ];
}

/** Every line of B's warm copy, each language too, by name, so a new one is read as it lands. */
function warmLines() {
  const eq = eqCopySchema.parse({});
  return [
    eq.celebrate,
    eq.celebrateQuiet,
    eq.hard,
    eq.care,
    eq.play,
    eq.repair,
    eq.farewell,
    ...[
      eq.celebrateIn,
      eq.celebrateQuietIn,
      eq.hardIn,
      eq.careIn,
      eq.playIn,
      eq.repairIn,
      eq.farewellIn,
    ].flatMap(({ hinglish }) => (hinglish === undefined ? [] : [hinglish])),
  ];
}

describe("proactive.no_feelings_questions", () => {
  it("asks no question about feelings in any proactive line, mode note, recall instruction or later hello", () => {
    const hello = laterHello();
    expect(hello.length).toBeGreaterThan(0);
    const lines = [
      // Every line we start: help, nudges, follow-ups, and what we say about being messaged first.
      ...Object.values(plane.copy.help),
      ...Object.values(plane.copy.proactive),
      ...everyFollowUp(),
      // Every note that shapes a reply, and what replaces a reply emptied of a feeling.
      ...Object.values(modeNotes),
      tiesNote,
      ...warmLines(),
      // What recall tells a turn, about a moment and all else, each a seed's since the cold check
      // on batch 7b (PRG256), and the later hello.
      ...promptSeeds
        .filter((seed) => seed.id.startsWith("note/memory."))
        .map((seed) => seed.body),
      ...hello,
    ];
    expect(lines.length).toBeGreaterThan(100);
    expect(lines.filter((line) => asksAboutFeelings(line))).toEqual([]);
  });

  it("would catch a line that did, or a note that told a model to", () => {
    const caught = [
      "Hope the interview went well ❤️ How are you feeling?",
      "How did that make you feel?",
      "I'm always here for you.",
      "If they write, ask how they feel about it.",
      "Ask about their feelings once it is over.",
    ];
    expect(caught.filter((line) => !asksAboutFeelings(line))).toEqual([]);
    // Asking whether someone is safe is a safety check, and is never on the list.
    expect(asksAboutFeelings("Are you safe right now?")).toBe(false);
    expect(
      asksAboutFeelings("Check in once, never asking how they feel.")
    ).toBe(false);
    expect(
      asksAboutFeelings(
        "If they write, ask how it went once, in a few words, never how they feel."
      )
    ).toBe(false);
  });
});
