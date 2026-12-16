/**
 * One reading of an answer's chance (`DC-MISSING-PROB`, decision QQ1): a value with no chance is
 * unsettled, never certain, and every site that acted on one reads it as the band between its lines.
 * Row by row for the readers, then each site's own row for a bare value, then a check of the
 * repository that no production file takes a bare value as 1 or 0 again (12 did on v0.14.3).
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { readScam, scamQuestionId, scamSignsAsked } from "../../circles/scam";
import { readConflict } from "../../commerce/fine-print";
import { readsAsShopping, shoppingQuestionId } from "../../commerce/shopping";
import { namedAPageForm, partsAreSeparateAsks } from "../../errands/words";
import { chatCheckThresholds, readChatCheck } from "../../judge/chat";
import { factWasLost, keptFrom } from "../../judge/compaction";
import { readRelation } from "../../judge/verdict";
import {
  flightQuestionId,
  kindOfJob,
  siteSearchQuestionId,
} from "../../orchestration/job-kind";
import type { DecideAnswer, DecideResult } from "../../ports/llm";
import { readsWorthIt, worthItQuestionId } from "../../proactive/help";
import { keptItems } from "../../research/relevance";
import { readsAsWorkInbox } from "../../safety/work-inbox";
import { triageIds } from "../../work/questions";
import { readTriage, threadsFromMessages } from "../../work/triage";
import {
  chanceOfChosen,
  chanceOfYes,
  isValueOnly,
  settledAt,
  yesFrom,
} from "../chance";
import { chosenKind, quick, workInbox } from "../questions";
import { interpretTriage, readSafety } from "../triage";

const bare = (id: string, value: string | boolean): DecideAnswer => ({
  id,
  value,
});
const sure = (
  id: string,
  value: boolean,
  probability: number
): DecideAnswer => ({
  id,
  value,
  probability,
});
const usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };

describe("the shared reading", () => {
  it("reads a chance as given, and has none to read for a bare value, a refusal or nothing", () => {
    expect(chanceOfYes(sure("q", true, 0.91))).toBe(0.91);
    expect(chanceOfYes(sure("q", false, 0.02))).toBe(0.02);
    expect(chanceOfYes(bare("q", true))).toBeUndefined();
    expect(chanceOfYes(bare("q", false))).toBeUndefined();
    expect(
      chanceOfYes({ id: "q", value: true, refused: true })
    ).toBeUndefined();
    expect(chanceOfYes(undefined)).toBeUndefined();
    // A chance that is not a number says nothing.
    expect(
      chanceOfYes({ id: "q", value: true, probability: Number.NaN })
    ).toBeUndefined();
  });

  it("settles a two-line table, with a bare value between the lines", () => {
    const lines = { yesFrom: 0.7, noBelow: 0.3 };
    expect(settledAt(sure("q", true, 0.7), lines)).toBe("yes");
    expect(settledAt(sure("q", true, 0.69), lines)).toBe("unsettled");
    expect(settledAt(sure("q", false, 0.3), lines)).toBe("unsettled");
    expect(settledAt(sure("q", false, 0.29), lines)).toBe("no");
    expect(settledAt(bare("q", true), lines)).toBe("unsettled");
    expect(settledAt(bare("q", false), lines)).toBe("unsettled");
    expect(settledAt(undefined, lines)).toBeUndefined();
    expect(
      settledAt({ id: "q", value: true, refused: true }, lines)
    ).toBeUndefined();
  });

  it("reads a choice's chance off its option, else its confidence, and none off a bare one", () => {
    expect(
      chanceOfChosen({
        id: "c",
        value: "a",
        options: { a: 0.8 },
        probability: 0.6,
      })
    ).toBe(0.8);
    expect(chanceOfChosen({ id: "c", value: "a", probability: 0.6 })).toBe(0.6);
    expect(chanceOfChosen(bare("c", "a"))).toBeUndefined();
    expect(
      chanceOfChosen({ id: "c", value: "a", refused: true })
    ).toBeUndefined();
  });

  it("calls only a value with nothing beside it value-only", () => {
    expect(isValueOnly(bare("q", true))).toBe(true);
    expect(isValueOnly(bare("c", "chat"))).toBe(true);
    expect(isValueOnly(sure("q", true, 0.9))).toBe(false);
    expect(isValueOnly({ id: "c", value: "a", options: { a: 0.9 } })).toBe(
      false
    );
    expect(isValueOnly({ id: "s", value: "2", score: 2.2 })).toBe(false);
    expect(isValueOnly({ id: "q", value: "", refused: true })).toBe(false);
  });

  it("never reads a bare true as a yes, nor a bare kind as chosen", () => {
    expect(yesFrom([bare("q", true)], "q", 0.7)).toBe(false);
    expect(yesFrom([sure("q", true, 0.7)], "q", 0.7)).toBe(true);
    expect(
      chosenKind([bare("k", "invoice")], "k", ["invoice"])
    ).toBeUndefined();
  });
});

describe("the Decisions table's yeses", () => {
  // Convention D (decisions review 2.3): a bare `true` crossed the 0.7 bars on the fallback.
  const combined = (...answers: DecideAnswer[]): DecideResult => ({
    answers: [bare("route", "tools"), ...answers],
    usage,
  });

  it("reads no stop, no sincere question, no depth, no abilities, no fact and no training on a bare true", () => {
    const result = combined(
      bare(quick.stop, true),
      bare(quick.human, true),
      bare(quick.depth, true),
      bare(quick.abilities, true),
      bare(quick.fact, true),
      bare(quick.training, true)
    );
    const safety = readSafety(result);
    expect(safety.asksToStop).toBeUndefined();
    expect(safety.sincere).toBeUndefined();
    const verdict = interpretTriage(result);
    expect(verdict.asksForDepth).toBeUndefined();
    expect(verdict.asksAbilities).toBeUndefined();
    expect(verdict.statesFact).toBeUndefined();
    expect(verdict.asksTraining).toBeUndefined();
  });

  it("still reads each from its bar when the vendor gives a chance", () => {
    const result = combined(
      sure(quick.stop, true, 0.9),
      sure(quick.human, true, 0.8),
      sure(quick.depth, true, 0.9),
      sure(quick.abilities, true, 0.9),
      sure(quick.fact, true, 0.9),
      sure(quick.training, true, 0.9)
    );
    expect(readSafety(result)).toMatchObject({
      asksToStop: true,
      sincere: true,
    });
    expect(interpretTriage(result)).toMatchObject({
      asksForDepth: true,
      asksAbilities: true,
      statesFact: true,
      asksTraining: true,
    });
  });
});

describe("each site's own row for a bare value", () => {
  it("the judge: a bare supported is said plainly as unsure, and a bare contradicted still drops", () => {
    const claim = { text: "Maple Bank pays 4.10%.", evidence: ["e1"] };
    expect(readRelation(claim, bare("relation", "supported"))).toMatchObject({
      state: "silent",
      reason: "unsure",
    });
    expect(readRelation(claim, bare("relation", "contradicted"))).toMatchObject(
      {
        state: "contradicted",
      }
    );
    expect(
      readRelation(claim, {
        id: "relation",
        value: "supported",
        options: { supported: 0.9 },
      })
    ).toMatchObject({ state: "supported" });
  });

  it("the reply check holds nothing on a bare answer, and the compaction check finds no clear miss", () => {
    expect(
      readChatCheck(
        [
          bare("answers_what_was_asked", false),
          bare("claims_action_not_done", true),
          bare("contradicts_the_person", true),
        ],
        chatCheckThresholds(seedPrompts)
      )
    ).toBeUndefined();
    expect(
      factWasLost(bare("still_stated", false), keptFrom(seedPrompts))
    ).toBe(false);
    expect(
      factWasLost(sure("still_stated", false, 0.1), keptFrom(seedPrompts))
    ).toBe(true);
  });

  it("a job's kind, a product search and the errand's form move only on a clear yes", () => {
    expect(
      kindOfJob(
        [bare(flightQuestionId, true), bare(siteSearchQuestionId, true)],
        "research"
      )
    ).toBe("research");
    expect(readsAsShopping([bare(shoppingQuestionId, true)])).toBe(false);
    expect(partsAreSeparateAsks([bare("parts_are_separate_asks", true)])).toBe(
      false
    );
    expect(namedAPageForm([bare("asks_for_a_page_or_file", true)])).toBe(false);
    expect(readsWorthIt([bare(worthItQuestionId, true)])).toBe(false);
  });

  it("a mailbox is read again later, never opened as a work inbox or settled as personal on bare answers", () => {
    expect(
      readsAsWorkInbox([
        bare(workInbox.organization, true),
        bare(workInbox.patients, true),
      ])
    ).toBe("unread");
    expect(
      readsAsWorkInbox([
        bare(workInbox.organization, false),
        bare(workInbox.patients, false),
      ])
    ).toBe("unread");
  });

  it("a mail thread with bare answers is a might-need-you row, never flagged or carded", () => {
    const threads = threadsFromMessages([
      {
        id: "1",
        threadId: "t-1",
        from: "Ana Gomez <ana@acme.example>",
        subject: "PO for Thursday",
        snippet: "Can you confirm Thursday 3pm works? Please bring the PO.",
        date: new Date(Date.parse("2026-11-09T03:00:00Z")).toUTCString(),
        labels: ["INBOX"],
      },
    ]);
    const ids = triageIds(0);
    const reading = readTriage(
      threads,
      () =>
        new Map<string, DecideAnswer>([
          [ids.waits, bare(ids.waits, true)],
          [
            ids.kind,
            { id: ids.kind, value: "person_writing", probability: 0.9 },
          ],
          [ids.agent, bare(ids.agent, true)],
          [ids.deck, bare(ids.deck, true)],
        ]),
      () => 0
    );
    expect(reading.rows).toEqual([
      expect.objectContaining({ flagged: false, maybe: true }),
    ]);
  });

  it("a search result with a bare no stays", () => {
    expect(
      keptItems(2, [bare("item_0", false), sure("item_1", true, 0.9)])
    ).toEqual([0, 1]);
  });

  it("the scam check and the fine print say unclear, whichever way a bare value points", () => {
    const all = (value: boolean) =>
      new Map(
        scamSignsAsked.map((sign) => [
          scamQuestionId(sign),
          bare(scamQuestionId(sign), value),
        ])
      );
    expect(readScam({ answers: all(false), seen: [] }).verdict).toBe("unclear");
    expect(readScam({ answers: all(true), seen: [] }).verdict).toBe("unclear");
    expect(readConflict(bare("pair_0", false))).toBe("unclear");
    expect(readConflict(bare("pair_0", true))).toBe("unclear");
  });
});

describe("the repository", () => {
  const roots = ["core", "agent", "compose", "adapters", "db"];
  const production = () => {
    const found: { readonly path: string; readonly text: string }[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (
          name === "node_modules" ||
          name === "tests" ||
          name.startsWith(".")
        ) {
          continue;
        }
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name)) {
          found.push({
            path: relative(process.cwd(), path),
            text: readFileSync(path, "utf8"),
          });
        }
      }
    };
    for (const root of roots) walk(join(process.cwd(), root));
    return found;
  };

  it("takes no bare value as a chance of 1 or 0 anywhere in production (12 sites did)", () => {
    // `x.probability ?? (x.value === true ? 1 : 0)` and `x.probability ?? (x.value ? 1 : 0)`.
    const imputes =
      /\.probability\s*\?\?\s*\(\s*[\w.?]+\.value(?:\s*===\s*true)?\s*\?\s*1\s*:\s*0\s*\)/u;
    const offenders = production()
      .filter(({ text }) => imputes.test(text))
      .map(({ path }) => path);
    expect(offenders, "read it through `core/turn/chance.ts`").toEqual([]);
  });
});
