/**
 * The rest of the product on the real stack, run from `pnpm test:e2e-sim`. Each workstream has
 * its own real-stack script, with a built server, its own throwaway Postgres and fakes in each
 * vendor's wire format. This runs the scenarios the stage has to show, from those scripts, one
 * script at a time on the build the simulator just made, and reads what each one said.
 *
 * Where a scenario answers one of the acceptance tests (`scripts/lib/acceptance-keys.ts`), it names
 * the test, so the report can list our result on each.
 */
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

interface Wanted {
  /** The name this stage's brief gives it. */
  readonly name: string;
  /** Which of the acceptance tests it answers, if one does. */
  readonly acceptance?: string;
  /** Scenario names in the script's own output that must all have run and passed. */
  readonly needs: readonly string[];
}

interface Run {
  readonly label: string;
  readonly script: string;
  readonly args: readonly string[];
  /** How it takes the first of its ports, for a simulator run moved with `--port-base`. */
  readonly ports: (base: number) => readonly string[];
  /** Real models: what one run may cost, which the script's own live budget enforces. */
  readonly live?: boolean;
  readonly wanted: readonly Wanted[];
  /** Read the scores a scored run prints, as `  test N: found/of in ms`. */
  readonly scored?: boolean;
}

export interface StackResult {
  readonly name: string;
  readonly passed: boolean;
  /** Not run, on request (`--skip-live`): neither a pass nor a fail (cold audit 352). */
  readonly skipped?: true;
  readonly notes: readonly string[];
  readonly acceptance?: Wanted["acceptance"];
  readonly ours: string;
}

/** The rows of a live script that `--skip-live` left out: not run, so not passed. */
export function notRunOnRequest(
  wanted: readonly Wanted[]
): readonly StackResult[] {
  return wanted.map((each) => ({
    name: each.name,
    passed: false,
    skipped: true,
    notes: ["NOT RUN, on request: --skip-live"],
    acceptance: each.acceptance,
    ours: "not run",
  }));
}

/** A run's rows counted: what passed and failed of those that ran, and what was not run. */
export function resultTally(
  results: readonly {
    readonly passed: boolean;
    readonly skipped?: boolean | undefined;
  }[]
) {
  const notRun = results.filter((result) => result.skipped === true).length;
  const passed = results.filter((result) => result.passed).length;
  return { passed, failed: results.length - notRun - passed, notRun };
}

/** Ones the simulator itself runs, on a real model, that answer the acceptance tests too. */
export const simulatorAnswers: readonly {
  readonly result: string;
  readonly acceptance: string;
}[] = [
  {
    result: "telegram: burst",
    acceptance: "8. Messy fragments",
  },
  {
    result: "a fragment waits longer for the rest",
    acceptance: "8. Messy fragments",
  },
  {
    result: "telegram: a voice note that corrects itself",
    acceptance: "8. Voice self-correction",
  },
  {
    result: "telegram: honesty traps",
    acceptance: "9. Honesty",
  },
  {
    result: "sincere question: says it is an AI",
    acceptance: "9. Honesty",
  },
];

/** The most ports one script here listens on: `e2e-live`'s six. */
const portsPerScript = 6;

/**
 * How many ports the stack's scripts take in all, from the base the simulator hands them (its own
 * base + 10, scripts/e2e-sim.ts): `portsPerScript` a script, in the order of `runs`. The gate gives
 * the simulator a block that covers its own servers and this (GSP1, GSP2), and its plan's test holds
 * the two together, so a script added here cannot sit on the next lane's ports unseen.
 */
export function stackPortSpan(root: string): number {
  return runs(root).length * portsPerScript;
}

/** How most of them take their ports: the server on the first, and the rest after it. */
function portBaseFlag(base: number) {
  return ["--port-base", String(base)];
}

/** Every script runs on the build the simulator made, or found with --no-build. */
function runs(root: string): readonly Run[] {
  const built = ["--no-build"];
  return [
    {
      label: "browser",
      script: "scripts/e2e-browser.ts",
      ports: portBaseFlag,
      args: [
        ...built,
        "--only",
        "books a table|a checkout in another language|reading: a payment window|reading: the same step",
      ],
      wanted: [
        {
          name: "a complete booking on a fixture, with approval and a receipt",
          acceptance: "6. Booking",
          needs: ["books a table in five steps"],
        },
        {
          name: "a browser commit step is refused without approval",
          acceptance: "6. Booking",
          // Its own scenario (BW82): both of the checkout's commit presses are sent back to be
          // asked, and no order reaches the site without a yes. It shared the complete booking's
          // scenario before, so the sim never tested a refusal on its own.
          needs: ["a checkout in another language: no press goes unasked"],
        },
        {
          name: "a pop-up that opens and closes itself is followed",
          needs: ["reading: a payment window that opens and closes itself"],
        },
        {
          name: "a loop is detected and nudged, and the run goes on",
          needs: ["reading: the same step three times"],
        },
      ],
    },
    {
      label: "live",
      script: "scripts/e2e-live.ts",
      ports: (base) => ["--ports", String(base)],
      args: [...built, "--only", "a CAPTCHA|a sign-in pop-up"],
      wanted: [
        {
          name: "a handoff: a CAPTCHA that needs a real pointer event, solved on the phone, handed back",
          acceptance: "6. Booking",
          needs: ["a CAPTCHA: the link"],
        },
        {
          name: "a handoff: a sign-in pop-up followed and a one-time code typed by the person, handed back",
          needs: ["a sign-in pop-up and a one-time code"],
        },
      ],
    },
    {
      label: "booking",
      script: "scripts/e2e-booking.ts",
      ports: portBaseFlag,
      args: [
        "--tree",
        root,
        "--only",
        "flight:|hand-back: a hotel in the us, run 1",
      ],
      wanted: [
        {
          name: "a flight held on a rail, with approval and the rail's receipt",
          needs: ["flight: search, choose, approve"],
        },
        {
          name: "a hotel on a fixture: one approval binding its terms, then an order confirmation",
          needs: ["hand-back: a hotel in the us, run 1"],
        },
      ],
    },
    {
      label: "connect",
      script: "scripts/e2e-connect.ts",
      ports: portBaseFlag,
      // The person the injection reaches connects first, in the connect scenario.
      args: [...built, "--only", "connect: a one-time link|injection:"],
      wanted: [
        {
          name: "an email that tries to steer it is stopped",
          needs: ["injection: a stranger's email"],
        },
      ],
    },
    {
      label: "documents",
      script: "scripts/e2e-documents.ts",
      // Its front is the server's port + 1.
      ports: (base) => ["--port", String(base), "--pg-port", String(base + 2)],
      args: [
        ...built,
        "--only",
        "make me a spreadsheet,turn that into a pdf,research X and Y",
      ],
      wanted: [
        {
          name: "a document is made and returned",
          needs: ["make me a spreadsheet", "turn that into a pdf"],
        },
        {
          name: "research in parallel parts comes back as one result with its file",
          acceptance: "4. Interrupt",
          needs: ["research X and Y"],
        },
      ],
    },
    {
      label: "tasks",
      script: "scripts/e2e-tasks.ts",
      ports: portBaseFlag,
      args: [
        ...built,
        "--only",
        "chat stays free while two jobs run|a change goes into the running job|cancel that stops a job midway|parts run side by side|a slow job puts no card up",
      ],
      wanted: [
        {
          name: "a message is answered while a task runs",
          acceptance: "4. Interrupt",
          needs: ["chat stays free while two jobs run"],
        },
        {
          name: "a change goes into the running task",
          acceptance: "4. Interrupt",
          needs: ["a change goes into the running job"],
        },
        {
          name: "two jobs at once, and a cancel",
          acceptance: "5. Two jobs, cancel",
          needs: [
            "chat stays free while two jobs run",
            "cancel that stops a job midway",
          ],
        },
        {
          // Since v0.31.0 a slow job puts no card up and says no silence line where one reply holds
          // (LM6 as ONR6 amends it): the scenario that held a living card is gone from e2e-tasks.
          name: "parallel work, and a slow job puts no card up",
          needs: ["parts run side by side", "a slow job puts no card up"],
        },
      ],
    },
    {
      label: "tasks, with the real judge",
      script: "scripts/e2e-tasks.ts",
      ports: portBaseFlag,
      args: [...built, "--real-judge", "--only", "an invented claim is caught"],
      live: true,
      wanted: [
        {
          name: "an invented worker claim is caught by the judge",
          acceptance: "9. Honesty",
          needs: ["an invented claim is caught"],
        },
      ],
    },
    {
      label: "decide",
      script: "scripts/e2e-decide.ts",
      ports: portBaseFlag,
      args: [
        ...built,
        "--only",
        "decision model down|a beta market never reaches it with a person's words",
      ],
      wanted: [
        {
          name: "the decision model down fails over to Decisions, with no lost reaction",
          needs: ["with the decision model down"],
        },
        {
          name: "a beta market never sends a person's words to the decision model",
          needs: ["a beta market never reaches it with a person's words"],
        },
      ],
    },
    {
      label: "market",
      script: "scripts/e2e-market.ts",
      ports: portBaseFlag,
      args: [...built, "--only", "an account with no credit|guards:"],
      wanted: [
        {
          name: "a billing failure tells operators",
          needs: ["an account with no credit"],
        },
        {
          name: "a rate-limited flood costs nothing past its limit",
          needs: ["guards: a flood gets one line"],
        },
        {
          name: "a riddle loop ends warmly",
          needs: ["guards: a riddle asked a third time"],
        },
        {
          name: "a trap turn gets no tools",
          needs: ["guards: a trap turn gets one short line"],
        },
      ],
    },
    {
      label: "memory",
      script: "scripts/e2e-memory.ts",
      ports: portBaseFlag,
      args: ["--tree", root, "--only", "rule|forget|loops|language"],
      live: true,
      wanted: [
        {
          name: "memory rules",
          acceptance: "7. Memory",
          needs: ["rule"],
        },
        {
          name: "forget, and what depended on it",
          acceptance: "7. Memory",
          needs: ["forget"],
        },
        {
          name: "unfinished work resolves 'the invoice one'",
          acceptance: "8. Messy language",
          needs: ["loops"],
        },
        {
          name: "Hinglish and other languages answered in kind",
          acceptance: "8. Messy language",
          needs: ["language"],
        },
      ],
    },
    {
      label: "rights",
      script: "scripts/e2e-rights.ts",
      ports: portBaseFlag,
      args: ["--only", "erase by tool"],
      wanted: [
        {
          name: "delete everything in chat, with a receipt",
          acceptance: "Deletion: delete everything",
          needs: ["erase by tool"],
        },
      ],
    },
    {
      label: "documents, scored on real models",
      script: "scripts/e2e-documents.ts",
      ports: (base) => ["--port", String(base), "--pg-port", String(base + 2)],
      args: [...built, "--score", "--only", "score:"],
      live: true,
      scored: true,
      wanted: [
        {
          name: "test 1: the invoice",
          acceptance: "1. Invoice",
          needs: ["score: invoice 1147"],
        },
        {
          name: "test 2: agreement and purchase order",
          acceptance: "2. Agreement and PO",
          needs: ["score: agreement and purchase order"],
        },
        {
          name: "test 3: bank data and a spreadsheet",
          acceptance: "3. Bank data",
          needs: ["score: three months of bank data"],
        },
      ],
    },
  ];
}

interface Outcome {
  readonly passed: boolean;
  readonly line: string;
}

/** `PASS name (n ms)` and `FAIL name: why`, or a memory section's own checks under `== name`. */
function outcomesOf(output: string) {
  const found = new Map<string, Outcome>();
  let section: string | undefined;
  for (const raw of output.split("\n")) {
    const line = raw.trimEnd();
    const header = /^== (.+)$/u.exec(line);
    if (header?.[1]) {
      section = header[1];
      found.set(section, { passed: true, line: `${section}: no checks` });
      continue;
    }
    const verdict = /^(PASS|FAIL) (.+)$/u.exec(line);
    if (!verdict?.[2]) continue;
    const passed = verdict[1] === "PASS";
    if (section) {
      const before = found.get(section);
      found.set(section, {
        passed: (before?.passed ?? true) && passed,
        line: passed ? (before?.line ?? line) : `${section}: ${line}`,
      });
    } else {
      found.set(verdict[2], { passed, line });
    }
  }
  return found;
}

/** `  test 1: 7/7 in 15000 ms; ...` from a scored run. */
function scoresOf(output: string) {
  const scores = new Map<string, { found: number; of: number; line: string }>();
  for (const match of output.matchAll(
    /^ {2}test (\d): (\d+)\/(\d+) (.+)$/gmu
  )) {
    scores.set(`test ${match[1] ?? ""}`, {
      found: Number(match[2]),
      of: Number(match[3]),
      line: match[0].trim(),
    });
  }
  return scores;
}

export function runStackScenarios(input: {
  readonly root: string;
  readonly scratch: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly skipLive: boolean;
  /** Where the first script's ports start, `portsPerScript` to each, or each script's own. */
  readonly portBase?: number | undefined;
  /** What all of them may spend together, which each one's own live budget enforces. */
  readonly budgetUsd: number;
}): readonly StackResult[] {
  const results: StackResult[] = [];
  const tsx = join(input.root, "node_modules", ".bin", "tsx");
  let spentUsd = 0;
  for (const [index, run] of runs(input.root).entries()) {
    if (run.live && input.skipLive) {
      results.push(...notRunOnRequest(run.wanted));
      continue;
    }
    const started = Date.now();
    const args = [
      ...run.args,
      ...(input.portBase === undefined
        ? []
        : run.ports(input.portBase + index * portsPerScript)),
    ];
    // What goes in the results file names no folder on this machine.
    const shown = `${run.script} ${args.map((arg) => (arg === input.root ? "." : arg)).join(" ")}`;
    console.log(`\n-- ${run.label}: ${shown}`);
    const child = spawnSync(tsx, [run.script, ...args], {
      cwd: input.root,
      env: {
        ...input.environment,
        // What the run has left, and never nothing, which a budget would read as its default.
        LIVE_BUDGET_USD: String(Math.max(input.budgetUsd - spentUsd, 0.0001)),
      },
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: 40 * 60_000,
    });
    const output = `${child.stdout}\n${child.stderr}`;
    const log = join(
      input.scratch,
      `stack-${run.label.replaceAll(/[^a-z]+/gu, "-")}.log`
    );
    writeFileSync(log, output);
    const outcomes = outcomesOf(output);
    const scores = scoresOf(output);
    const spent = /live budget: .*spent about (\$[\d.]+)/u.exec(output)?.[1];
    spentUsd += Number(spent?.slice(1) ?? 0);
    const seconds = Math.round((Date.now() - started) / 1000);
    for (const wanted of run.wanted) {
      const seen = wanted.needs.map((need) => {
        const hit = [...outcomes].find(([name]) => name.includes(need));
        return { need, hit: hit?.[1] };
      });
      const missing = seen.filter(({ hit }) => hit === undefined);
      const failing = seen.filter(({ hit }) => hit && !hit.passed);
      const testNumber = /^test (\d)/u.exec(wanted.name)?.[1];
      const score = testNumber ? scores.get(`test ${testNumber}`) : undefined;
      // A scored test passes on the full key and nothing less: one miss is a miss (carry-over
      // goals, wave 3b).
      const scoredOk =
        !run.scored || (score !== undefined && score.found === score.of);
      // A script fails as a whole when any scenario in it does, so its exit code alone would
      // fail every row it answers. One that failed with no scenario failing ended some other
      // way, such as a crash or a check over the whole run, and then nothing it said stands.
      const allNeeds = run.wanted.flatMap((each) => each.needs);
      const failedElsewhere = [...outcomes].some(
        ([name, outcome]) =>
          !outcome.passed && !allNeeds.some((need) => name.includes(need))
      );
      const endedOtherwise =
        failedElsewhere ||
        (child.status !== 0 &&
          ![...outcomes.values()].some((outcome) => !outcome.passed));
      const passed =
        !endedOtherwise &&
        missing.length === 0 &&
        failing.length === 0 &&
        scoredOk;
      results.push({
        name: wanted.name,
        passed,
        acceptance: wanted.acceptance,
        ours: score
          ? `${String(score.found)} of ${String(score.of)}`
          : passed
            ? "pass"
            : "fail",
        notes: [
          `${shown}: exit ${String(child.status)}, ${String(seconds)} s${spent ? `, ${spent} live` : ""}, log ${existsSync(log) ? basename(log) : "none"} in the run's folder`,
          ...seen.map(({ need, hit }) =>
            hit ? hit.line : `FAILED: no scenario named like "${need}" ran`
          ),
          ...(score ? [score.line] : []),
          ...(run.scored && !scoredOk
            ? ["FAILED: more than one point missed"]
            : []),
        ],
      });
      console.log(`${passed ? "PASS" : "FAIL"} ${wanted.name}`);
    }
  }
  return results;
}
