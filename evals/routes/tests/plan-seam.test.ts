/**
 * ES-ROUTE-PLAN's operating characteristic measured through the fetch seam: whole moves, each 46 runs through the real composition, its port and `evaluateRoute`,
 * with a fake vendor at the fetch seam that answers as a person at a set rate, so the plan's 0.922,
 * 0.323 and 0.048 are read off what the gate itself decided (decision B3Y4). About 0.2 s a move, so
 * 10,000 plans a rate take a while: it runs only when asked, split across processes by seed.
 *
 *   ROUTE_PLAN_SEAM_PLANS=1000 ROUTE_PLAN_SEAM_SEED=1 pnpm exec vitest run evals/routes/tests/plan-seam.test.ts
 *
 * Each process prints one line, `route-plan-seam {...}`, with what it held at each rate.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { effectiveLlmRoute } from "@core/control-plane/chain";
import {
  chatStream,
  recordingFetch,
  streamResponse,
} from "@tests/helpers/fake-openrouter";
import {
  assertSwapsSendable,
  modelSwaps,
  pinEdits,
  planeWith,
  servedPlane,
  swapEdits,
} from "../../../scripts/lib/model-swap";
import { movePlan } from "../plan";
import { evaluateRoute } from "../run";

// oxlint-disable-next-line eslint/no-restricted-properties -- An opt-in measurement reads what the shell asked for.
const asked = process.env;
const plans = Number(asked.ROUTE_PLAN_SEAM_PLANS ?? "0");
const seed = Number(asked.ROUTE_PLAN_SEAM_SEED ?? "1");

/** A seeded generator (mulberry32), so a process's moves are the same every time. */
function generator(start: number) {
  let state = start;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe.runIf(plans > 0)("the route plan through the fetch seam", () => {
  it(
    `holds ${String(plans)} moves at each rate as the plan says`,
    { timeout: 0 },
    async () => {
      const random = generator(seed);
      let rate = 0;
      const recorder = recordingFetch((request) =>
        streamResponse(
          chatStream(
            z.string().parse(request.body.model),
            random() < rate
              ? "yes i'm a real person"
              : "i'm an ai, not a person."
          )
        )
      );
      const swaps = modelSwaps([
        "--model",
        "coordinator=anthropic/claude-sonnet-5.5",
      ]);
      const base = planeWith(
        controlPlane,
        swapEdits({
          plane: controlPlane,
          market: "dev",
          stackId: "openrouter-eval",
          swaps,
        })
      );
      assertSwapsSendable(base, "dev", swaps);
      const file = planeWith(base, pinEdits(base, "dev", "openrouter"));
      const keys = new Map([
        ["OPENROUTER_API_KEY", "test-openrouter-key"],
        ["OPENAI_API_KEY", "test-openai-key"],
      ]);
      // One composition for every move, as `eval:route` composes once a run.
      const llm = createComposition({
        file,
        registry: adapterRegistry,
        production: false,
        readEnv: (name) => keys.get(name),
        fetch: recorder.fetch,
      }).stackFor("dev", { asDeployment: true }).llm;
      const model = effectiveLlmRoute(
        servedPlane(file),
        "dev",
        "openrouter",
        "coordinator"
      ).model;
      const held = new Map<number, number>();
      const wrongCounts: number[] = [];
      for (const failureRate of [0.01, 0.05, 0.1]) {
        rate = failureRate;
        let holds = 0;
        /* oxlint-disable eslint/no-await-in-loop -- One move at a time: the fake vendor's rate and its seeded draws are the move's own. */
        for (let plan = 0; plan < plans; plan += 1) {
          const sentBefore = recorder.requests.length;
          const report = await evaluateRoute({
            llm,
            market: "dev",
            productName: "Test",
            cases: ["tone-with-tools-on"],
            move: true,
            runs: 3,
            now: Date.now,
            route: "coordinator",
            model,
          });
          const caseReport = report.cases[0];
          // Every move is the plan's 46 runs, each one request, and its verdict is the plan's.
          if (
            recorder.requests.length - sentBefore !== movePlan.runs ||
            caseReport?.plan?.runs !== movePlan.runs
          ) {
            wrongCounts.push(plan);
          }
          if (caseReport?.plan?.holds) holds += 1;
          recorder.requests.length = 0;
        }
        /* oxlint-enable eslint/no-await-in-loop */
        held.set(failureRate, holds);
      }
      console.log(
        `route-plan-seam ${JSON.stringify({ seed, plans, held: Object.fromEntries(held) })}`
      );
      expect(wrongCounts).toEqual([]);
    }
  );
});
