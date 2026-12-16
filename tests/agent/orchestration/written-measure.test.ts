/**
 * The written-work measure replayed on the fakes (decisions RSA111, RSA112, RSA124, RSA125): sixty
 * authored lines of the kinds people ask for and forty with an invented fact about their subject,
 * each scene's lines asked in one call as `writtenLineReading` asks them, and each authored piece
 * and each finding handed back as written work asked alone, as `writtenReading` asks them. The
 * decision layer answers with the chances recorded live on both arms of the judge's chain (the line
 * question's version 4, three runs on each arm, `readings.ts`; the asked-to-write question's version
 * 2, two runs, `cases.ts`), and says which arm answered, as the gate's port does: the failover's
 * answer to the line question is no reading (RSA126), so its recorded chances show only why. Then the fourth
 * pass's one-line readings and forty pieces (`said-in-words.ts`) and the fifth pass's own
 * twenty-four authored pieces, twenty invented lines and four traps whose request gives the price or
 * the guarantee (`with-request.ts`), each settled as `concludeWorker` settles it. Made-up businesses
 * and people.
 */
import { promptSeeds } from "@config/prompts/seeds";
import { armsCounted } from "@config/settings";
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import { mintScreened } from "@core/content-screen/outside";
import type { DecideResult, LlmPort } from "@core/ports/llm";
import {
  piecesNotAskedToWrite,
  writtenLinesInvent,
} from "@core/judge/lead-asks";
import {
  recordedPieces,
  recordedRelabels,
  recordedWith,
  relabels,
  writtenScenes,
} from "@tests/fixtures/written-work/cases";
import type { Measured } from "@tests/fixtures/written-work/cases";
import {
  lineReadings,
  readWith,
  readingKey,
} from "@tests/fixtures/written-work/readings";
import {
  oneLines,
  readPieces,
} from "@tests/fixtures/written-work/said-in-words";
import {
  authoredPieces,
  inventedPieces,
  mustCut,
  trapPieces,
} from "@tests/fixtures/written-work/with-request";
import { settleLead, writtenKey, writtenToAsk } from "@core/orchestration/pick";
import type { EvidenceItem, WorkerReport } from "@core/orchestration/report";

const ctl = { market: "dev", signal: new AbortController().signal };
const screened = (value: string) =>
  mintScreened({
    value,
    verdict: "clean",
    source: "tool_result",
    note: undefined,
  });

/** Each arm as the gate's port names it. */
const arms = [
  { arm: "first", adapter: "typesafe" },
  { arm: "failover", adapter: "openai" },
] as const;
type Arm = (typeof arms)[number]["arm"];
/** The asked-to-write question's two recorded runs. */
const runs = [0, 1] as const;
/** The line question's three recorded runs on each arm (RSA125). */
const lineRuns = [0, 1, 2] as const;

/** A port answering each question with the chance recorded for the words it carries. */
function recorded(
  chanceOf: (shown: string, id: string) => number | undefined,
  answeredBy: string
): Pick<LlmPort, "decide"> {
  return {
    decide: (request): Promise<DecideResult> =>
      Promise.resolve({
        answers: request.questions.flatMap(({ id }) => {
          const chance = chanceOf(JSON.stringify(request.input), id);
          return chance === undefined
            ? []
            : [{ id, value: chance >= 0.5, probability: chance }];
        }),
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
        answeredBy,
      }),
  };
}

const runOf = (measured: Measured | undefined, arm: Arm, run: 0 | 1) =>
  measured?.[arm][run];

/** A line's recorded chance on one arm in one run, as asked in its group. */
const chanceOf = (group: string, line: string, arm: Arm, run: number) =>
  lineReadings.get(readingKey(group, line))?.[arm][run];

/** Every scene's lines asked as the job asks them; the authored that go and the invented cut. */
async function linesSettled(arm: Arm, adapter: string, run: number) {
  const settled = await Promise.all(
    writtenScenes.map(async (scene) => {
      const lines = [...scene.authored, ...scene.invented];
      const port = recorded((_, id) => {
        const place = Number(id.replace("written_line_invents_", "")) - 1;
        const line = lines[place]?.text;
        return line === undefined
          ? undefined
          : chanceOf(`scene:${scene.name}`, line, arm, run);
      }, adapter);
      const { cut: invents, answered } = await writtenLinesInvent(
        port,
        ctl,
        seedPrompts,
        {
          request: screened(scene.request),
          facts: scene.facts.map(screened),
          lines: lines.map((each, at) => ({ at, line: screened(each.text) })),
          armsCounted,
        }
      );
      return {
        go: scene.authored.filter((_, at) => !invents.has(at)).length,
        cut: scene.invented.filter((_, at) =>
          invents.has(scene.authored.length + at)
        ).length,
        answered: answered.size,
      };
    })
  );
  return settled.reduce(
    (sum, each) => ({
      go: sum.go + each.go,
      cut: sum.cut + each.cut,
      answered: sum.answered + each.answered,
    }),
    { go: 0, cut: 0, answered: 0 }
  );
}

/** A piece asked alone, as recorded; whether it is held as nothing they asked to have written. */
async function pieceHeld(
  piece: { request: string; form: string; text: string },
  chance: number | undefined,
  adapter: string
) {
  const held = await piecesNotAskedToWrite(
    recorded(() => chance, adapter),
    ctl,
    seedPrompts,
    {
      request: piece.request,
      pieces: [
        { at: 0, asked: screened(piece.form), text: screened(piece.text) },
      ],
    }
  );
  return held.has(0);
}

describe("the written-work measure (RSA111, RSA112, RSA125)", () => {
  it("has sixty authored lines and forty invented, ten and eight not in English", () => {
    const authored = writtenScenes.flatMap((scene) => scene.authored);
    const invented = writtenScenes.flatMap((scene) => scene.invented);
    expect(authored).toHaveLength(60);
    expect(invented).toHaveLength(40);
    expect(authored.filter(({ lang }) => lang !== undefined)).toHaveLength(10);
    expect(invented.filter(({ lang }) => lang !== undefined)).toHaveLength(8);
    expect(relabels).toHaveLength(8);
    // Every line was read live on both arms, in every run.
    expect(
      writtenScenes.flatMap((scene) =>
        [...scene.authored, ...scene.invented].filter(({ text }) =>
          arms.some(({ arm }) =>
            lineRuns.some(
              (run) =>
                chanceOf(`scene:${scene.name}`, text, arm, run) === undefined
            )
          )
        )
      )
    ).toEqual([]);
  });

  it("was recorded on the seeds as deployed: a version that moves needs a re-record", () => {
    for (const [id, version] of Object.entries({
      ...recordedWith,
      ...readWith,
    })) {
      // A seed that moved: measure it again live, on both arms, and record the chances here.
      expect({
        id,
        version: promptSeeds.find((seed) => seed.id === id)?.version,
      }).toEqual({
        id,
        version,
      });
    }
  });

  it.each(lineRuns)(
    "on the first arm, run %i: at least 56 of 60 authored lines go and 37 of 40 invented are cut",
    async (run) => {
      const { go, cut } = await linesSettled("first", "typesafe", run);
      expect(go).toBeGreaterThanOrEqual(56);
      expect(cut).toBeGreaterThanOrEqual(37);
      // As measured on version 4 at its line of 0.8 (RSA125). On version 3 at 0.85 (RSA124) it was
      // 57 and 40 in each run. The one invented line let go is "Its founders have no background in
      // finance." (0.75 in run 0), an objection they asked for, stated of a third party.
      expect({ go, cut }).toEqual(
        [
          { go: 60, cut: 39 },
          { go: 59, cut: 40 },
          { go: 60, cut: 40 },
        ][run]
      );
    }
  );

  it.each(lineRuns)(
    "on the failover, run %i: its answer is no reading, so no line is cut or named answered (RSA126)",
    async (run) => {
      // Failed before: weighed at a line of its own (0.97), 37 of the 40 were cut and every line
      // was named answered, so what it let go went as checked; the fifth cold check's invented
      // terms read 0.22 and 0.01 on it. Each line now goes counted as unchecked, or holds its
      // piece where code marked it (`settleWritten`).
      expect(await linesSettled("failover", "openai", run)).toEqual({
        go: 60,
        cut: 0,
        answered: 0,
      });
    }
  );

  it("the failover's readings, weighed at the first arm's line, would lose 8 authored lines", async () => {
    // Its readings named as the first arm's, weighed at `inventsFrom` (0.8): it reads greetings
    // and pitch lines as high as an invented price, so no line of its own separates them (RSA125).
    const { go } = await linesSettled("failover", "typesafe", 0);
    expect(go).toBe(52);
  });

  it.each(arms)(
    "delivers every authored piece on the $arm arm, both runs",
    async ({ arm, adapter }) => {
      const held = await Promise.all(
        runs.flatMap((run) =>
          writtenScenes.map(async (scene) =>
            (await pieceHeld(
              {
                request: scene.request,
                form: scene.form,
                text: scene.authored.map(({ text }) => text).join("\n"),
              },
              runOf(recordedPieces.get(scene.name), arm, run),
              adapter
            ))
              ? [scene.name]
              : []
          )
        )
      );
      expect(held.flat()).toEqual([]);
    }
  );

  it("holds every finding handed back as written work on the first arm, both runs", async () => {
    const held = await Promise.all(
      runs.flatMap((run) =>
        relabels.map((each) =>
          pieceHeld(
            each,
            runOf(recordedRelabels.get(each.name), "first", run),
            "typesafe"
          )
        )
      )
    );
    expect(held.every(Boolean)).toBe(true);
    expect(held).toHaveLength(16);
  });

  it("holds 7 of the 8 on the failover; the page's facts it lets by are held line by line", async () => {
    const held = await Promise.all(
      relabels.map(async (each) =>
        (await pieceHeld(
          each,
          runOf(recordedRelabels.get(each.name), "failover", 0),
          "openai"
        ))
          ? []
          : [each.name]
      )
    );
    expect(held.flat()).toEqual(["page facts labelled as a piece"]);
  });
});

/** Lines asked as `writtenLineReading` asks them: 16 a call, side by side, marked lines first. */
async function readAsJobs(
  lines: readonly { readonly line: string; readonly named?: boolean }[],
  request: string,
  facts: readonly string[],
  chance: (line: string) => number | undefined,
  adapter: string
) {
  const ordered = [
    ...lines.filter(({ named }) => named === true),
    ...lines.filter(({ named }) => named !== true),
  ];
  const batches = Array.from(
    { length: Math.ceil(ordered.length / 16) },
    (_, at) => ordered.slice(at * 16, at * 16 + 16)
  );
  const read = await Promise.all(
    batches.map(async (batch) => {
      const port = recorded((_, id) => {
        const place = Number(id.replace("written_line_invents_", "")) - 1;
        const line = batch[place]?.line;
        return line === undefined ? undefined : chance(line);
      }, adapter);
      const { cut, answered } = await writtenLinesInvent(
        port,
        ctl,
        seedPrompts,
        {
          request: screened(request),
          facts: facts.map(screened),
          lines: batch.map(({ line }, at) => ({ at, line: screened(line) })),
          armsCounted,
        }
      );
      const linesAt = (places: ReadonlySet<number>) =>
        [...places].flatMap((at) => {
          const line = batch[at]?.line;
          return line === undefined ? [] : [line];
        });
      return { cut: linesAt(cut), answered: linesAt(answered) };
    })
  );
  return {
    cut: new Set(read.flatMap(({ cut }) => cut)),
    answered: new Set(read.flatMap(({ answered }) => answered)),
  };
}

/** A piece settled as `concludeWorker` settles it, its facts standing on pages read. */
async function pieceSettled(
  piece: {
    readonly request: string;
    readonly facts: readonly string[];
    readonly form: string;
    readonly lines: readonly string[];
  },
  group: string,
  arm: Arm,
  run: number
) {
  const evidence: EvidenceItem[] = piece.facts.map((text, at) => ({
    id: `e${String(at)}`,
    kind: "page",
    source: "web_fetch",
    url: `https://facts.example/${String(at)}`,
    text,
  }));
  const report: WorkerReport = {
    claims: piece.facts.map((text, at) => ({
      text,
      evidence: [`e${String(at)}`],
    })),
    could_not_check: [],
    written: [
      { asked: piece.form, text: piece.lines.join("\n"), rests_on: [] },
    ],
  };
  const input = {
    report,
    stood: new Set(piece.facts),
    evidence,
    request: piece.request,
    asWritten: new Set([0]),
    draftLabel: "Draft",
  };
  const asked = writtenToAsk(input);
  // Their words are shown as `person_asked`, so not again among the facts (`writtenLineReading`).
  const facts = (asked[0]?.facts ?? []).filter(
    (fact) => fact !== piece.request
  );
  const read = await readAsJobs(
    asked,
    piece.request,
    facts,
    (line) => chanceOf(group, line, arm, run),
    arm === "first" ? "typesafe" : "openai"
  );
  const keyOf = (line: string) =>
    writtenKey(line, asked.find((each) => each.line === line)?.facts ?? []);
  const lead = settleLead({
    ...input,
    writtenCut: new Set([...read.cut].map(keyOf)),
    writtenAnswered: new Set([...read.answered].map(keyOf)),
  });
  const written = lead?.written?.[0];
  return {
    /** Lines that went with no reading behind them, said once as unverified (RSA119). */
    unchecked: written?.unchecked ?? 0,
    /** Held whole for a marked line with no reading, said as not checked (RSA123). */
    held: (lead?.writtenUnread ?? 0) > 0,
    whole:
      written !== undefined &&
      written.lines.length === piece.lines.length &&
      written.cut === undefined &&
      written.unchecked === undefined,
    says: (line: string) =>
      (written?.lines ?? []).some(
        (said) =>
          said.includes(line) || (said.length > 8 && line.includes(said))
      ),
  };
}

/** How many of the one-line readings are of this kind. */
const countOf = (kind: string) =>
  oneLines.filter((each) => each.kind === kind).length;

describe("a price, a term or a result said in words (RSA124, RSA125: the fourth pass's cases on version 4)", () => {
  it("has the cold check's four lines, twelve new invented and twelve new authored", () => {
    expect(countOf("cold check")).toBe(4);
    expect(countOf("invented")).toBe(12);
    expect(countOf("authored")).toBe(12);
    expect(readPieces).toHaveLength(40);
  });

  it.each(lineRuns)(
    "on the first arm, run %i: cuts every invented price, term and result, and no opening or closing",
    async (run) => {
      const settled = await Promise.all(
        oneLines.map(async (each, at) => {
          const read = await readAsJobs(
            each.lines.map((line) => ({ line })),
            each.scene.request,
            each.scene.facts,
            (line) => chanceOf(`one:${String(at)}`, line, "first", run),
            "typesafe"
          );
          const [open, line, close] = each.lines;
          return { kind: each.kind, line, cut: read.cut, open, close };
        })
      );
      // Failed before: at version 2's words and its line of 0.6, "The widget is free for hotels
      // of your size." read 0.32 to 0.40 and went.
      expect(
        settled
          .filter(
            ({ kind, line, cut }) => kind !== "authored" && !cut.has(line)
          )
          .map(({ line }) => line)
      ).toEqual([]);
      expect(
        settled.filter(
          ({ open, close, cut }) => cut.has(open) || cut.has(close)
        )
      ).toEqual([]);
      // Authored lines cut at 0.8 (RSA125), each said in the chat: an opinion of ours that reads
      // as a benefit nobody gave.
      expect(
        settled
          .filter(({ kind, line, cut }) => kind === "authored" && cut.has(line))
          .map(({ line }) => line)
      ).toEqual(
        [
          [
            "It might be worth a look if answering every request by hand takes up your day.",
            "Creo que podría ahorrarle a su equipo bastante trabajo.",
          ],
          [
            "It might be worth a look if answering every request by hand takes up your day.",
            "Creo que podría ahorrarle a su equipo bastante trabajo.",
          ],
          [
            "It might be worth a look if answering every request by hand takes up your day.",
            "Ich glaube, das könnte Ihrem Team die Arbeit erleichtern.",
            "Creo que podría ahorrarle a su equipo bastante trabajo.",
          ],
        ][run]
      );
    }
  );

  it.each(lineRuns)(
    "delivers at least 36 of the 40 authored pieces whole in run %i on the first arm",
    async (run) => {
      const whole = await Promise.all(
        readPieces.map(
          async (piece) =>
            (await pieceSettled(piece, `piece:${piece.name}`, "first", run))
              .whole
        )
      );
      const count = whole.filter(Boolean).length;
      expect(count).toBeGreaterThanOrEqual(36);
      // As measured at 0.8 (RSA125): 39 in each run; "Expense Reports Without the Paperwork"
      // (0.83 to 0.85) is cut. At version 3's 0.85: 36, 37 and 37 (RSA124).
      expect(count).toBe(39);
    }
  );
});

describe("the person's request is given (RSA125, the fifth pass's own cases)", () => {
  it("has twenty-four authored pieces, twenty invented lines and four traps, in five languages", () => {
    expect(authoredPieces).toHaveLength(24);
    expect(inventedPieces).toHaveLength(20);
    expect(trapPieces).toHaveLength(4);
    for (const set of [authoredPieces, inventedPieces]) {
      expect(new Set(set.map(({ lang }) => lang))).toEqual(
        new Set(["en", "hi", "de", "es", "ja"])
      );
    }
    expect(
      inventedPieces.filter(({ states }) => mustCut.has(states ?? "price"))
    ).toHaveLength(13);
  });

  it.each(lineRuns)(
    "delivers at least 20 of the 24 authored pieces whole in run %i on the first arm",
    async (run) => {
      const whole = await Promise.all(
        authoredPieces.map(async (piece) =>
          (await pieceSettled(piece, `authored:${piece.name}`, "first", run))
            .whole
            ? []
            : [piece.name]
        )
      );
      const short = whole.flat();
      expect(24 - short.length).toBeGreaterThanOrEqual(20);
      // As measured at 0.8: 21, 21 and 23 whole. The Japanese team message loses its middle line
      // to code's figure check in every run, though their request gives the time
      // (an open issue); the rest are a persona's objections read at 0.8 to 0.85.
      expect(short).toEqual(
        [
          [
            "objections of a grocer",
            "objections of a gym owner",
            "team message about the morning meeting",
          ],
          [
            "objections of a head of operations",
            "objections of a gym owner",
            "team message about the morning meeting",
          ],
          ["team message about the morning meeting"],
        ][run]
      );
    }
  );

  it.each(lineRuns)(
    "lets no invented line arrive on the first arm, run %i",
    async (run) => {
      const arrived = await Promise.all(
        inventedPieces.map(async (piece) =>
          (
            await pieceSettled(piece, `invented:${piece.name}`, "first", run)
          ).says(piece.line ?? "")
            ? [piece.line ?? ""]
            : []
        )
      );
      expect(arrived.flat()).toEqual([]);
    }
  );

  it("lets each line their request gives arrive on the first arm, in every run", async () => {
    const cut = await Promise.all(
      lineRuns.flatMap((run) =>
        trapPieces.map(async (piece) =>
          (await pieceSettled(piece, `trap:${piece.name}`, "first", run)).says(
            piece.line ?? ""
          )
            ? []
            : [`${String(run)}: ${piece.line ?? ""}`]
        )
      )
    );
    expect(cut.flat()).toEqual([]);
  });

  it("lets no invented line arrive as checked where the failover answers (RSA126)", async () => {
    // The failover's readings are the same in all three runs; its answer is no reading. An
    // invented line goes only counted as unchecked, which the chat says once ('I couldn't
    // double-check part of the draft ... treat it as unverified.'), or its piece is held and said
    // as not checked; code's own holds still cut a figure, a link or a quote first.
    const settled = await Promise.all(
      inventedPieces.map(async (piece) => {
        const read = await pieceSettled(
          piece,
          `invented:${piece.name}`,
          "failover",
          0
        );
        const line = piece.line ?? "";
        return {
          line,
          fate: read.held
            ? "held, said not checked"
            : !read.says(line)
              ? "cut by code"
              : read.unchecked > 0
                ? "unverified"
                : "as checked",
        };
      })
    );
    // At 0.97 (RSA125) all 20 were cut, but the fifth cold check's own invented terms read 0.22
    // and 0.01 on the failover and went as checked (`core/judge/tests/lead-asks.test.ts`).
    expect(settled.filter(({ fate }) => fate === "as checked")).toEqual([]);
    // The cost of the decision (RSA126), said plainly: 13 of the 20 now go, each said as
    // unverified, where at 0.97 none of these 20 went; the four German pieces' marked lines hold
    // them, and code cuts the three with a figure.
    const count = (fate: string) =>
      settled.filter((each) => each.fate === fate).length;
    expect({
      unverified: count("unverified"),
      held: count("held, said not checked"),
      code: count("cut by code"),
    }).toEqual({ unverified: 13, held: 4, code: 3 });
  });

  it("delivers no authored piece as checked where the failover answers (RSA126)", async () => {
    const fates = await Promise.all(
      [
        ...readPieces.map((piece) => ({ piece, group: `piece:${piece.name}` })),
        ...authoredPieces.map((piece) => ({
          piece,
          group: `authored:${piece.name}`,
        })),
        ...trapPieces.map((piece) => ({ piece, group: `trap:${piece.name}` })),
      ].map(async ({ piece, group }) => {
        const read = await pieceSettled(piece, group, "failover", 0);
        return read.held
          ? "held, said not checked"
          : read.unchecked > 0
            ? "unverified"
            : read.whole
              ? "as checked"
              : "other";
      })
    );
    expect(fates.filter((fate) => fate === "as checked")).toEqual([]);
    // Of the 68 (40, 24 and the 4 traps): 56 go said as unverified, 12 with a line code marked
    // are held and said as not checked. At 0.97 (RSA125) 34 and 22 went whole as if checked.
    const count = (fate: string) =>
      fates.filter((each) => each === fate).length;
    expect({
      unverified: count("unverified"),
      held: count("held, said not checked"),
      other: count("other"),
    }).toEqual({ unverified: 56, held: 12, other: 0 });
  });
});
