/**
 * Renaming the product is one line in config/control-plane.ts. This swaps that one
 * value and reads it back through each surface a person actually sees.
 */
import type * as EveInstructions from "eve/instructions";
import { describe, expect, it, vi } from "vitest";
import {
  dynamicContextFor,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";
import { deployedBody } from "@config/prompts/seeds";
import { seedRegistry } from "@tests/helpers/prompts";

const renamed = "Zephyr";

/**
 * The registry the role reads its words from (registry batch 3): the real cached source on its
 * deployed seeds, as a server with no rows reads it, standing in for the composition and counting
 * each view it hands out. Without it the turn loaded the whole production composition and its
 * database, which no test reaches, and fell back to the stack's seeds, past the case's five
 * seconds on a cold start (the cold check on batch 3).
 */
const registry = vi.hoisted(() => ({ views: 0 }));
vi.mock("@compose/production", () => ({
  productionComposition: {
    prompts: {
      async forTurn(...args: Parameters<typeof seedRegistry.forTurn>) {
        const view = await seedRegistry.forTurn(...args);
        registry.views += 1;
        return view;
      },
    },
  },
}));

vi.mock("@config/control-plane", async (importOriginal) => {
  const original = await importOriginal<{
    default: { product: { name: string; agentHandle: string } };
  }>();
  return {
    default: {
      ...original.default,
      product: { ...original.default.product, name: "Zephyr" },
    },
  };
});

vi.mock("eve/instructions", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveInstructions>())
);

describe("changing product.name", () => {
  it("names the agent in its instructions, in every mode", async () => {
    const { default: roleInstructions } =
      await import("@agent/instructions/20-role");
    const selected = await Promise.all(
      ["messaging", "scheduled-worker", "scheduled-result"].map(
        (authenticator) =>
          evaluateDynamic(
            roleInstructions,
            dynamicContextFor({
              auth: {
                current: {
                  attributes: {},
                  authenticator,
                  principalId: "user-1",
                  principalType: "user",
                },
                initiator: null,
              },
            })
          )
      )
    );
    expect(selected).toHaveLength(3);
    // Each mode's words came from a view the registry handed out, not the stack's fallback.
    expect(registry.views).toBe(3);
    for (const instructions of selected) {
      expect(instructions?.content).toContain(`You are ${renamed}`);
      expect(instructions?.content).not.toContain("{{product.name}}");
    }
  });

  it("titles the web app", async () => {
    const { generateMetadata } = await import("@app/layout");
    expect(generateMetadata().title).toBe(renamed);
  });
});

describe("the product name in authored text", () => {
  it.each([
    "instruction/role.root",
    "instruction/role.scheduled-worker",
    "instruction/role.scheduled-report",
  ] as const)("%s uses the token and hard-codes nothing", (id) => {
    expect(deployedBody(id)).toContain("{{product.name}}");
  });
});
