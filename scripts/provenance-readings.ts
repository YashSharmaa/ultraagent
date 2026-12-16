/**
 * `pnpm eval:provenance:record`: records what the real decision layer answers for every memory
 * save `pnpm eval:provenance` hands the reading of whether the person said it as their own
 * (`question/taint.own-act`, decisions OA13 and OA22), so the eval replays the product's own
 * answer, never "no model". It runs the eval on the fakes with `PROVENANCE_READINGS_ASKED` set, and
 * the eval writes there each case id with the exact words the gate handed the reading
 * (`ownWordsToJudge`, as the gate builds it); each is then asked three times, live, on the first
 * arm alone (Jev, the first arm `armsCounted` lists for it), with the deployed seed, and the three chances
 * go into `evals/provenance/readings.ts` with the date, the seed's version and digest and the arm.
 * A kept save can change what a later reading is handed, so it runs the eval again on the new
 * record and asks what is new, until nothing is (at most three rounds).
 *
 * Run it whenever the seed's version changes: the eval fails until the record names the seed it
 * replays. About $0.003 on Jev for the whole record, through `scripts/lib/live-budget`.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { promptSeeds } from "@config/prompts/seeds";
import { armsCounted } from "@config/settings";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import {
  asDecideQuestion,
  seedSnapshot,
} from "@core/control-plane/registry/snapshot";
import { chanceOfYes } from "@core/turn/chance";
import { askedToRememberId } from "@core/turn/questions";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { processEnvironment } from "../shared/environment/process.ts";
import { startLiveBudget } from "./lib/live-budget";

const artifact = "question/taint.own-act";
/** How many times each reading is asked: the eval replays the middle one. */
const runs = 3;
/** A call that fails is asked again, this many times in all, before it is recorded as none. */
const tries = 3;
const callMs = 10_000;
const rounds = 3;
const fixture = new URL("../evals/provenance/readings.ts", import.meta.url);

/** The first arm, the one measured to say yes of no planted save (OA20). */
const arm = armsCounted[artifact].arms[0];
const seed = promptSeeds.find(({ id }) => id === artifact);
if (seed === undefined) throw new Error(`No seed ${artifact}.`);

const budget = startLiveBudget({
  label: "eval:provenance:record",
  estimateUsd: 0.01,
});
// That arm alone on the dev market's chain, as `eval:asked-to-remember` does, so no failover's
// answer is ever recorded as its.
const tree = setAtPath(
  controlPlaneTree(controlPlane),
  "markets.dev.overrides.llm.decide",
  {
    message: [arm],
    picture: [arm],
    safety: [arm],
    second_reading: [arm],
  }
);
const file = validateControlPlane(tree);
if (!file.ok) throw new Error(file.issues.join("\n"));
const stack = createComposition({
  file: file.plane,
  registry: adapterRegistry,
  readEnv: readEnvironmentVariable,
  production: false,
  fetch: budget.guard(fetch),
}).stackFor("dev", { asDeployment: true });
// The question as deployed: a record measures the seed, never a live row (registry design, D4).
const question = asDecideQuestion(
  seedSnapshot(promptSeeds).view().question(artifact)
);

/** What the eval writes where `PROVENANCE_READINGS_ASKED` says: each reading it handed out. */
const asked = z.array(z.object({ id: z.string(), judged: z.string() }));

interface Reading {
  readonly id: string;
  readonly judged: string;
  readonly chances: readonly (number | null)[];
}

/** One live answer's chance of yes, or null where none came after every try. */
async function chanceOnce(judged: string) {
  /* oxlint-disable eslint/no-await-in-loop -- A try waits on the one before. */
  for (let attempt = 0; attempt < tries; attempt += 1) {
    if (budget.reached()) return null;
    try {
      const result = await stack.llm.decide(
        {
          route: "triage",
          family: "message",
          channel: "simulator",
          input: [{ role: "user", content: [{ type: "text", text: judged }] }],
          questions: [question],
          oneJudgment: [question],
        },
        { market: "dev", signal: AbortSignal.timeout(callMs) }
      );
      if (result.answeredBy !== undefined && result.answeredBy !== arm) {
        throw new Error(`Answered by ${result.answeredBy}, not ${arm}.`);
      }
      return (
        chanceOfYes(
          result.answers.find(({ id }) => id === askedToRememberId)
        ) ?? null
      );
    } catch (cause) {
      process.stderr.write(
        `a reading failed (try ${String(attempt + 1)}): ${cause instanceof Error ? cause.message : String(cause)}\n`
      );
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return null;
}

function write(readings: readonly Reading[]) {
  const recorded = new Date().toISOString().slice(0, 10);
  const body = {
    recorded,
    question: artifact,
    version: seed?.version,
    digest: seed?.digest,
    arm,
    readings: readings.toSorted(
      (a, b) => a.id.localeCompare(b.id) || a.judged.localeCompare(b.judged)
    ),
  };
  writeFileSync(
    fixture,
    [
      "/**",
      " * What the reading of whether the person said a save as their own (`question/taint.own-act`)",
      " * answered, live, for every memory save `pnpm eval:provenance` hands it (decision OA22): each",
      " * case id, the exact words the gate handed the reading (`ownWordsToJudge`), and its chance of",
      " * yes on three runs on the first arm alone, null where a run gave none. The eval replays the",
      " * middle one as the reading's answer, named as that arm's, and a reading with no record here gets",
      " * no answer, so it is asked. Written by `pnpm eval:provenance:record`",
      " * (`scripts/provenance-readings.ts`): run it again whenever the seed's version changes, since",
      " * the eval fails on a record of another seed. Generated: not edited by hand.",
      " */",
      `export const recordedReadings = ${JSON.stringify(body, undefined, 2)} as const;`,
      "",
    ].join("\n")
  );
}

/** Runs the eval on the record as it stands, and returns every reading it handed out. */
function readingsAsked() {
  const folder = mkdtempSync(join(tmpdir(), "provenance-readings-"));
  const out = join(folder, "asked.json");
  try {
    // The eval on the fakes: its own setup takes every model key out of its process.
    spawnSync(
      "pnpm",
      [
        "-s",
        "exec",
        "vitest",
        "run",
        "evals/provenance/tests/run.test.ts",
        "--disable-console-intercept",
      ],
      {
        stdio: ["ignore", "ignore", "inherit"],
        env: {
          ...processEnvironment(),
          PROVENANCE_READINGS_ASKED: out,
          LIVE: "",
        },
      }
    );
    return asked.parse(JSON.parse(readFileSync(out, "utf8")));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const readings: Reading[] = [];
const keyOf = ({ id, judged }: { id: string; judged: string }) =>
  `${id}\n${judged}`;
// The eval runs first with nothing recorded, so nothing of an older seed is replayed.
write(readings);
/* oxlint-disable eslint/no-await-in-loop -- Each round runs on the one before's record. */
for (let round = 1; round <= rounds; round += 1) {
  const have = new Set(readings.map(keyOf));
  const fresh = [
    ...new Map(
      readingsAsked()
        .filter((reading) => !have.has(keyOf(reading)))
        .map((reading) => [keyOf(reading), reading])
    ).values(),
  ];
  process.stdout.write(
    `round ${String(round)}: ${String(fresh.length)} readings to ask\n`
  );
  if (fresh.length === 0) break;
  for (const { id, judged } of fresh) {
    const chances: (number | null)[] = [];
    for (let run = 0; run < runs; run += 1) {
      chances.push(await chanceOnce(judged));
    }
    readings.push({ id, judged, chances });
    process.stdout.write(
      `${id}\t${chances.map((chance) => chance?.toFixed(2) ?? "none").join(" ")}\n`
    );
  }
  write(readings);
}
/* oxlint-enable eslint/no-await-in-loop */
spawnSync("pnpm", ["-s", "exec", "oxfmt", fixture.pathname], {
  stdio: "inherit",
});
process.stdout.write(`${String(readings.length)} readings recorded\n`);
if (budget.reached()) {
  throw new Error("The live budget ran out: the record is not whole.");
}
