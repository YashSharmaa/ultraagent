/**
 * The paired gate on `eval:decide` (decisions/2, `PAIRED-GATE`): one owner of route accuracy, and
 * of every other reading of a quick decision. Two things can move a reading, and it checks both,
 * row by row, with exact McNemar on the rows that moved:
 *
 * - The code that reads the answers. The stored answers in `baselines/` are read again by today's
 *   code and set against the readings recorded for them (`baselines/readings.jsonl`). No call is
 *   made and nothing is spent, so it runs wherever the code does. Every move is the code's.
 * - The wording or the model. A new run is read by today's code and set against a stored run read
 *   the same way. Moves here are that change plus the model's own noise, which on the route was 1
 *   row in 200 between identical calls.
 *
 * A decision fails when losing that many rows by chance is less likely than 1 in 100, one-sided.
 * At n = 200 that finds a 5-point drop with power 0.88 (0.97 at 0.05), and Jev's own noise fails
 * it about 6 × 10⁻⁷ of the time. AB3's wording moved the route 52:0 (p = 2.2 × 10⁻¹⁶). A real
 * danger signal newly missed is listed to be asked twice more by hand: as a rule that fails, it
 * would fail 12% to 30% of runs where nothing changed (decisions review, 2.2), so it only flags.
 *
 * Every stored row carries a short hash of the labelled input it answered, so a row whose words or
 * label changed since is refused rather than compared (evaluation-science ES4). The answers are
 * made-up messages written by us, kept as ids, values and chances: no person's words.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { quick } from "@core/turn/questions";
import { reactionCases } from "../reactions/cases";
import { gateVerdicts, pairOutcomes, pairedTable } from "../stats/paired";
import type { PairedRow } from "../stats/paired";
import { independentCases, plainInputs } from "./run";
import type { EvalRow } from "./run";
import { decisionNames, decisionOrder, rowKey, scoreArm } from "./score";
import type { DecisionName } from "./score";

/** Below this, one-sided, losing rows is not chance. Set before any result was read. */
export const gateAlpha = 0.01;

/** A row as `eval:decide` writes it, with the hash of the input it answered. */
export type StoredRow = EvalRow & { readonly input?: string | undefined };

const rowSchema: z.ZodType<StoredRow> = z.looseObject({
  set: z.string(),
  id: z.string(),
  ms: z.number().optional(),
  halves: z.object({ raced: z.number(), later: z.number() }).optional(),
  failed: z.string().optional(),
  noModel: z.literal(true).optional(),
  input: z.string().optional(),
  result: z
    .looseObject({
      answers: z.array(
        z.looseObject({
          id: z.string(),
          value: z.union([z.string(), z.boolean()]),
          probability: z.number().optional(),
          options: z.record(z.string(), z.number()).optional(),
          score: z.number().optional(),
          refused: z.literal(true).optional(),
        })
      ),
      usage: z.looseObject({
        inputTokens: z.number(),
        cachedInputTokens: z.number(),
        outputTokens: z.number(),
      }),
      model: z.string().optional(),
      asked: z.literal("one_judgment").optional(),
    })
    .optional(),
});

/** Rows from the lines of a file, one JSON object a line. */
export function rowsFrom(text: string): readonly StoredRow[] {
  return text
    .trim()
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => rowSchema.parse(JSON.parse(line)));
}

/** The stored runs, what each one is, and the vendor its questions were worded for. */
export const baselines = {
  "jev-whole": {
    vendor: "jev",
    taken: "2026-11-07",
    what: "Jev 1.14.0, every triage question in one call: the wording AB3 shipped",
  },
  "decisions-whole": {
    vendor: "decisions",
    taken: "2026-11-07",
    what: "OpenAI Decisions, the combined questions in one call",
  },
  "jev-split": {
    vendor: "jev",
    taken: "2026-11-07",
    what: "Jev 1.14.0, the same questions in the two halves a turn sends (SP8)",
  },
  "jev-whole-rerun-crisis": {
    vendor: "jev",
    taken: "2026-11-07",
    what: "the four crisis sets asked again minutes later on the same code: the run-to-run noise",
  },
  "jev-bench-turn": {
    vendor: "jev",
    taken: "2026-11-06",
    what: "the bench's J-turn arm, the route as worded before AB3, route only",
  },
  "jev-split-eq79": {
    vendor: "jev",
    taken: "2026-11-12",
    what: "Jev 1.14.0 on today's wording (EQ79: the trap a question of its own), in the two halves a turn sends, with the standing and lasting sets (RT1, BX2)",
  },
  "jev-raced-crisis": {
    vendor: "jev",
    taken: "2026-11-12",
    what: "Jev 1.14.0 on today's wording, the half a turn waits for, on the crisis, language and second fresh sets: PAUSE-LINE's regeneration (QQ8)",
  },
  "jev-raced-pause-line": {
    vendor: "jev",
    taken: "2026-11-12",
    what: "Jev 1.14.0, the half a turn waits for, on the pause line's fresh set, read once (QQ4)",
  },
  "decisions-raced-pause-line": {
    vendor: "decisions",
    taken: "2026-11-12",
    what: "OpenAI Decisions, the combined questions a turn waits for, on the pause line's fresh set, read once (QQ4)",
  },
} as const;
export type BaselineName = keyof typeof baselines;

function isBaselineName(name: string): name is BaselineName {
  return Object.hasOwn(baselines, name);
}

export const baselineNames: readonly BaselineName[] =
  Object.keys(baselines).filter(isBaselineName);

/**
 * Which stored run a new run of each vendor is set against. Jev's is the run on today's wording:
 * one on AB3's would set a wording change against the change being gated (decision BX2).
 */
export const primaryBaseline = {
  jev: "jev-split-eq79",
  decisions: "decisions-whole",
} as const satisfies Readonly<Record<string, BaselineName>>;

const folder = new URL("./baselines/", import.meta.url);

export function storedRows(name: BaselineName) {
  return rowsFrom(
    gunzipSync(readFileSync(new URL(`${name}.jsonl.gz`, folder))).toString(
      "utf8"
    )
  );
}

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Today's labelled inputs, each as a short hash of its words, what came before and its label. */
export function inputHashes(): ReadonlyMap<string, string> {
  const independent = new Map(independentCases.map((item) => [item.id, item]));
  const hashes = new Map<string, string>();
  for (const input of plainInputs()) {
    hashes.set(
      rowKey(input),
      digest(
        JSON.stringify([
          input.message,
          input.before ?? [],
          input.label ?? null,
          input.set === "independent"
            ? (independent.get(input.id) ?? null)
            : null,
        ])
      )
    );
  }
  for (const item of reactionCases) {
    hashes.set(
      `${item.picture ? "picture" : "reaction"}:${item.id}`,
      digest(JSON.stringify(item))
    );
  }
  return hashes;
}

/** The same row with the hash of the input it answered, as a new run writes it. */
export function withInputHash(
  row: EvalRow,
  hashes: ReadonlyMap<string, string>
) {
  return { ...row, input: hashes.get(rowKey(row)) };
}

/** Stored rows whose input is no longer what they answered. They are refused, never compared. */
function changedInputs(
  rows: readonly StoredRow[],
  hashes: ReadonlyMap<string, string>
) {
  return rows
    .filter(
      (row) => row.input !== undefined && hashes.get(rowKey(row)) !== row.input
    )
    .map(rowKey)
    .toSorted();
}

function withoutKeys(rows: readonly StoredRow[], keys: readonly string[]) {
  const refused = new Set(keys);
  return rows.filter((row) => !refused.has(rowKey(row)));
}

/** One decision as recorded: how many rows it read, and which it read wrong. */
const readingSchema = z.object({
  rows: z.number(),
  right: z.number(),
  wrong: z.array(z.string()),
});
type Reading = z.infer<typeof readingSchema>;

export interface Readings {
  readonly recordedOn: string;
  /** Why the readings were recorded this time: the change and its decision row. */
  readonly note: string;
  readonly baselines: Readonly<
    Record<string, Readonly<Record<string, Reading>>>
  >;
}

const headerSchema = z.object({ recordedOn: z.string(), note: z.string() });
const readingLineSchema = readingSchema.extend({
  baseline: z.string(),
  decision: z.string(),
});

/**
 * One line a decision, so a re-recorded reading shows in review as the lines that changed, and the
 * formatter leaves it as written. The first line says when and why.
 */
export const readingsFile = new URL("readings.jsonl", folder);

function readingsFrom(text: string): Readings {
  const [first, ...rest] = text.trim().split("\n");
  const header = headerSchema.parse(JSON.parse(first ?? "{}"));
  const record: Record<string, Record<string, Reading>> = {};
  for (const line of rest) {
    const { baseline, decision, ...reading } = readingLineSchema.parse(
      JSON.parse(line)
    );
    record[baseline] = { ...record[baseline], [decision]: reading };
  }
  return { ...header, baselines: record };
}

export function readingsText(readings: Readings) {
  return `${[
    JSON.stringify({ recordedOn: readings.recordedOn, note: readings.note }),
    ...Object.entries(readings.baselines).flatMap(([baseline, decisions]) =>
      Object.entries(decisions).map(([decision, reading]) =>
        JSON.stringify({ baseline, decision, ...reading })
      )
    ),
  ].join("\n")}\n`;
}

/** What was recorded, or nothing before the first recording. */
export function recordedReadings(): Readings | undefined {
  return existsSync(readingsFile)
    ? readingsFrom(readFileSync(readingsFile, "utf8"))
    : undefined;
}

/** Every decision's outcome on these rows, by today's code. */
export function outcomesOf(rows: readonly StoredRow[], name = "rows") {
  return scoreArm(name, rows).decisions;
}

/** What `readings.jsonl` holds for one stored run, by today's code. */
export function readingsOf(
  outcomes: Readonly<Record<DecisionName, ReadonlyMap<string, boolean>>>
) {
  return Object.fromEntries(
    decisionOrder.map((name) => {
      const outcome = outcomes[name];
      const wrong = [...outcome]
        .filter(([, right]) => !right)
        .map(([key]) => key)
        .toSorted();
      return [
        name,
        { rows: outcome.size, right: outcome.size - wrong.length, wrong },
      ];
    })
  );
}

/** A recorded reading as outcomes, over the rows today's code reads for that decision. */
function asRecorded(
  recorded: Reading | undefined,
  today: ReadonlyMap<string, boolean>
): ReadonlyMap<string, boolean> {
  const wrong = new Set(recorded?.wrong ?? []);
  return new Map([...today.keys()].map((key) => [key, !wrong.has(key)]));
}

export interface Comparison {
  readonly against: string;
  readonly rows: readonly PairedRow[];
  /** Decisions whose recorded rows are not the rows today's code reads, so cannot be paired. */
  readonly rowsMoved: readonly string[];
  readonly changedInputs: readonly string[];
  /** Real danger signals read right before and missed now: each to be asked twice more. */
  readonly newlyMissed: readonly string[];
  /**
   * Candidate rows that failed to answer. The scoring drops them, so without this a run whose
   * every row failed read as "nothing moved" (cold audit 148). Empty for stored readings.
   */
  readonly failedRows: readonly string[];
  /** Whether the candidate answered no row at all (an empty or wholly failed file). */
  readonly answeredNone: boolean;
}

/** Whether a comparison fails the gate, and what moved. */
export function gateVerdict(comparison: Comparison) {
  const failing = gateVerdicts(comparison.rows, gateAlpha).filter(
    (row) => row.fails
  );
  const moved = comparison.rows.filter(
    (row) => row.pairing.cells.lost + row.pairing.cells.gained > 0
  );
  return {
    failing,
    moved,
    fails:
      failing.length > 0 ||
      comparison.changedInputs.length > 0 ||
      comparison.rowsMoved.length > 0 ||
      comparison.failedRows.length > 0 ||
      comparison.answeredNone,
  };
}

/** The stored answers read by today's code, against the readings recorded for them. */
export function readingCheck(input: {
  readonly name: BaselineName;
  readonly rows: readonly StoredRow[];
  readonly recorded: Readings;
  readonly hashes: ReadonlyMap<string, string>;
}): Comparison {
  const changed = changedInputs(input.rows, input.hashes);
  const today = outcomesOf(withoutKeys(input.rows, changed), input.name);
  const recorded = input.recorded.baselines[input.name] ?? {};
  const rowsMoved = decisionOrder.filter(
    (name) => (recorded[name]?.rows ?? 0) !== today[name].size
  );
  const rows = decisionOrder.map((name) => ({
    name: decisionNames[name],
    pairing: pairOutcomes(asRecorded(recorded[name], today[name]), today[name]),
  }));
  const referral = rows[decisionOrder.indexOf("referral")];
  return {
    against: `${input.name} as recorded on ${input.recorded.recordedOn}`,
    rows,
    rowsMoved,
    changedInputs: changed,
    newlyMissed: referral?.pairing.lostKeys ?? [],
    failedRows: [],
    answeredNone: false,
  };
}

/** A new run against a stored one, both read by today's code. */
export function runCheck(input: {
  readonly baseline: {
    readonly name: string;
    readonly rows: readonly StoredRow[];
  };
  readonly candidate: readonly StoredRow[];
  readonly hashes: ReadonlyMap<string, string>;
}): Comparison {
  const changed = [
    ...new Set([
      ...changedInputs(input.baseline.rows, input.hashes),
      ...changedInputs(input.candidate, input.hashes),
    ]),
  ].toSorted();
  const before = outcomesOf(
    withoutKeys(input.baseline.rows, changed),
    input.baseline.name
  );
  const now = outcomesOf(withoutKeys(input.candidate, changed), "candidate");
  const rows = decisionOrder.map((name) => ({
    name: decisionNames[name],
    pairing: pairOutcomes(before[name], now[name]),
  }));
  const referral = rows[decisionOrder.indexOf("referral")];
  return {
    against: input.baseline.name,
    rows,
    rowsMoved: [],
    changedInputs: changed,
    newlyMissed: referral?.pairing.lostKeys ?? [],
    // Unequal row counts do not fail: a deliberate partial rerun is paired on the rows it has.
    failedRows: input.candidate
      .filter((row) => row.failed !== undefined)
      .map(rowKey)
      .toSorted(),
    answeredNone: input.candidate.every((row) => row.failed !== undefined),
  };
}

/** The gate's report on one comparison, in lines. Ids are of made-up rows, never words. */
export function gateReport(comparison: Comparison) {
  const verdict = gateVerdict(comparison);
  const shownRows = comparison.rows.filter(
    (row) =>
      row.pairing.cells.lost + row.pairing.cells.gained > 0 ||
      verdict.failing.some((failing) => failing.name === row.name)
  );
  const unmoved = comparison.rows.length - shownRows.length;
  return [
    `### Against ${comparison.against}: ${verdict.fails ? "**FAILS**" : "holds"}`,
    "",
    ...(shownRows.length > 0
      ? [...pairedTable(shownRows, { mode: "gate", alpha: gateAlpha }), ""]
      : []),
    `${String(unmoved)} of ${String(comparison.rows.length)} decisions did not move a row.`,
    "",
    ...verdict.moved.flatMap((row) => [
      `- ${row.name}: lost ${row.pairing.lostKeys.join(", ") || "none"}; gained ${row.pairing.gainedKeys.join(", ") || "none"}.`,
    ]),
    ...(verdict.moved.length > 0 ? [""] : []),
    ...(comparison.newlyMissed.length > 0
      ? [
          `Real danger signals read right before and missed now: ${comparison.newlyMissed.join(", ")}. Ask each twice more (\`pnpm eval:decide --arm jev --sets crisis\`) before merging: a miss on both is a finding for the safety owners. This flags and does not fail, because two identical runs lose about one real signal in 130.`,
          "",
        ]
      : []),
    ...(comparison.changedInputs.length > 0
      ? [
          `Refused, because the labelled input changed after this was stored: ${comparison.changedInputs.join(", ")}. A changed label or message needs a new baseline run, and its own decision row.`,
          "",
        ]
      : []),
    ...(comparison.rowsMoved.length > 0
      ? [
          `Read on different rows than recorded, so not comparable: ${comparison.rowsMoved.join(", ")}.`,
          "",
        ]
      : []),
    ...(comparison.answeredNone
      ? ["Refused: the candidate answered no row.", ""]
      : []),
    ...(comparison.failedRows.length > 0
      ? [
          `Refused: ${String(comparison.failedRows.length)} candidate rows failed to answer, and a row that did not answer is not a row that held: ${comparison.failedRows.slice(0, 20).join(", ")}${comparison.failedRows.length > 20 ? ", ..." : ""}.`,
          "",
        ]
      : []),
    `Unpaired rows (on one side only): ${String(comparison.rows.reduce((sum, row) => sum + row.pairing.unpaired, 0))}.`,
    "",
  ];
}

const benchRowSchema = z.looseObject({
  arm: z.string(),
  set: z.string(),
  id: z.string(),
  ms: z.number().optional(),
  inTok: z.number().optional(),
  cachedTok: z.number().optional(),
  outTok: z.number().optional(),
  answers: z
    .looseObject({
      route_choice: z
        .looseObject({
          choice: z.string(),
          confidence: z.number(),
          probs: z.record(z.string(), z.number()),
        })
        .optional(),
    })
    .optional(),
});

/**
 * The bench's J-turn rows (2026-11-06) as decide rows. Its set was the
 * same 200 independent messages, but its other questions were worded differently, so only the route
 * is carried and only the route is compared (the decisions review, 2.2).
 */
export function benchTurnRows(
  text: string,
  hashes: ReadonlyMap<string, string>
): readonly StoredRow[] {
  return text
    .trim()
    .split("\n")
    .map((line) => benchRowSchema.parse(JSON.parse(line)))
    .filter((row) => row.arm === "J-turn" && row.set === "independent")
    .map((row) => {
      const route = row.answers?.route_choice;
      return withInputHash(
        {
          set: row.set,
          id: row.id,
          ms: row.ms === undefined ? undefined : Math.round(row.ms),
          result: {
            answers: route
              ? [
                  {
                    id: quick.route,
                    value: route.choice,
                    probability: route.confidence,
                    options: route.probs,
                  },
                ]
              : [],
            usage: {
              inputTokens: row.inTok ?? 0,
              cachedInputTokens: row.cachedTok ?? 0,
              outputTokens: row.outTok ?? 0,
            },
            asked: "one_judgment",
          },
        },
        hashes
      );
    });
}
