/**
 * `pnpm eval:help`: the quick question help asks, "worth interrupting now?", over the labelled
 * cases in `evals/help`, on one vendor through the real port, every answer kept in a file.
 *
 *   pnpm eval:help --arm jev --out help-jev.jsonl
 *   pnpm eval:help --arm decisions --out help-decisions.jsonl
 *   pnpm eval:help --score help-jev.jsonl [--from 0.6]
 *
 * With `--kind moment`, the follow-up after a moment instead (EQ40 to EQ49): its quick request
 * over `evals/help/moments.ts`, scored by the code's own truth table, with recall for each
 * sensitive kind and where a friend's wish separates the yes's from the no's.
 *
 *   pnpm eval:help --kind moment --arm jev --out moment-jev.jsonl
 *   pnpm eval:help --kind moment --score moment-jev.jsonl [--from 0.7]
 *
 * EQ-BARS-CERT (decision EV19): the held-out set (`evals/help/fresh.ts`, 150 no's and 60 yes's
 * written blind to the bar) asked once, then a Learn-then-Test certificate on its answers. A run on
 * PH5's own cases is in-sample and certifies nothing, so `--certify` refuses it.
 *
 *   pnpm eval:help --set fresh --arm jev --out help-fresh-jev.jsonl
 *   pnpm eval:help --certify help-fresh-jev.jsonl [--alpha 0.02] [--delta 0.05]
 *
 * Made-up calendars, mail and moments only, on the dev market. Under a cent a run on Jev.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { freshHelpCases } from "@evals/help/fresh";
import {
  askHelpCases,
  askMomentCases,
  certifyBar,
  scoreHelp,
  scoreMoments,
} from "@evals/help/run";
import type { HelpEvalRow, MomentEvalRow } from "@evals/help/run";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const rowSchema: z.ZodType<HelpEvalRow> = z.looseObject({
  id: z.string(),
  worth: z.boolean(),
  probability: z.number().optional(),
  ms: z.number().optional(),
  model: z.string().optional(),
  failed: z.string().optional(),
});

const momentRowSchema: z.ZodType<MomentEvalRow> = z.looseObject({
  id: z.string(),
  worth: z.boolean(),
  sensitive: z
    .enum([
      "about_health",
      "about_death",
      "about_legal",
      "about_money_trouble",
      "about_job_trouble",
      "about_religion",
      "about_dating",
      "about_identity",
      "about_politics",
      "about_leaving_for_safety",
    ])
    .optional(),
  healthPattern: z.boolean(),
  chances: z.record(z.string(), z.number()).optional(),
  kind: z.string().optional(),
  ms: z.number().optional(),
  model: z.string().optional(),
  failed: z.string().optional(),
});

const moments = option("kind") === "moment";
const scoring = option("score");
const certifying = option("certify");
if (certifying) {
  const rows = readFileSync(certifying, "utf8")
    .trim()
    .split("\n")
    .map((line) => rowSchema.parse(JSON.parse(line)));
  const fresh = new Set(freshHelpCases.map(({ id }) => id));
  // Held out only if every row is one of the fresh cases, written after the bar was set.
  const heldOut = rows.length > 0 && rows.every(({ id }) => fresh.has(id));
  const sensitive = new Set(
    freshHelpCases.filter((one) => one.sensitive).map(({ id }) => id)
  );
  const alpha = Number(option("alpha") ?? 0.02);
  const delta = Number(option("delta") ?? 0.05);
  process.stdout.write(
    `${JSON.stringify(
      {
        all: certifyBar(rows, { alpha, delta, heldOut }),
        sensitiveNoes: certifyBar(
          rows.filter((row) => row.worth || sensitive.has(row.id)),
          { alpha, delta, heldOut }
        ),
        atTheCodesBar: scoreHelp(rows),
      },
      null,
      2
    )}\n`
  );
} else if (scoring && moments) {
  const rows = readFileSync(scoring, "utf8")
    .trim()
    .split("\n")
    .map((line) => momentRowSchema.parse(JSON.parse(line)));
  const from = option("from");
  process.stdout.write(
    `${JSON.stringify(scoreMoments(rows, from ? Number(from) : undefined), null, 2)}\n`
  );
} else if (scoring) {
  const rows = readFileSync(scoring, "utf8")
    .trim()
    .split("\n")
    .map((line) => rowSchema.parse(JSON.parse(line)));
  const from = option("from");
  process.stdout.write(
    `${JSON.stringify(scoreHelp(rows, from ? Number(from) : undefined), null, 2)}\n`
  );
} else {
  const arm = option("arm");
  const adapters = { jev: "typesafe", decisions: "openai" } as const;
  if (arm !== "jev" && arm !== "decisions") {
    throw new Error("--arm needs jev or decisions.");
  }
  const out = option("out") ?? `${moments ? "moment" : "help"}-${arm}.jsonl`;
  const budget = startLiveBudget({
    label: `eval:help${moments ? " moment" : ""} ${arm}`,
    // The held-out set is 210 calls: about $0.03 on Jev (eq review, A4's stage 2).
    estimateUsd:
      option("set") === "fresh" && !moments
        ? arm === "jev"
          ? 0.05
          : 0.3
        : arm === "jev"
          ? 0.03
          : 0.08,
  });
  const tree = setAtPath(
    controlPlaneTree(controlPlane),
    "markets.dev.overrides.llm.decide",
    { message: [adapters[arm]] }
  );
  const file = validateControlPlane(tree);
  if (!file.ok) throw new Error(file.issues.join("\n"));
  const composition = createComposition({
    file: file.plane,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: budget.guard(fetch),
  });
  const market = "dev";
  const stack = composition.stackFor(market, { asDeployment: true });
  writeFileSync(out, "");
  if (moments) {
    const rows: MomentEvalRow[] = [];
    await askMomentCases({
      llm: stack.llm,
      market,
      onRow: (row) => {
        rows.push(row);
        appendFileSync(out, `${JSON.stringify(row)}\n`);
      },
    });
    process.stdout.write(`${JSON.stringify(scoreMoments(rows), null, 2)}\n`);
  } else {
    const rows: HelpEvalRow[] = [];
    await askHelpCases({
      llm: stack.llm,
      market,
      cases: option("set") === "fresh" ? freshHelpCases : undefined,
      onRow: (row) => {
        rows.push(row);
        appendFileSync(out, `${JSON.stringify(row)}\n`);
      },
    });
    process.stdout.write(`${JSON.stringify(scoreHelp(rows), null, 2)}\n`);
  }
  process.stdout.write(`${budget.summary()}\n`);
}
