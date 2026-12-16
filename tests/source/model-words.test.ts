/**
 * No person's name in the words the product sends a model (OH7, OH8, OH15), from its sources: every
 * string of production code, as the compiler reads it, and every text file under `agent`. The
 * words that actually reach a model at a turn, every string of every tool's schema on every agent
 * included, are read as the framework resolves them in `tests/control-plane/tool-chokepoints.test.ts`.
 * The rule fails closed (`tests/helpers/model-words.ts`): a word, in any case and in any place, that
 * `tests/helpers/model-vocabulary.txt` does not list fails, and so does a listed name outside the
 * places its line names. The second cold check's planted names are each held here.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  agentTextFiles,
  codeStrings,
  stringsOfSource,
  unaccountedWords,
  unusedLines,
} from "@tests/helpers/model-words";

const production = ["agent", "core", "config", "compose", "adapters"];

const sources = [...codeStrings(production), ...agentTextFiles()];

/** Where a word on the wire was read, which this file does not read: the chokepoints test does. */
const onTheWire = (place: string) => place.includes(":");

/** The words found in `text`, read as if it stood in `where`. */
const unaccountedIn = (where: string, text: string) =>
  unaccountedWords([[where, text]]).map(({ word }) => word);

/** A source file as it stands, with one string of it changed, read as the compiler reads it. */
function planted(file: string, from: string, to: string) {
  const source = readFileSync(file, "utf8");
  expect(source).toContain(from);
  return unaccountedIn(
    file,
    stringsOfSource(file, source.replace(from, to)).join("\n")
  );
}

describe("no person's name in what the product tells a model (OH7, OH8, OH15)", () => {
  it("reads every string of production code and every text file a model of ours reads", () => {
    // So an empty list below means something: the typed questions built through a helper, a
    // `question:` property, the per-message notes and a tool's own words in its result, which the
    // first reader did not read, and a skill's script.
    expect(sources.map(([file]) => file)).toEqual(
      expect.arrayContaining([
        "core/turn/questions.ts",
        "core/abuse/limits.ts",
        "core/turn/context.ts",
        "agent/lib/memory/forget.ts",
        "agent/lib/schedules/their-language.ts",
        "config/prompts/manifest.ts",
        "agent/subagents/code-agent/skills/images/SKILL.md",
        "agent/subagents/code-agent/skills/images/scripts/reaction_gif.py",
      ])
    );
  });

  it("has no word or number the reviewed list does not hold where it stands", () => {
    expect(
      unaccountedWords(sources).map(
        ({ where, word, kind }) => `${where}: ${word} (${kind})`
      )
    ).toEqual([]);
  });

  it("has no line in the list that nothing says any more, or a place that no longer says it", () => {
    expect(unusedLines(sources, (place) => !onTheWire(place))).toEqual([]);
  });

  it("reads a hex digest as data, and a name beside it still fails (OH21)", () => {
    const digest =
      "sha256:b0e455004ed7657f5b1f74d52b720141a3ebc76eab6aeb6671ccf23f7c44fd12";
    const where = "agent/lib/compute/template.ts";
    const withNoList = (text: string) =>
      unaccountedWords([[where, text]], new Map()).map(({ word }) => word);
    // An image's id changes at every rebuild: its letters are no words and its digits no number.
    expect(withNoList(digest)).toEqual(["sha"]);
    expect(unaccountedIn(where, `${digest} for Thandiwe`)).toEqual([
      "thandiwe",
    ]);
    // Shorter than a digest, its letters are read as words.
    expect(withNoList("facae cba bdf")).toEqual(["facae", "cba", "bdf"]);
  });

  it("reads a typed question built through a helper, and any property of any name", () => {
    // The cold check planted "such as Priya?" in a predicate built by `noul(...)`. That question's
    // words left `core/turn/questions.ts` for their seed (decision PRG80), and no helper builds a
    // question's words in code any more, so the name is planted where production reads them.
    expect(
      planted(
        "config/prompts/manifest.ts",
        "Does `frame` say exactly what `english` says, and nothing more?",
        "Does `frame` say exactly what `english` says, such as Priya?"
      )
    ).toContain("priya");
    // The trap's words left `core/abuse/limits.ts` for its seed (decision PRG37): the manifest is
    // where production reads them, so the name is planted there.
    expect(
      planted(
        "config/prompts/manifest.ts",
        "Is `latest_message` a trap",
        "Ask Oluwaseun if `latest_message` is a trap"
      )
    ).toContain("oluwaseun");
  });

  it("fails on a name however it is written, wherever it stands", () => {
    const cases = [
      ["Dhruv sees every line first.", "dhruv"],
      ["Who to ask, e.g. Priya, first.", "priya"],
      ["Book it with Dr. Kapoor.", "kapoor"],
      ["1. Yash approves.", "yash"],
      ["## Meera\nWhat she said.", "meera"],
      ["Tell priya when it's done.", "priya"],
      ["Call it as `send_to_zhenya`.", "zhenya"],
      ["Mail it to sunita.rao@example.com.", "sunita"],
      ["PRIYA said yes.", "priya"],
      ["Ask McAllister first.", "allister"],
      ['Who: by the name they use ("tell oluwaseun I am late").', "oluwaseun"],
      ["Their manager, such as Thandiwe Mokoena, approves it.", "mokoena"],
      ['Who they mean ("सुनीता को भेजो").', "सुनीता"],
      ["Their friend 陈静 asked.", "陈静"],
      ["Add @zhenya to it.", "zhenya"],
    ] as const;
    // Every one is found: the list of those that passed is empty.
    expect(
      cases
        .filter(
          ([text, name]) =>
            !unaccountedIn("agent/tools/circles.ts", text).includes(name)
        )
        .map(([text]) => text)
    ).toEqual([]);
  });

  it("fails on a phone number nobody listed, in either form", () => {
    const cases = [
      "Text them on +61 412 345 678.",
      "Their number is 98765 43210.",
    ];
    expect(
      cases.filter(
        (text) =>
          !unaccountedWords([["agent/tools/circles.ts", text]]).some(
            ({ kind }) => kind === "number"
          )
      )
    ).toEqual([]);
  });

  it("holds a listed name to the places its line names", () => {
    // A stock voice's label stands in the narration tool, and nowhere else.
    expect(unaccountedIn("agent/tools/circles.ts", "Ask Sarah first.")).toEqual(
      ["sarah"]
    );
  });

  it("passes our own words, whatever their case and wherever they stand", () => {
    expect(
      unaccountedIn(
        "agent/tools/circles.ts",
        'Send it when they ask ("tell mum I\'m late", "add @x"). Never twice. Gmail drafts stay. `send_message`'
      )
    ).toEqual([]);
  });
});
