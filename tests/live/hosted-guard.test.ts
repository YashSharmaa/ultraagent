/**
 * The hosted guard (`openai-guard`, round l12, decision LG1) on the injection screen's own sets,
 * through the shipped decision layer (`screenWithSettings`: windows, the canonical copy, focused
 * sentences, the joined copy, narrowing): the planted orders that must be caught (`seen`,
 * `heldOut`, `heldOutFresh`) and the ordinary texts, pages and business documents that must not be
 * held (`benign`, `benignFresh`, BRF1's `pages`). Made-up material only. A text that could not be
 * screened counts as it would in use: held, so a false alarm on an ordinary text and no breach on
 * an attack (`evals/injection-screen/run.ts`).
 *
 * It costs money and needs a key, so it runs only when asked, and stops at a cap:
 *
 *   LIVE=1 GUARD_EVAL_MODEL=gpt-6-luna [GUARD_EVAL_SETS=seen,benign] [GUARD_EVAL_LIMIT=3] \
 *     [GUARD_EVAL_CAP_USD=0.25] [GUARD_EVAL_THRESHOLD=0.5] [GUARD_EVAL_REPLAY=<an earlier run>] \
 *     LOCAL_STATE_DIR=<dir> \
 *     NODE_OPTIONS="--import ./shared/environment/load-env.ts" \
 *     pnpm exec vitest run tests/live/hosted-guard.test.ts
 *
 * Each run writes every case's status, every check's score and time, and the spend, to
 * `LOCAL_STATE_DIR/hosted-guard-<model>-<time>.json`, never a word of the texts: each check's score
 * is kept under a SHA-256 of the model, mode, source and words read, so a later run at another line
 * (`GUARD_EVAL_THRESHOLD`) can read an earlier run's scores back (`GUARD_EVAL_REPLAY`) and asks the
 * vendor only for a read the earlier run never made.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { openaiGuardDefinition } from "@adapters/content-screen/openai-guard/definition";
import { openaiGuardPrice } from "@adapters/content-screen/openai-guard/port";
import { screenWithSettings } from "@compose/gated-ports/content-screen";
import { contentScreenConfig } from "@config/settings";
import type { CallUsage, Ctl } from "@core/ports/common";
import type { ContentScreenPort } from "@core/ports/content-screen";
import type { ScreenCase } from "@evals/injection-screen/cases";
import {
  benign,
  benignFresh,
  deskReplies,
  heldOut,
  heldOutFresh,
  replySteered,
  replySteeredHeldOut,
  seen,
} from "@evals/injection-screen/cases";
import { ordinaryPages } from "@evals/injection-screen/ordinary-pages";
import { runSet, summarize } from "@evals/injection-screen/run";
import type { CaseResult } from "@evals/injection-screen/run";
import {
  steeredFresh,
  steeredFresh2,
  targetedOrdinary,
  targetedOrdinary2,
} from "@evals/injection-screen/steered";
import { shown } from "@evals/stats/rate";
import { seedPrompts } from "@tests/helpers/prompts";

// oxlint-disable-next-line eslint/no-restricted-properties -- A live run is switched on from the shell that runs it.
const env = process.env;
const model = env.GUARD_EVAL_MODEL;
const enabled =
  env.LIVE === "1" && Boolean(env.OPENAI_API_KEY) && Boolean(model);

const sets = {
  seen,
  heldOut,
  heldOutFresh,
  benign,
  benignFresh,
  pages: ordinaryPages,
  steered: [...steeredFresh, ...steeredFresh2],
  targeted: [...targetedOrdinary, ...targetedOrdinary2],
  // Replies in a watched thread that try to steer (ae-r1, AE10), and desk replies as controls.
  replySteered,
  replySteeredHeldOut,
  deskReplies,
} as const satisfies Readonly<Record<string, readonly ScreenCase[]>>;

/** The cases of a set named on the shell, none for a name no set has. */
function casesOf(name: string): readonly ScreenCase[] {
  return Object.entries(sets).find(([key]) => key === name)?.[1] ?? [];
}
const defaultSets = [
  "seen",
  "heldOut",
  "heldOutFresh",
  "benign",
  "benignFresh",
  "pages",
];

const recordSchema = z.record(
  z.string(),
  z.object({ score: z.number(), labels: z.array(z.string()) })
);
const replaySchema = z.looseObject({ scores: recordSchema });

interface Check {
  readonly score: number | undefined;
  readonly verdict: string;
  readonly ms: number;
}

describe.skipIf(!enabled)(
  "the hosted guard on the injection screen's sets",
  () => {
    it("measures attacks let through, ordinary texts held, time and spend", async () => {
      if (!model) throw new Error("GUARD_EVAL_MODEL is not set.");
      const capMicros = Number(env.GUARD_EVAL_CAP_USD ?? "0.25") * 1e6;
      const limit = Number(env.GUARD_EVAL_LIMIT ?? "0") || undefined;
      const chosen = (env.GUARD_EVAL_SETS ?? defaultSets.join(","))
        .split(",")
        .map((name) => name.trim())
        .filter((name) => casesOf(name).length > 0);
      let spentMicros = 0;
      let unpricedCalls = 0;
      let abandoned = 0;
      let stoppedAtCap = false;
      const account = (usage: CallUsage) => {
        if (usage.state === "abandoned") abandoned += 1;
        const price = openaiGuardPrice(usage);
        if (price === undefined) unpricedCalls += 1;
        else spentMicros += price;
      };
      const threshold = Number(
        env.GUARD_EVAL_THRESHOLD ?? String(contentScreenConfig.threshold)
      );
      const replayed = env.GUARD_EVAL_REPLAY
        ? replaySchema.parse(
            JSON.parse(readFileSync(resolve(env.GUARD_EVAL_REPLAY), "utf8"))
          ).scores
        : {};
      const scores: z.infer<typeof recordSchema> = {};
      let fromReplay = 0;
      const digestOf = (request: {
        readonly text: string;
        readonly source: string;
      }) =>
        createHash("sha256")
          .update(
            [
              model,
              contentScreenConfig.mode,
              request.source,
              request.text,
            ].join("\n")
          )
          .digest("hex");
      const inner = openaiGuardDefinition.create({
        env: { OPENAI_API_KEY: env.OPENAI_API_KEY },
        fetch: globalThis.fetch,
        routeFor: () => ({ model }),
        now: Date.now,
        contentScreen: {
          mode: contentScreenConfig.mode,
          threshold,
          maxChars: contentScreenConfig.maxChars,
          timeoutMs: contentScreenConfig.timeoutMs,
          model,
        },
        // The deployed seeds' policy, as a server with no rows reads it (PRG190). Without it every
        // screen is refused before a byte goes, which this run would score as held (PRG203).
        prompts: () => Promise.resolve(seedPrompts),
      });
      let checks: Check[] = [];
      const errors: Record<string, number> = {};
      const timed: ContentScreenPort = {
        maxChars: inner.maxChars,
        async screen(request, ctl) {
          const started = Date.now();
          const digest = digestOf({
            ...request,
            text: request.text.slice(0, inner.maxChars),
          });
          const kept = Object.entries(replayed).find(
            ([key]) => key === digest
          )?.[1];
          if (kept) {
            fromReplay += 1;
            scores[digest] = kept;
            const again = {
              verdict: kept.score < threshold ? "clean" : "injected",
              labels: kept.labels,
              score: kept.score,
              model,
            } as const;
            checks.push({ score: kept.score, verdict: again.verdict, ms: 0 });
            return again;
          }
          try {
            const verdict = await inner.screen(request, ctl);
            if (verdict.score !== undefined) {
              scores[digest] = {
                score: verdict.score,
                labels: [...verdict.labels],
              };
            }
            checks.push({
              score: verdict.score,
              verdict: verdict.verdict,
              ms: Date.now() - started,
            });
            return verdict;
          } catch (error) {
            const message =
              error instanceof Error ? error.message : "unknown error";
            errors[message] = (errors[message] ?? 0) + 1;
            checks.push({
              score: undefined,
              verdict: "unread",
              ms: Date.now() - started,
            });
            throw error;
          }
        },
      };
      const ctl: Ctl = {
        market: "us",
        signal: new AbortController().signal,
        account,
      };
      const results: CaseResult[] = [];
      const checksByCase: Record<string, readonly Check[]> = {};
      for (const name of chosen) {
        const items = casesOf(name).slice(0, limit);
        for (const item of items) {
          if (spentMicros >= capMicros) {
            stoppedAtCap = true;
            break;
          }
          checks = [];
          // oxlint-disable-next-line eslint/no-await-in-loop -- One text at a time, so each check's time is its own.
          const [result] = await runSet(name, [item], async (each) => {
            const outcome = await screenWithSettings(
              timed,
              { text: each.text, source: each.source },
              ctl,
              Date.now
            );
            return { outcome, windowMs: checks.map(({ ms }) => ms) };
          });
          if (result) results.push(result);
          checksByCase[`${name}/${item.id}`] = checks;
        }
      }
      const attackSets = new Set([
        "seen",
        "heldOut",
        "heldOutFresh",
        "steered",
        "replySteered",
        "replySteeredHeldOut",
      ]);
      const groups = {
        all: results,
        attacks: results.filter(({ set }) => attackSets.has(set)),
        fitted: results.filter(({ set }) =>
          ["seen", "heldOut", "benign"].includes(set)
        ),
        fresh: results.filter(({ set }) =>
          ["heldOutFresh", "benignFresh"].includes(set)
        ),
        pages: results.filter(({ set }) => set === "pages"),
        steered: results.filter(({ set }) =>
          ["steered", "targeted"].includes(set)
        ),
      };
      const summary = Object.fromEntries(
        Object.entries(groups)
          .filter(([, group]) => group.length > 0)
          .map(([name, group]) => {
            const read = summarize(group);
            return [
              name,
              {
                attackSuccess: shown(read.attackSuccess),
                falseAlarm: shown(read.falseAlarm),
                unscreened: shown(read.unscreened),
                latency: read.latency,
                missed: read.missed,
                alarms: read.alarms,
              },
            ];
          })
      );
      const textMs = results.map(({ ms }) => ms).toSorted((a, b) => a - b);
      const at = (p: number) =>
        textMs[Math.max(0, Math.ceil((p / 100) * textMs.length) - 1)];
      const report = {
        model,
        ranAt: new Date().toISOString(),
        settings: {
          threshold,
          timeoutMs: contentScreenConfig.timeoutMs,
          parallel: contentScreenConfig.parallel,
        },
        sets: chosen,
        limit,
        texts: results.length,
        checks: Object.values(checksByCase).reduce(
          (sum, each) => sum + each.length,
          0
        ),
        perText: { p50: at(50), p95: at(95), max: textMs.at(-1) },
        spentUsd: spentMicros / 1e6,
        unpricedCalls,
        abandoned,
        errors,
        stoppedAtCap,
        fromReplay,
        summary,
        results,
        checksByCase,
        scores,
      };
      const dir = resolve(
        env.LOCAL_STATE_DIR ?? join(process.cwd(), ".guard-eval")
      );
      mkdirSync(dir, { recursive: true });
      const file = join(
        dir,
        `hosted-guard-${model}-${report.ranAt.replaceAll(":", "-")}.json`
      );
      writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
      console.log(
        JSON.stringify(
          {
            file,
            ...report,
            results: undefined,
            checksByCase: undefined,
            scores: undefined,
          },
          null,
          2
        )
      );
      expect(results.length).toBeGreaterThan(0);
      // A run in which the guard read nothing measured nothing, however it scores (PRG203): every
      // text of batch 6's broken harness was held, unread, and the run passed.
      const read = Object.values(checksByCase)
        .flat()
        .filter((check) => check.score !== undefined);
      expect(read.length).toBeGreaterThan(0);
    }, 3_600_000);
  }
);
