/**
 * A turn is counted in the capture funnel once (MF14), even when it settles twice. The burst
 * ledger's follow-up (OA-2) runs as a continuation of the same turn, so the turn's row settles a
 * second time, after the ledger has tagged it `burst_rest`; a held reply's rerun is the other such
 * case, and is counted when the rerun ends. Both rows are made up; the database reads are stand-ins
 * and `settleTurn` is the product's own.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { burstRestTag } from "@agent/lib/messaging/burst-ledger";

interface Seen {
  readonly captured: Readonly<Record<string, string>>[];
  tags: Readonly<Record<string, string>>;
}

const seen = vi.hoisted((): Seen => ({ captured: [], tags: {} }));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      channel: { stopWorking: async () => undefined },
    }),
    source: { effective: async () => ({ plane: {} }) },
  },
}));
vi.mock("@agent/lib/memory/capture", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  countCaptureOf: async (
    _turn: TurnAttributes,
    tags: Readonly<Record<string, string>>
  ) => {
    seen.captured.push(tags);
  },
}));
vi.mock("@db/services/messaging", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  turnDeliveryState: async () => ({
    delivered: true,
    answered: true,
    replied: false,
    droppedAsStale: false,
    answeredFromRecord: false,
    apologized: false,
  }),
  readConversationTurn: async () => ({
    stages: { webhook: 1, delivered: 2 },
    tags: seen.tags,
  }),
  settleConversationTurn: async () => [],
  turnHasHeldBack: async () => true,
}));

const { settleTurn } = await import("@agent/lib/messaging/outbound");

const turn: TurnAttributes = {
  turnKey: "turn-made-up-1",
  conversationId: "c-made-up",
  market: "dev",
  channel: "telegram",
  route: "tools",
  inboundId: 1n,
  subjectHash: "s-made-up",
  // Nothing rides after a crisis turn's reply, so the settle stops at what this test reads.
  crisis: true,
  conversation: { channel: "telegram", conversationId: "made-up" },
};

async function settle() {
  await settleTurn(turn, { outcome: "completed", workRan: false }).catch(
    () => undefined
  );
  // The count is fired and not awaited: let it land.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("a turn counts once in the capture funnel", () => {
  beforeEach(() => {
    seen.captured.length = 0;
  });

  it("counts a turn's one settle", async () => {
    seen.tags = { states_fact: "1" };
    await settle();
    expect(seen.captured).toHaveLength(1);
  });

  it("does not count the second settle after the burst ledger's follow-up", async () => {
    seen.tags = { states_fact: "1", [burstRestTag]: "2" };
    await settle();
    expect(seen.captured).toHaveLength(0);
  });

  it("does not count a turn whose words they asked to have erased", async () => {
    seen.tags = { states_fact: "1", erasure_requested: "all" };
    await settle();
    expect(seen.captured).toHaveLength(0);
  });
});
