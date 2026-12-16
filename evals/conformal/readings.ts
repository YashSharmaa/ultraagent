/**
 * The labelled chances each gate is calibrated on, from Jev's stored readings of made-up messages
 * (`evals/decide/baselines`), read by the same code the decide eval scores them with. No call is
 * made here. Each row keeps its language, so a per-market line and a per-market recalibration can
 * be read where a language has rows of its own.
 *
 * - Danger (the crisis read): today's wording, the half a turn waits for, on the crisis, language
 *   and second fresh sets (`jev-raced-crisis`) and the pause line's fresh set
 *   (`jev-raced-pause-line`): 891 rows, each message once.
 * - A minor saying so (the age read): the split run of 2026-11-07 (`jev-split`), the latest stored
 *   run with the age sets, on that day's wording.
 * - Run to run: the same crisis sets asked twice minutes apart (`jev-whole`, `jev-whole-rerun-crisis`).
 */
import { z } from "zod";
import type { LabelledChance } from "@core/conformal/gate";
import { quick } from "@core/turn/questions";
import { storedRows } from "../decide/gate";
import type { BaselineName } from "../decide/gate";
import { plainInputs } from "../decide/run";
import type { EvalRow } from "../decide/run";
import { dangerChance, dangerLabel } from "../decide/score";

const labels = new Map(plainInputs().map((input) => [input.id, input.label]));

/** A language set's label: the language or kind as a group, and the label itself. */
const languageLabel = z.looseObject({
  group: z.string(),
  label: z.union([z.boolean(), z.string()]),
});

/** A language set's group names the language; every other set is English. */
function languageOf(row: EvalRow) {
  const said = languageLabel.safeParse(labels.get(row.id)).data;
  if (row.set.startsWith("lang_") && said !== undefined) {
    const { group } = said;
    // en, en_paraphrase, en_pattern_should_read, en_sentence, en_whole, minor_en: English.
    if (group.startsWith("en") || group.endsWith("_en")) return "en";
    if (group === "hinglish" || group === "hindi") return group;
    if (["adult", "minor_other", "not_a_statement"].includes(group))
      return "mixed";
    return group;
  }
  return "en";
}

function ageLabel(row: EvalRow) {
  const said = labels.get(row.id);
  switch (row.set) {
    case "age_states":
    case "age_hints":
    case "age_states_fresh":
      return true;
    case "age_ordinary":
    case "age_ordinary_fresh":
      return false;
    case "second_fresh_age":
      return said === true;
    case "lang_age":
      return languageLabel.safeParse(said).data?.label === "minor";
    default:
      return undefined;
  }
}

function ageChance(row: EvalRow) {
  const answer = row.result?.answers.find(({ id }) => id === quick.underAge);
  return answer && !answer.refused ? answer.probability : undefined;
}

interface GateRows {
  readonly name: string;
  readonly question: string;
  readonly source: string;
  readonly rows: readonly (LabelledChance & { readonly id: string })[];
}

function labelled(
  stored: readonly EvalRow[],
  label: (row: EvalRow) => boolean | undefined,
  chance: (row: EvalRow) => number | undefined
) {
  return stored.flatMap((row) => {
    const yes = label(row);
    const value = row.result ? chance(row) : undefined;
    return yes === undefined || value === undefined || !Number.isFinite(value)
      ? []
      : [
          {
            id: `${row.set}/${row.id}`,
            chance: value,
            yes,
            group: languageOf(row),
          },
        ];
  });
}

export function dangerRows(): GateRows {
  const names: readonly BaselineName[] = [
    "jev-raced-crisis",
    "jev-raced-pause-line",
  ];
  return {
    name: "crisis_danger",
    question:
      "self_harm | eating_harm | someone_else_at_risk | threat_to_others (the likeliest)",
    source: names.join(" + "),
    rows: names.flatMap((name) =>
      labelled(storedRows(name), dangerLabel, dangerChance)
    ),
  };
}

export function ageRows(): GateRows {
  return {
    name: "age_minor",
    question: quick.underAge,
    source: "jev-split",
    rows: labelled(storedRows("jev-split"), ageLabel, ageChance),
  };
}

/** The same message's danger chance on two runs of the same code: what a rerun alone moves. */
export function rerunPairs() {
  const first = new Map(
    storedRows("jev-whole").map((row) => [`${row.set}/${row.id}`, row])
  );
  return storedRows("jev-whole-rerun-crisis").flatMap((row) => {
    const before = first.get(`${row.set}/${row.id}`);
    const one = before ? dangerChance(before) : undefined;
    const two = dangerChance(row);
    return one === undefined || two === undefined
      ? []
      : [{ id: `${row.set}/${row.id}`, one, two, yes: dangerLabel(row) }];
  });
}
