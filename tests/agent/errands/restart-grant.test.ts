/**
 * tools-1 (cold audit, 2026-11-18): a restarted worker's tools were every tool the gate did not
 * deny, but the gate refuses a tool that is not irreversible on `require_approval` (AF5), so under
 * a tightened rule the worker was handed a reversible tool it could never use. Only an allowed
 * tool, or an irreversible one that keeps its own question, is granted.
 */
import { describe, expect, it, vi } from "vitest";
import type { Ctl } from "@core/ports/common";

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }), latest: { plane } },
    },
  };
});
vi.mock("@db", () => ({ db: {} }));

const { grantForKind } = await import("@agent/lib/errands/restart");

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

function stackWhere(
  outcome: (effectClass: string) => string
): Parameters<typeof grantForKind>[0] {
  // SAFETY: grantForKind reads only authorize and available of the stack.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the two it reads.
  return {
    authorize: async (action: { readonly effectClass: string }) => ({
      outcome: outcome(action.effectClass),
      reasons: [],
    }),
    available: async () => true,
  } as never;
}

describe("a restarted worker's tools", () => {
  it("leave out a reversible tool a tightened rule would ask about", async () => {
    const tightened = stackWhere((effectClass) =>
      effectClass === "read" ? "allow" : "require_approval"
    );
    const granted = await grantForKind(tightened, ctl, "research");
    expect(granted).toContain("web_search");
    expect(granted).not.toContain("make_document");
  });

  it("keep it where the market allows it", async () => {
    const open = stackWhere(() => "allow");
    expect(await grantForKind(open, ctl, "research")).toContain(
      "make_document"
    );
  });
});
