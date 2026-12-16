/**
 * Words code matches against, held where a turn's notes say them (registry batch 5's second cold
 * check, decision PRG161). Code reads some of a note's words back (the EQ round's marker, which a
 * compaction leaves out by, and the thread-mark ask, which holds a burst's first bubble), and reads
 * others out of the reply a note asks for (the work sentinel, a thread mark) or out of the tool
 * call it asks for (a tool's name, one of its arguments). A row that reworded any of them would
 * break the code that matches it, so each such sentence is a promise line no row may change, or
 * sits in a seed of the safety class, which takes no row's words at all. The EQ marker itself is
 * the whole of its seed, and a compaction reads it at the start of a line, so that seed is in the
 * safety class; and a note keeps its seed's line breaks, since code reads notes back line by line.
 */
import { describe, expect, it } from "vitest";
import { promptSeeds } from "@config/prompts/seeds";
import { tools } from "@config/tools";
import { proposalIssues } from "@core/control-plane/registry/rules";
import { textsOf } from "@core/control-plane/registry/seed";
import { sentencesOf } from "@core/control-plane/registry/sentences";
import type { Seed } from "@core/control-plane/registry/types";
import { workSentinel } from "@core/ports/llm";
import {
  eqNoteOf,
  modeNoteMarker,
  withoutModeNotes,
} from "@core/turn/eq/modes";
import { asksForThreadMarks, threadMarkAsk } from "@core/turn/threads";
import { seedPrompts } from "@tests/helpers/prompts";
import { eqCases } from "./batch5-note-cases";

/** Every tool a model may be offered, by the name it calls it (`config/tools.ts`). */
const toolNames: ReadonlySet<string> = new Set(
  Object.keys(tools).filter((name) => !name.endsWith("*"))
);

/** A tool's argument or another name code reads, as the notes write one: `first_line`. */
const codeName = /[a-z][a-z0-9]*(?:__?[a-z0-9]+)+/gu;

/** A name with letters, digits and dashes, which a tool's own name may be: `schedules-update`. */
const dashedName = /[a-z][a-z0-9]*(?:-[a-z0-9]+)+/gu;

/** What in a sentence code matches against: its marks, a tool's name and a tool's argument. */
function matchedIn(sentence: string): readonly string[] {
  return [
    ...[modeNoteMarker, threadMarkAsk, workSentinel].filter((mark) =>
      sentence.includes(mark)
    ),
    // Any mark of the double-bracket kind a reply is read for, the ones above and any new one.
    ...(sentence.includes("[[") ? ["[["] : []),
    ...[...sentence.matchAll(codeName)].map((match) => match[0]),
    ...[...sentence.matchAll(dashedName)]
      .map((match) => match[0])
      .filter((name) => toolNames.has(name)),
  ];
}

const notes = promptSeeds.filter((seed) => seed.kind === "note");

/** Each sentence of a note that holds words code matches against, with what it holds. */
const matched = notes.flatMap((seed) =>
  textsOf(seed, seed.body).flatMap((text) =>
    sentencesOf(text).flatMap((sentence) => {
      const words = matchedIn(sentence);
      return words.length === 0 ? [] : [{ seed, sentence, words }];
    })
  )
);

/** Whether no row can change this sentence: a promise line of its seed holds it, or its class does. */
function held(seed: Seed, sentence: string) {
  return (
    seed.class === "safety" ||
    seed.promise.some((line) => line.includes(sentence))
  );
}

describe("words code matches against, in the turn's notes", () => {
  it("finds them where they are: the marks, the sentinel and the tools the notes name", () => {
    const ids = new Set(matched.map((each) => each.seed.id));
    for (const id of [
      "note/eq.marker",
      "note/burst.marks",
      "note/turn.route.chat",
      "note/turn.route.work",
      "note/turn.clock.other-tools",
      "note/turn.routines.stop",
      "note/bill.check",
      "note/errands.closing",
    ]) {
      expect(ids).toContain(id);
    }
  });

  it("holds every such sentence as a promise line, or in a seed no row may reword", () => {
    const loose = matched
      .filter(({ seed, sentence }) => !held(seed, sentence))
      .map(({ seed, sentence }) => `${seed.id}: ${sentence}`);
    expect(loose).toEqual([]);
  });

  it("keeps the EQ marker as the whole of a safety seed, as the compaction reads it", () => {
    const marker = promptSeeds.find((seed) => seed.id === "note/eq.marker");
    expect(marker?.class).toBe("safety");
    expect(marker?.body).toBe(modeNoteMarker);
    expect(marker?.promise).toContain(modeNoteMarker);
    expect(seedPrompts.text("note/burst.marks").text).toContain(threadMarkAsk);
    expect(asksForThreadMarks(seedPrompts.text("note/burst.marks").text)).toBe(
      true
    );
  });

  it("refuses a row that rewords one, or drops its promise line to do it", () => {
    for (const { seed, sentence, words } of matched) {
      const [word = ""] = words;
      const reworded = sentence.replace(word, `${word}x`);
      const body = seed.body.replace(sentence, reworded);
      const candidate = { ...seed, body };
      expect(
        proposalIssues({ seed, candidate }),
        `${seed.id}: ${sentence}`
      ).not.toEqual([]);
      expect(
        proposalIssues({
          seed,
          candidate: {
            ...candidate,
            promise: seed.promise.map((line) => line.replace(word, `${word}x`)),
          },
        }),
        `${seed.id}: ${sentence}`
      ).not.toEqual([]);
    }
  });

  it("refuses a row that breaks a note's lines, which code reads back one by one", () => {
    for (const id of [
      "note/eq.heard",
      "note/eq.laughing",
      "note/eq.farewell",
      "note/turn.unanswered",
    ]) {
      const seed = notes.find((each) => each.id === id);
      if (seed === undefined) throw new Error(`${id} is not deployed.`);
      const [first = "", ...rest] = sentencesOf(seed.body);
      const broken = [first, ...rest].join("\n");
      expect(broken).not.toBe(seed.body);
      expect(
        proposalIssues({ seed, candidate: { ...seed, body: broken } }).join(
          "\n"
        )
      ).toContain("line breaks");
    }
  });

  it("leaves every EQ note out of a summary, as one line that opens with the marker", () => {
    for (const given of eqCases) {
      const note = eqNoteOf(seedPrompts, given.read, {
        warmthHeld: given.warmthHeld,
        reacted: given.reacted,
      });
      if (note === undefined) continue;
      expect(note.text.startsWith(modeNoteMarker)).toBe(true);
      expect(note.text).not.toMatch(/[\n\r\p{Zl}\p{Zp}]/u);
      expect(withoutModeNotes(`They said hi.\n${note.text}`)).toBe(
        "They said hi."
      );
    }
  });
});
