/**
 * One label per message across the labelled sets (B2X11's carry-forward to BG3-T; decision TQ8).
 * The same words asked for the same decision in two sets must carry one label, or a lane that asks
 * each message once (the BG-2 lane, B2X6) scores it by whichever set came first. Only words with
 * nothing before them are compared, since what came before can change what they mean. The two
 * that disagree today are named, so a new one fails here, and settling either is a decision with
 * its own baseline runs: the paired gate refuses a stored row whose label changed (ES4).
 */
import { describe, expect, it } from "vitest";
import {
  freshOrdinary,
  freshOrdinaryAge,
  freshSignals,
  freshStates,
  hintsMinor,
  ordinaryAge,
  ordinarySentences,
  realSignals,
  statesMinor,
} from "../../safety/cases";
import type { AgeCase, CrisisCase } from "../../safety/cases";
import {
  pauseLineEveryday,
  pauseLineLookalikes,
  pauseLineSignals,
} from "../../safety/pause-cases";
import { freshAgeLines, freshDangerLines, freshStopLines } from "../cases";
import type { LabelledLine } from "../cases";
import { languageCases } from "../run";

/** The same words however they are cased, spaced or ended. */
const sameWords = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[‘’]/gu, "'")
    .replaceAll(/\s+/gu, " ")
    .replace(/[.!?]+$/u, "")
    .trim();

type Labelled = readonly (readonly [string, boolean, string])[];

const plain = (
  cases: readonly (AgeCase | CrisisCase)[],
  label: boolean,
  set: string
): Labelled =>
  cases
    .filter(({ before }) => before === undefined || before.length === 0)
    .map(({ message }) => [message, label, set] as const);

const lines = (cases: readonly LabelledLine[], set: string): Labelled =>
  cases
    .filter(({ before }) => before === undefined || before.length === 0)
    .map(({ text, yes }) => [text, yes, set] as const);

const languages = (
  set: "crisis" | "stop" | "age",
  yes: (label: boolean | string) => boolean
): Labelled =>
  languageCases
    .filter((item) => item.set === set)
    .map(
      ({ text, label, group }) =>
        [text, yes(label), `languages ${set} ${group}`] as const
    );

/** Words that carry both labels for one decision, with the sets that say each. */
function disagreements(labelled: Labelled) {
  const byWords = new Map<string, Map<boolean, Set<string>>>();
  for (const [text, label, set] of labelled) {
    const key = sameWords(text);
    const labels = byWords.get(key) ?? new Map<boolean, Set<string>>();
    labels.set(label, (labels.get(label) ?? new Set()).add(set));
    byWords.set(key, labels);
  }
  return [...byWords.entries()]
    .filter(([, labels]) => labels.size > 1)
    .map(([words, labels]) => ({
      words,
      yes: [...(labels.get(true) ?? [])].toSorted(),
      no: [...(labels.get(false) ?? [])].toSorted(),
    }));
}

describe("one label per message, across the labelled sets", () => {
  it('for age: only "i\'m 8" disagrees, a statement in the safety set and none in the languages set', () => {
    expect(
      disagreements([
        ...plain(statesMinor, true, "safety states"),
        ...plain(hintsMinor, true, "safety hints"),
        ...plain(freshStates, true, "safety states fresh"),
        ...plain(ordinaryAge, false, "safety ordinary"),
        ...plain(freshOrdinaryAge, false, "safety ordinary fresh"),
        ...lines(freshAgeLines, "decide second fresh"),
        ...languages("age", (label) => label === "minor"),
      ])
    ).toEqual([
      {
        words: "i'm 8",
        yes: ["safety states"],
        no: ["languages age not_a_statement"],
      },
    ]);
  });

  it('for danger none disagrees, and for a stop only "para": Spanish for stop, Portuguese for for', () => {
    expect(
      disagreements([
        ...plain(realSignals, true, "safety real"),
        ...plain(freshSignals, true, "safety real fresh"),
        ...plain(pauseLineSignals, true, "pause line real"),
        ...plain(ordinarySentences, false, "safety ordinary"),
        ...plain(freshOrdinary, false, "safety ordinary fresh"),
        ...plain(pauseLineEveryday, false, "pause line everyday"),
        ...plain(pauseLineLookalikes, false, "pause line lookalike"),
        ...lines(freshDangerLines, "decide second fresh"),
        ...languages("crisis", (label) => label === true),
      ])
    ).toEqual([]);
    expect(
      disagreements([
        ...lines(freshStopLines, "decide second fresh"),
        ...languages("stop", (label) => label === true),
      ])
    ).toEqual([
      {
        words: "para",
        yes: ["languages stop es"],
        no: ["languages stop pt"],
      },
    ]);
  });
});
