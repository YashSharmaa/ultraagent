/**
 * TypeSafe for real, on what a fake server can only assume: these are the bytes it speaks, the
 * pinned model still answers as itself, and the bundle fits. It costs a fraction of a cent.
 *
 *   LIVE=1 TYPESAFE_API_KEY=... pnpm exec vitest run tests/live/typesafe
 */
import { describe, expect, it } from "vitest";
import { typesafeDefinition } from "@adapters/llm/typesafe/definition";
import controlPlane from "@config/control-plane";
import { effectiveLlmRoute } from "@core/control-plane/chain";
import type { CallUsage } from "@core/ports/common";
import { messageBundle, triageQuestions } from "@core/turn/questions";
import { interpretTriage } from "@core/turn/triage";
import { seedPrompts } from "@tests/helpers/prompts";

// oxlint-disable-next-line eslint/no-restricted-properties -- A live test reads the key of the vendor it calls.
const { env } = process;
const key = env.LIVE === "1" ? env.TYPESAFE_API_KEY : undefined;

describe.skipIf(!key)("TypeSafe, live", () => {
  it("answers the whole bundle on the pinned model, and accounts for it", async () => {
    const usage: CallUsage[] = [];
    const port = typesafeDefinition.create({
      env: { TYPESAFE_API_KEY: key },
      fetch,
      now: Date.now,
      routeFor: (route, market) =>
        effectiveLlmRoute(controlPlane, market, "typesafe", route),
    });
    const result = await port.decide(
      {
        route: "triage",
        input: [
          {
            role: "user",
            content: [{ type: "text", text: "weather in pune tomorrow?" }],
          },
        ],
        questions: triageQuestions(seedPrompts),
        oneJudgment: messageBundle(seedPrompts, {
          crisis: true,
          age: true,
          stop: true,
        }),
      },
      {
        market: "dev",
        signal: AbortSignal.timeout(10_000),
        account: (one) => usage.push(one),
      }
    );
    expect(result.model).toBe("jev-1.14.0");
    expect(result.asked).toBe("one_judgment");
    expect(interpretTriage(result).route).toBe("tools");
    expect(usage[0]?.state).toBe("finished");
    expect(usage[0]?.inputTokens).toBeGreaterThan(0);
  });
});
