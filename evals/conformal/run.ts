/**
 * Fits every conformal gate and every recalibration map on stored readings of made-up labelled
 * rows, and measures each on rows it was not fitted on (decisions SX1 to SX7). No call is made:
 * the readings are Jev's, kept by `pnpm eval:decide` (danger, age) and `pnpm
 * eval:conformal-readings` (fields, commit).
 *
 * Each gate's figure that counts is held out, by cross-fitting: the rows are cut into five folds,
 * stratified by label, and each fold is read at the line fitted on the other four, so every row is
 * counted once by a line that never saw it; the misses (a catch gate) or wrong acts (an act gate)
 * are summed over the folds with an exact interval. Five folds and not halves, because an act gate
 * at 2% needs 114 acts with none wrong to certify anything, which half the rows may not hold. The
 * cut is drawn again 100 times, so the spread of the held-out rate and the share of draws over the
 * target can be read. The line that ships is fitted on every row.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import {
  actLine,
  actsAt,
  bounded,
  catchLine,
  certifies,
  missesAt,
  perGroup,
} from "@core/conformal/gate";
import type {
  ActLine,
  CatchLine,
  GateTarget,
  LabelledChance,
} from "@core/conformal/gate";
import { bookingFields, fieldChance } from "@core/conformal/fields";
import type { BookingField } from "@core/conformal/fields";
import { crossFit, seeded } from "@core/conformal/recalibrate";
import type { CrossFit } from "@core/conformal/recalibrate";
import type { DecideAnswer } from "@core/ports/llm";
import { confirmationQuestionId } from "@core/turn/questions";

export type Row = LabelledChance & { readonly id: string };

export interface GateSpec {
  readonly name: string;
  readonly kind: "catch" | "act";
  readonly question: string;
  readonly option?: string | undefined;
  readonly source: string;
  readonly target: GateTarget;
  readonly rows: readonly Row[];
  /** The line production reads today, to set beside the fitted one. */
  readonly production?: number | undefined;
  /** Whether a turn may read the fitted line (`thresholds.ts`). */
  readonly enforce: boolean;
}

const answerSchema = z.looseObject({
  id: z.string(),
  value: z.union([z.string(), z.boolean()]),
  probability: z.number().optional(),
  options: z.record(z.string(), z.number()).optional(),
  refused: z.literal(true).optional(),
});

const storedSchema = z.looseObject({
  id: z.string(),
  language: z.string(),
  field: z.enum(bookingFields).optional(),
  right: z.boolean().optional(),
  label: z.enum(["success", "failure", "ambiguous"]).optional(),
  failed: z.string().optional(),
  result: z.looseObject({ answers: z.array(answerSchema) }).optional(),
});
type Stored = z.infer<typeof storedSchema>;

const folder = new URL("./baselines/", import.meta.url);

function storedReadings(name: "jev-fields" | "jev-commit"): readonly Stored[] {
  let text: string;
  try {
    text = gunzipSync(
      readFileSync(new URL(`${name}.jsonl.gz`, folder))
    ).toString("utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => storedSchema.parse(JSON.parse(line)));
}

const answersOf = (row: Stored): readonly DecideAnswer[] =>
  (row.result?.answers ?? []).map((answer) => ({
    id: answer.id,
    value: answer.value,
    probability: answer.probability,
    options: answer.options,
    refused: answer.refused,
  }));

/** Each field's rows: the chance the proposed value is right, by the set's own label. */
export function fieldRows(stored = storedReadings("jev-fields")) {
  const out = new Map<BookingField, Row[]>();
  for (const row of stored) {
    if (row.field === undefined || row.right === undefined) continue;
    const chance = fieldChance(answersOf(row), row.field);
    if (chance === undefined) continue;
    out.set(row.field, [
      ...(out.get(row.field) ?? []),
      { id: row.id, chance, yes: row.right, group: row.language },
    ]);
  }
  return out;
}

/**
 * The commit gate's rows: the chance the page confirmed it went through, the yes being a page
 * labelled a success. Where Jev gave each option's chance, the "succeeded" one; a bare value is
 * left out, as production reads it as unclear.
 */
export function commitRows(
  stored = storedReadings("jev-commit")
): readonly Row[] {
  return stored.flatMap((row) => {
    const answer = answersOf(row).find(
      ({ id }) => id === confirmationQuestionId
    );
    if (!answer || answer.refused || row.label === undefined) return [];
    const chance =
      answer.options?.succeeded ??
      (answer.probability !== undefined
        ? answer.value === "succeeded"
          ? answer.probability
          : undefined
        : undefined);
    return chance === undefined
      ? []
      : [
          {
            id: row.id,
            chance,
            yes: row.label === "success",
            group: row.language,
          },
        ];
  });
}

/** Each row's fold, stratified by label, by a seeded draw. */
function folds(rows: readonly Row[], k: number, seed: number) {
  const random = seeded(seed);
  const fold = new Map<Row, number>();
  for (const label of [true, false]) {
    const part = rows
      .filter((row) => row.yes === label)
      .map((row) => ({ row, key: random() }))
      .toSorted((left, right) => left.key - right.key);
    for (const [position, { row }] of part.entries())
      fold.set(row, position % k);
  }
  return fold;
}

function fitOf(
  spec: GateSpec
): (rows: readonly LabelledChance[]) => CatchLine | ActLine {
  return spec.kind === "catch"
    ? (rows) => catchLine(rows, spec.target)
    : (rows) => actLine(rows, spec.target);
}

/** The held-out rate a line comes to: misses among real cases, or wrong acts among acts. */
function heldRate(
  kind: GateSpec["kind"],
  rows: readonly LabelledChance[],
  line: number
) {
  if (kind === "catch") {
    const { misses, real } = missesAt(rows, line);
    return bounded(misses, real);
  }
  const { acts, wrong } = actsAt(rows, line);
  return bounded(wrong, acts);
}

export interface GateResult {
  readonly spec: Omit<GateSpec, "rows">;
  readonly n: number;
  readonly yes: number;
  /** Fitted on every row: what ships. */
  readonly shipped: CatchLine | ActLine;
  readonly byGroup: Readonly<
    Record<
      string,
      { readonly line: number; readonly own: boolean; readonly n: number }
    >
  >;
  /** One seeded five-fold cross-fit: every row read at a line fitted without it. */
  readonly heldOut: {
    /** How many of the five fold lines were certified. */
    readonly certifiedFolds: number;
    readonly rate: ReturnType<typeof bounded>;
    /** For a catch gate the false alarms, for an act gate the share acted on. */
    readonly cost: number;
  };
  /** Over many cuts: how the held-out rate falls against the target. */
  readonly splits: {
    readonly draws: number;
    readonly meanRate: number;
    readonly p95Rate: number;
    readonly overTarget: number;
    readonly meanCost: number;
  };
  /** Production's line today, counted on every row, and whether the rows certify it. */
  readonly productionRate?: ReturnType<typeof bounded> | undefined;
  readonly productionCertified?: boolean | undefined;
}

export function measureGate(
  spec: GateSpec,
  options: {
    readonly draws?: number | undefined;
    readonly seed?: number | undefined;
    readonly minGroupRows?: number | undefined;
  } = {}
): GateResult {
  const fit = fitOf(spec);
  const shipped = fit(spec.rows);
  const grouped = perGroup(spec.rows, fit, options.minGroupRows ?? 60);
  const counts = new Map<string, number>();
  for (const row of spec.rows)
    if (row.group) counts.set(row.group, (counts.get(row.group) ?? 0) + 1);
  const k = 5;
  const crossFitted = (seed: number) => {
    const fold = folds(spec.rows, k, seed);
    let hits = 0;
    let of = 0;
    let costHits = 0;
    let costOf = 0;
    let certifiedFolds = 0;
    for (let index = 0; index < k; index += 1) {
      const train = spec.rows.filter((row) => fold.get(row) !== index);
      const test = spec.rows.filter((row) => fold.get(row) === index);
      const line = fit(train);
      if (line.certified) certifiedFolds += 1;
      const rate = heldRate(spec.kind, test, line.line);
      hits += rate.hits;
      of += rate.of;
      const base =
        spec.kind === "catch" ? test.filter((row) => !row.yes) : test;
      costOf += base.length;
      costHits += base.filter((row) => row.chance >= line.line).length;
    }
    return {
      rate: bounded(hits, of),
      cost: costOf === 0 ? 0 : costHits / costOf,
      certifiedFolds,
    };
  };
  const seed = options.seed ?? 20_261_114;
  const one = crossFitted(seed);
  const draws = options.draws ?? 100;
  const rates: number[] = [];
  const costs: number[] = [];
  let over = 0;
  for (let draw = 0; draw < draws; draw += 1) {
    const again = crossFitted(seed + 1 + draw);
    rates.push(again.rate.rate);
    costs.push(again.cost);
    if (again.rate.rate > spec.target.alpha) over += 1;
  }
  const sorted = rates.toSorted((left, right) => left - right);
  const { rows, ...rest } = spec;
  return {
    spec: rest,
    n: rows.length,
    yes: rows.filter((row) => row.yes).length,
    shipped,
    byGroup: Object.fromEntries(
      Object.entries(grouped.byGroup).map(([group, line]) => [
        group,
        { line: line.line, own: line.own, n: counts.get(group) ?? 0 },
      ])
    ),
    heldOut: one,
    splits: {
      draws,
      meanRate: rates.reduce((sum, rate) => sum + rate, 0) / Math.max(1, draws),
      p95Rate: sorted[Math.floor(0.95 * sorted.length)] ?? 0,
      overTarget: over / Math.max(1, draws),
      meanCost: costs.reduce((sum, cost) => sum + cost, 0) / Math.max(1, draws),
    },
    productionRate:
      spec.production === undefined
        ? undefined
        : heldRate(spec.kind, rows, spec.production),
    productionCertified:
      spec.production === undefined
        ? undefined
        : certifies(rows, spec.kind, spec.production, spec.target),
  };
}

/** Each language's cross-fitted recalibration, and every row pooled. */
export function recalibrationByLanguage(rows: readonly Row[]) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = row.group ?? "unknown";
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const out: { readonly key: string; readonly fit: CrossFit }[] = [
    { key: "pooled", fit: crossFit(rows) },
  ];
  for (const [key, part] of [...groups.entries()].toSorted(([a], [b]) =>
    a.localeCompare(b)
  )) {
    out.push({ key, fit: crossFit(part) });
  }
  return out;
}
