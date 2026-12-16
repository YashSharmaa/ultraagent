/**
 * An acknowledgement is not an answer, measured on the real decision layer (ae-r1's measure): the
 * one typed question an errand's placed reply gets, over the 210 reply cases, tuned half and
 * held-out half reported apart. Target: 98% or more of acknowledgements read as acknowledgements,
 * and zero real answers read as something that is never told (an answer, a partial answer, an ask
 * or a refusal all notify; only an acknowledgement or an away notice is quiet). It costs money and
 * needs a key, so it runs only when asked, at most `ERRAND_KINDS_LIMIT` cases a half where set
 * (about 160 quick questions in all, a few cents):
 *
 *   LIVE=1 [ERRAND_KINDS_LIMIT=40] pnpm exec vitest run tests/live/errand-kinds.test.ts
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { errandMail } from "@config/settings";
import type { Ctl } from "@core/ports/common";
import {
  errandKindOf,
  errandReplyInput,
  errandReplyQuestions,
} from "@core/monitors/errand";
import {
  heldOutReplies,
  tunedReplies,
} from "@core/monitors/tests/errand-replies";
import type { ReplyCase } from "@core/monitors/tests/errand-replies";

// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- A live test is switched on from the shell that runs it.
const { LIVE, OPENAI_API_KEY, ERRAND_KINDS_LIMIT } = process.env;
const enabled = LIVE === "1" && Boolean(OPENAI_API_KEY);

function control(): Ctl {
  return { market: "dev", signal: AbortSignal.timeout(30_000) };
}

function realStack() {
  return createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    readEnv: (name) => (name === "OPENAI_API_KEY" ? OPENAI_API_KEY : undefined),
    fetch: (input, init) => fetch(input, init),
  }).stackFor("dev");
}

const quiet = new Set(["acknowledged", "away"]);

describe.skipIf(!enabled)("errand reply kinds, for real", () => {
  it(
    "reads acknowledgements as acknowledgements and never leaves an answer untold",
    { timeout: 900_000 },
    async () => {
      const stack = realStack();
      const limit = Number(ERRAND_KINDS_LIMIT ?? "0") || undefined;
      const report: Record<
        string,
        { acks: number; acksRight: number; owed: number; untold: number }
      > = {};
      for (const [half, cases] of [
        ["tuned", tunedReplies],
        ["held_out", heldOutReplies],
      ] as const) {
        const picked = cases
          .filter(
            (item: ReplyCase) =>
              item.expect.kind !== "none" && item.expect.kind !== "bounce"
          )
          .slice(0, limit);
        const tally = { acks: 0, acksRight: 0, owed: 0, untold: 0 };
        /* oxlint-disable eslint/no-await-in-loop -- One question at a time, inside the cap. */
        for (const item of picked) {
          const questions = errandReplyQuestions(seedPrompts);
          const answered = await stack.llm
            .decide(
              {
                route: "triage",
                family: "message",
                input: errandReplyInput(item.message),
                questions,
                oneJudgment: questions,
              },
              control()
            )
            .then(({ answers }) => answers)
            .catch(() => undefined);
          const kind = errandKindOf(answered, errandMail.kindSureFrom);
          if (item.expect.kind === "acknowledged") {
            tally.acks += 1;
            if (kind === "acknowledged") tally.acksRight += 1;
          } else if (!quiet.has(item.expect.kind)) {
            tally.owed += 1;
            if (quiet.has(kind)) tally.untold += 1;
          }
        }
        /* oxlint-enable eslint/no-await-in-loop */
        report[half] = tally;
      }
      // The numbers, for the round's notes.
      console.log(JSON.stringify(report));
      for (const tally of Object.values(report)) {
        expect(tally.untold).toBe(0);
        expect(
          tally.acksRight / Math.max(1, tally.acks)
        ).toBeGreaterThanOrEqual(tally.acks === 0 ? 0 : 0.98);
      }
    }
  );
});
