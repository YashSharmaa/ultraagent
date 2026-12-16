/**
 * "What can you do?" lists voice replies where a market really sends them (finding 244; decision
 * VR2): at `internal` with the switch on, as the guide does, and not elsewhere. The stack, the
 * routing and the market's switches are the boundaries faked.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ToolContext } from "eve/tools";
import { seedRegistry } from "@tests/helpers/prompts";
import { toolContextFor } from "@tests/helpers/tool-context";

interface Seen {
  status: "internal" | "beta";
}
const seen = vi.hoisted((): Seen => ({ status: "internal" }));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  const us = plane.markets.us;
  const marketNow = () => ({
    ...us,
    status: seen.status,
    features: { ...us?.features, voiceReplies: true },
  });
  return {
    productionComposition: {
      // The real registry on its deployed seeds: what it can do is worded as production words it.
      get prompts() {
        return seedRegistry;
      },
      source: {
        get latest() {
          return {
            plane: {
              ...plane,
              markets: { ...plane.markets, us: marketNow() },
            },
          };
        },
        effective: async () => ({ plane }),
      },
    },
  };
});
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: async () => ({
    stack: {
      available: async () => true,
      authorize: async () => ({ outcome: "allow" }),
    },
    ctl: () => ({ market: "us", signal: new AbortController().signal }),
    routing: { market: "us" },
  }),
}));

const { whatICanDo } = await import("@agent/tools/capabilities");

const voice =
  'answer with a voice note when they ask, such as "say it as a voice note"';

async function onMyOwn() {
  const context: ToolContext = toolContextFor({});
  const answer = z
    .looseObject({ on_my_own: z.array(z.string()) })
    .parse(await whatICanDo.execute({}, context));
  return answer.on_my_own;
}

describe("voice replies in what it can do (finding 244)", () => {
  it("are offered at internal with the switch on", async () => {
    seen.status = "internal";
    expect(await onMyOwn()).toContain(voice);
  });

  it("are not offered where the market stands above internal", async () => {
    seen.status = "beta";
    expect(await onMyOwn()).not.toContain(voice);
  });
});
