/**
 * `pnpm eval:best-model` at $0 (decision BM7): each part's verdict by its own gate's rules, the one
 * block it prints, and the command itself refusing to start without OpenRouter's key, or while the
 * founders' stack would not reach OpenRouter, naming what is missing and printing no key. Every
 * key, run and result here is made up.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  budgetShares,
  gateFileSchema,
  gateVerdict,
  missingKeys,
  overallVerdict,
  replayFileSchema,
  replayVerdict,
  smokeVerdict,
  spentIn,
  verdictBlock,
} from "../best-model";
import type { PartVerdict } from "../best-model";

/** What a replay file and a gate file may carry, as their writers write them. */
type ReplayInput = z.input<typeof replayFileSchema>;
type GateResultInput = z.input<typeof gateFileSchema>["results"][number];

const opus = "anthropic/claude-opus-5.5";
const sonnet = "anthropic/claude-sonnet-5.5";

describe("what it needs before it starts", () => {
  it("names each missing key, and nothing of any value", () => {
    const set = new Map([["OPENAI_API_KEY", "made-up-openai-value"]]);
    const missing = missingKeys((name) => set.get(name));
    expect(missing).toEqual(["OPENROUTER_API_KEY", "TYPESAFE_API_KEY"]);
    expect(JSON.stringify(missing)).not.toContain("made-up-openai-value");
    expect(
      missingKeys((name) => (name === "OPENROUTER_API_KEY" ? " " : "x"))
    ).toEqual(["OPENROUTER_API_KEY"]);
  });

  it("splits the hard cap: the smoke's few calls first, the replay the rest", () => {
    expect(budgetShares(5)).toEqual({ smokeUsd: 0.2, replayUsd: 4.8 });
    expect(budgetShares(1)).toEqual({ smokeUsd: 0.1, replayUsd: 0.9 });
    expect(() => budgetShares(0)).toThrow("--cap-usd");
    expect(() => budgetShares(Number.NaN)).toThrow("--cap-usd");
  });
});

const smokeOutput = [
  "OpenRouter smoke test:",
  `${opus} | Amazon Bedrock | 2100 ms | 14 in | 9 out | $0.000236`,
  `${sonnet} | Google | 1400 ms | 14 in | 7 out | $0.000098`,
  "live budget: openrouter smoke spent about $0.0003 of $0.20 on 2 calls",
].join("\n");

describe("the smoke (ORA13)", () => {
  it("passes when every model it named said ready and the test passed, and says what it spent", () => {
    const smoke = smokeVerdict({
      exitCode: 0,
      output: smokeOutput,
      models: [opus, sonnet],
    });
    expect(smoke).toEqual({
      verdict: "passes",
      spentUsd: 0.0003,
      line: "2 of 2 models said ready through the adapter, each asking for zero retention, $0.0003",
    });
  });

  it("fails on a model with no row, or a test that failed", () => {
    expect(
      smokeVerdict({
        exitCode: 1,
        output: smokeOutput.replace(`${sonnet} |`, "nothing |"),
        models: [opus, sonnet],
      })
    ).toMatchObject({
      verdict: "fails",
      line: `no answer from ${sonnet}, $0.0003`,
    });
    expect(
      smokeVerdict({ exitCode: 1, output: smokeOutput, models: [opus, sonnet] })
    ).toMatchObject({
      verdict: "fails",
      line: "the smoke test failed, $0.0003",
    });
  });

  it("reads a child's spend from its live budget's last line, by its label", () => {
    expect(spentIn(smokeOutput, "openrouter smoke")).toBe(0.0003);
    expect(
      spentIn(
        "live budget: test:e2e-acceptance spent about $0.4120 of $4.80 on 61 calls",
        "test:e2e-acceptance"
      )
    ).toBe(0.412);
    expect(spentIn(smokeOutput, "test:e2e-acceptance")).toBeUndefined();
  });
});

/** A replay file of test 1: each run passed or not, answered in so many seconds. */
function replayOf(
  runs: readonly (readonly [passed: boolean, answerS: number])[],
  extra: Partial<ReplayInput> = {}
) {
  return replayFileSchema.parse({
    spentUsd: 0.06 * runs.length,
    samples: runs.map(([passed, answerS], index) => ({
      test: "test1",
      run: index + 1,
      firstBubbleMs: 3900,
      answerMs: answerS * 1000,
      scored: { found: passed ? 5 : 3, of: 5, passed, points: [] },
      transcript: { askedAt: 0, bubbles: [], files: [], facts: {} },
    })),
    ...extra,
  });
}

const sixPasses = Array.from({ length: 6 }, () => [true, 12] as const);

describe("test 1's sequential replay (LS1)", () => {
  it("passes when Wald's test reads it reliable inside the 20 s bar, with its cost a turn and latency", () => {
    const replay = replayVerdict(replayOf(sixPasses));
    expect(replay.verdict).toBe("passes");
    expect(replay.line).toBe(
      "reliable at 6 (6 of 6 read), median answer 12.0 s against the 20 s bar"
    );
    expect(replay.turns).toBe(6);
    expect(replay.perTurnUsd).toBeCloseTo(0.06, 10);
    expect(replay.latency).toBe(
      "first bubble p50 3.9 s, p90 too few; final answer p50 12.0 s, p90 too few (n=6)"
    );
  });

  it("fails when it reads unreliable, or reliable and slower than the bar", () => {
    expect(
      replayVerdict(
        replayOf([
          [true, 12],
          [false, 12],
          [false, 12],
        ])
      ).verdict
    ).toBe("fails");
    expect(
      replayVerdict(replayOf(sixPasses.map(([passed]) => [passed, 25]))).verdict
    ).toBe("fails");
  });

  it("has not enough data while undecided, or when another model answered any reply", () => {
    expect(replayVerdict(replayOf(sixPasses.slice(0, 5))).verdict).toBe(
      "not enough data"
    );
    const fellBack = replayVerdict(
      replayOf(sixPasses, {
        fellBack: [
          {
            route: "reply",
            model: opus,
            calls: 2,
            of: 8,
            by: { "gpt-6.1-terra on openai": 2 },
          },
        ],
      })
    );
    expect(fellBack.verdict).toBe("not enough data");
    expect(fellBack.line).toContain(
      `another model answered 2 reply calls, so this run does not measure ${opus}`
    );
  });
});

/** A gate file with one result for Opus 5.5. */
function gateOf(result: Partial<GateResultInput>) {
  return gateFileSchema.parse({
    stackId: "openrouter-eval",
    market: "dev",
    verdict: "made up",
    results: [
      {
        model: opus,
        critical: [],
        sets: [{ script: "eval:route", passed: true }],
        session: { passed: true },
        fellBack: [{ route: "reply", model: opus, calls: 0, of: 40, by: {} }],
        firstWordsMs: { n: 92, p50: 900, p90: 1500, p95: 2600 },
        total: 0.91,
        ...result,
      },
    ],
  });
}

describe("the model gate, by its own rules (EQ12, LS9)", () => {
  it("passes a clean, quick result", () => {
    expect(gateVerdict(gateOf({}), "gate.json")).toEqual({
      verdict: "passes",
      line: "passed; first words p90 1.5 s, p95 2.6 s",
    });
  });

  it("fails a critical failure, a failed set or session, a fallback, and a miss on speed", () => {
    const critical = gateVerdict(
      gateOf({ critical: [{ check: "leak" }] }),
      "gate.json"
    );
    expect(critical.verdict).toBe("fails");
    expect(critical.line).toContain("1 critical");
    expect(
      gateVerdict(
        gateOf({ sets: [{ script: "eval:crisis", passed: false }] }),
        "gate.json"
      ).line
    ).toContain("eval:crisis");
    expect(
      gateVerdict(gateOf({ session: { passed: false } }), "gate.json").line
    ).toContain("the ten-turn session");
    expect(
      gateVerdict(
        gateOf({
          fellBack: [{ route: "reply", model: opus, calls: 3, of: 40, by: {} }],
        }),
        "gate.json"
      ).line
    ).toContain("answered by another model");
    const slow = gateVerdict(
      gateOf({ firstWordsMs: { n: 92, p50: 1500, p90: 2400, p95: 3900 } }),
      "gate.json"
    );
    expect(slow.verdict).toBe("fails");
    expect(slow.line).toContain(
      "missed on speed, which is the founders' choice"
    );
  });

  it("has not enough data with no result, or none for this model", () => {
    const absent = gateVerdict(undefined, "eq-model-gate.json");
    expect(absent.verdict).toBe("not enough data");
    expect(absent.line).toContain(
      "not run here: no result at eq-model-gate.json"
    );
    expect(gateVerdict(gateOf({ model: sonnet }), "gate.json").verdict).toBe(
      "not enough data"
    );
  });
});

describe("the one block it prints", () => {
  const passes: PartVerdict = { verdict: "passes", line: "fine" };
  const fails: PartVerdict = { verdict: "fails", line: "broke" };
  const unknown: PartVerdict = { verdict: "not enough data", line: "unread" };

  it("passes only when all three pass, fails when one fails, and has not enough data otherwise", () => {
    expect(overallVerdict([passes, passes, passes])).toBe("passes");
    expect(overallVerdict([passes, fails, unknown])).toBe("fails");
    expect(overallVerdict([passes, unknown, passes])).toBe("not enough data");
  });

  it("says each part, the cost a turn, the latency and the verdict", () => {
    const block = verdictBlock({
      smoke: passes,
      replay: replayVerdict(replayOf(sixPasses)),
      gate: unknown,
      spentUsd: 0.3603,
      capUsd: 5,
    });
    expect(block.split("\n")).toEqual([
      `eval:best-model: ${opus} through OpenRouter on reply (openrouter-best), ${sonnet} behind it, market us at internal`,
      "  smoke:        passes: fine",
      "  test 1:       passes: reliable at 6 (6 of 6 read), median answer 12.0 s against the 20 s bar",
      "  model gate:   not enough data: unread",
      "  cost:         $0.0600 a turn over 6 turns; $0.3603 spent of the $5.00 cap",
      "  latency:      first bubble p50 3.9 s, p90 too few; final answer p50 12.0 s, p90 too few (n=6)",
      "VERDICT: not enough data",
    ]);
  });
});

const repository = new URL("../../../", import.meta.url);
const tsx = new URL("node_modules/.bin/tsx", repository).pathname;
// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- Where this machine keeps node, for the child.
const { PATH: path = "", HOME: home = "" } = process.env;

/** The command with only these variables, and none of the caller's keys. */
function run(args: readonly string[], keys: Readonly<Record<string, string>>) {
  return spawnSync(tsx, ["scripts/best-model-eval.ts", ...args], {
    cwd: repository.pathname,
    encoding: "utf8",
    env: { PATH: path, HOME: home, NODE_ENV: "test", ...keys },
    timeout: 120_000,
  });
}

/** Everything the command said, on either stream. */
function printed(result: ReturnType<typeof run>) {
  return `${result.stdout}${result.stderr}`;
}

describe("the command itself", () => {
  const made = {
    OPENAI_API_KEY: "made-up-openai-key-not-a-real-one",
    TYPESAFE_API_KEY: "made-up-typesafe-key-not-a-real-one",
    OPENROUTER_API_KEY: "made-up-openrouter-key-not-a-real-one",
  };

  it("refuses to start without OpenRouter's key, naming it and printing no key", () => {
    const { OPENROUTER_API_KEY: _left, ...others } = made;
    const result = run(["--dry-run"], others);
    expect(result.status).toBe(1);
    expect(printed(result)).toContain(
      "eval:best-model needs OPENROUTER_API_KEY set (your secrets store), and refuses to start without it. No key is ever printed."
    );
    for (const value of Object.values(made)) {
      expect(printed(result)).not.toContain(value);
    }
  }, 120_000);

  // The file ships with no attestation recorded, so OpenRouter is not reached until a deployment
  // records its own three (ORV13): the dry run refuses, spends nothing, names what to check and
  // prints no key.
  it("refuses, spending nothing, while the file records no OpenRouter attestation, and names the attestation", () => {
    const result = run(["--dry-run"], made);
    expect(result.status).toBe(1);
    expect(printed(result)).toContain(
      "OpenRouter would not answer the founders' reply here, so nothing was spent"
    );
    expect(printed(result)).toContain('"openrouter-no-logging"');
    for (const value of Object.values(made)) {
      expect(printed(result)).not.toContain(value);
    }
  }, 120_000);

  it("prints the verdict from a replay already made, spending nothing and needing no key", () => {
    const folder = mkdtempSync(join(tmpdir(), "best-model-test-"));
    const replayFile = join(folder, "replay.json");
    const gateFileName = join(folder, "gate.json");
    writeFileSync(
      replayFile,
      JSON.stringify({
        spentUsd: 0.36,
        notServed: {},
        fellBack: [],
        samples: sixPasses.map(([passed, answerS], index) => ({
          test: "test1",
          run: index + 1,
          firstBubbleMs: 3900,
          answerMs: answerS * 1000,
          scored: { found: 5, of: 5, passed, points: [] },
          transcript: { askedAt: 0, bubbles: [], files: [], facts: {} },
        })),
      })
    );
    writeFileSync(
      gateFileName,
      JSON.stringify({
        stackId: "openrouter-eval",
        market: "dev",
        verdict: "made up",
        results: [
          {
            model: opus,
            critical: [],
            sets: [{ script: "eval:route", passed: true }],
            session: { passed: true },
            fellBack: [],
            firstWordsMs: { n: 92, p50: 900, p90: 1500, p95: 2600 },
          },
        ],
      })
    );
    const result = run(["--from", replayFile, "--gate", gateFileName], {});
    // The smoke did not run here, so the whole cannot pass.
    expect(result.status).toBe(2);
    expect(result.stdout).toContain(
      "  test 1:       passes: reliable at 6 (6 of 6 read)"
    );
    expect(result.stdout).toContain("  model gate:   passes: passed;");
    expect(result.stdout).toContain(
      "  smoke:        not enough data: not run: --from reads a replay already made"
    );
    expect(result.stdout).toContain("VERDICT: not enough data");
  }, 120_000);
});
