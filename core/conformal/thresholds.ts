/**
 * The thresholds file the act / ask / hand-off rule reads (`config/decision-thresholds.json`,
 * written by `pnpm eval:conformal --write`; decision SX6). Fix round 1's routing reads it through
 * `parseThresholds`, and anything it cannot read fails closed: no act gate acts (every field is
 * asked), every catch gate fires at any chance, and no chance is remapped.
 */
import { z } from "zod";
import { marketMapsSchema } from "./recalibrate";
import { neverAct } from "./gate";

const measuredSchema = z.object({
  hits: z.number().int().min(0),
  of: z.number().int().min(0),
  rate: z.number().min(0).max(1),
  low: z.number().min(0).max(1),
  high: z.number().min(0).max(1),
});

const gateSchema = z.object({
  kind: z.enum(["catch", "act"]),
  /** The Jev question whose chance this line reads, and the option that is the yes. */
  question: z.string().min(1),
  option: z.string().optional(),
  line: z.number().min(0).max(neverAct),
  alpha: z.number().gt(0).lt(1),
  delta: z.number().gt(0).lt(1),
  certified: z.boolean(),
  /**
   * Whether a turn may read this line. Off where moving production's line is a decision already
   * taken on other evidence (the pause line, QQ4) or a cost only the founders can set: the line is
   * then a measurement beside production's, and production's own line stands.
   */
  enforce: z.boolean(),
  /** Production's line today, and whether these rows certify it at α and δ. */
  production: z.object({ line: z.number(), certified: z.boolean() }).optional(),
  /** On the held-out rows: misses (catch) or wrong acts among acts (act), with exact intervals. */
  measured: measuredSchema,
  /** A per-market line where that market's rows certify one of its own. */
  byMarket: z.record(z.string(), z.number().min(0).max(neverAct)).default({}),
  source: z.string().min(1),
});

const costSchema = z.object({
  costOfWrong: z.number().min(0),
  costOfAsking: z.number().gt(0),
});

export const thresholdsSchema = z.object({
  version: z.literal(1),
  generatedOn: z.string(),
  /** Made-up labelled rows only, and how many. */
  provenance: z.string().min(1),
  rule: z.object({
    askCap: z.number().int().min(0),
    /** Per kind of action: what a wrong act costs against one more question. */
    costs: z.record(z.string(), costSchema),
    /**
     * Always the person's, whatever the chance (section 4 of the research round). Read by nothing
     * yet: the gates read their lines through `lineFor`; this states the research rule for
     * `core/conformal/rule.ts`, which no turn calls.
     */
    alwaysHandOff: z.array(
      z.enum(["pays", "fee_to_book", "irreversible", "crisis"])
    ),
  }),
  gates: z.record(z.string(), gateSchema),
  recalibration: marketMapsSchema,
});
export type DecisionThresholds = z.infer<typeof thresholdsSchema>;

/** What a turn uses when the file cannot be read: nothing acts on its own, every catch fires. */
export function failClosed(): DecisionThresholds {
  return {
    version: 1,
    generatedOn: "fail-closed",
    provenance: "none: the thresholds file could not be read",
    rule: {
      askCap: 2,
      costs: { default: { costOfWrong: 20, costOfAsking: 1 } },
      alwaysHandOff: ["pays", "fee_to_book", "irreversible", "crisis"],
    },
    gates: {},
    recalibration: {},
  };
}

/**
 * The file as a turn reads it, from the schema's own parse at the boundary
 * (`thresholdsSchema.safeParse(file)`): the parsed file, or the fail-closed one with what was wrong.
 */
export function thresholdsFrom(
  parsed: ReturnType<typeof thresholdsSchema.safeParse>
):
  | { readonly ok: true; readonly value: DecisionThresholds }
  | {
      readonly ok: false;
      readonly value: DecisionThresholds;
      readonly issues: readonly string[];
    } {
  if (parsed.success) return { ok: true, value: parsed.data };
  return {
    ok: false,
    value: failClosed(),
    issues: parsed.error.issues.map(
      (issue) => `${issue.path.join(".")}: ${issue.message}`
    ),
  };
}

/**
 * A gate's line for a market: its own where certified, else the pooled one. `keys` is the market,
 * or the market then the turn's language as `lang:<code>`, the same keys the file is written
 * under (`calibrationKeys`): the first with a line of its own wins (decision A2B9). The file only
 * ever tightens what production already reads (`current`): a catch gate takes the lower line (more
 * catches), an act gate the higher (fewer acts). A gate that is missing or not certified leaves
 * `current` alone, and with no `current` it fails closed: an act gate never acts, a catch gate
 * fires at any chance.
 */
export function lineFor(
  thresholds: DecisionThresholds,
  gate: string,
  kind: "catch" | "act",
  keys: string | readonly string[],
  current?: number
) {
  const entry = thresholds.gates[gate];
  const closed = kind === "act" ? neverAct : 0;
  if (!entry || entry.kind !== kind || !entry.certified || !entry.enforce) {
    return current ?? closed;
  }
  const line =
    [keys]
      .flat()
      .map((key) => entry.byMarket[key])
      .find((value) => value !== undefined) ?? entry.line;
  if (current === undefined) return line;
  return kind === "catch" ? Math.min(current, line) : Math.max(current, line);
}
