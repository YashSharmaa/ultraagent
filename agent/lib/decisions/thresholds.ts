/**
 * The one reader of the conformal thresholds file (`config/decision-thresholds.json`, written by
 * `pnpm eval:conformal --write`; ST item 2, decisions SX5, SX6 and WVR5 to WVR7). Parsed once at
 * the boundary; a file that does not parse is the fail-closed one (no act gate acts, every catch
 * fires at any chance, no chance is remapped), and its issues are named here.
 *
 * Three readers use it, each only ever towards more caution than production's own line:
 * - the safety reads on Jev (`crisis_refer`, `age_minor`): a certified line lower than production's
 *   lowers it; a higher one leaves production's (`lineFor` with `current`);
 * - the act / ask / hand-off rule (`core/turn/act-ask.ts`): its costs and question cap, and per
 *   field the certified line on Jev's stated chance and the market's recalibrated chance;
 * - the commit gate's confirmed line (`confirmedLineFor`, browser-agent/lib/commit.ts).
 */
import thresholdsFile from "@config/decision-thresholds.json";
import {
  lineFor,
  thresholdsFrom,
  thresholdsSchema,
} from "@core/conformal/thresholds";
import type { DecisionThresholds } from "@core/conformal/thresholds";
import { recalibrated } from "@core/conformal/recalibrate";
import type { ActAskThresholds } from "@core/turn/act-ask";
import { confirmationThresholds, quickThresholds } from "@core/turn/questions";
import type { DangerChoice } from "@core/turn/triage";

export const decisionThresholds = thresholdsFrom(
  thresholdsSchema.safeParse(thresholdsFile)
);

/** The keys a chance is recalibrated under: the market first, then the turn's language if known. */
function calibrationKeys(market: string, language?: string) {
  return language === undefined ? [market] : [market, `lang:${language}`];
}

/**
 * Jev's safety lines for a market: production's own, lowered where the file certifies a lower one
 * for it. `crisis_pause` is written `enforce: false` and never read (QQ4 stands).
 */
export function safetyLinesFor(
  market: string,
  file: DecisionThresholds = decisionThresholds.value,
  /** The turn's language where it is known, for a line the file certifies for it (A2B9). */
  language?: string
): Pick<DangerChoice, "referFrom" | "ageHintFrom"> {
  const keys = calibrationKeys(market, language);
  return {
    referFrom: lineFor(
      file,
      "crisis_refer",
      "catch",
      keys,
      quickThresholds.referFrom
    ),
    ageHintFrom: lineFor(
      file,
      "age_minor",
      "catch",
      keys,
      quickThresholds.ageHintFrom
    ),
  };
}

/**
 * The commit gate's confirmed line for a market: production's own (`confirmedFrom`), raised where
 * the file certifies a higher one, never lowered (an act gate takes the higher line).
 */
export function confirmedLineFor(
  market: string,
  file: DecisionThresholds = decisionThresholds.value,
  language?: string
) {
  return lineFor(
    file,
    "commit_confirmed",
    "act",
    calibrationKeys(market, language),
    confirmationThresholds.confirmedFrom
  );
}

/**
 * The act / ask / hand-off rule's costs for a kind of action, from the file: what a wrong act costs
 * against one more question, the same for every weight the rule prices (the file prices a wrong act
 * per kind of action), and the question cap. The kind falls back to `default`.
 */
export function actAskThresholdsFor(
  kind: string,
  file: DecisionThresholds = decisionThresholds.value
): ActAskThresholds {
  const costs = file.rule.costs[kind] ??
    file.rule.costs.default ?? {
      costOfWrong: 20,
      costOfAsking: 1,
    };
  return {
    askCost: costs.costOfAsking,
    wrongCost: {
      light: costs.costOfWrong,
      reversible: costs.costOfWrong,
      lasting: costs.costOfWrong,
    },
    questionsAtMost: file.rule.askCap,
  };
}

/**
 * One field's reading as the rule takes it: the certified line on Jev's stated chance (above 1
 * where nothing is certified, so it never acts), and the chance recalibrated for the market.
 */
export function fieldReadingFor(input: {
  readonly field: string;
  readonly market: string;
  readonly language?: string | undefined;
  /** Jev's own chance that the value is right; undefined when no reading came back. */
  readonly chance: number | undefined;
  readonly file?: DecisionThresholds | undefined;
}) {
  const file = input.file ?? decisionThresholds.value;
  const line = lineFor(
    file,
    `field_${input.field}`,
    "act",
    calibrationKeys(input.market, input.language)
  );
  if (input.chance === undefined || !Number.isFinite(input.chance)) {
    return { line, statedChance: undefined, rightChance: undefined };
  }
  const gate = file.gates[`field_${input.field}`];
  return {
    line,
    statedChance: input.chance,
    rightChance: recalibrated(
      file.recalibration,
      calibrationKeys(input.market, input.language),
      gate?.question ?? `field_${input.field}_right`,
      input.chance
    ),
  };
}
