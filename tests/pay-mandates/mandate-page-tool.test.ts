/**
 * AP2's trusted surface in the tools (P6; AGB-p6-p7-3): where a market has `ap2Mandates` on, a
 * drafted payment permission's link goes to the person by code and the model hears only that it
 * went; a yes in chat never turns one on there, it sends the page again. Where it is off, the chat
 * flow stays as it was.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as MandatePage from "@agent/lib/commerce/mandate-page";
import { MemoryPaymentBook } from "@core/pay-mandates/ledger";
import { PaymentDesk } from "@core/pay-mandates/desk";
import { mandateSummary } from "@core/pay-mandates/copy";
import { toolContextFor } from "@tests/helpers/tool-context";
import { testCrypto, testSettings } from "./kit";

interface State {
  /** Made fresh for each test, before any tool runs. */
  desk: PaymentDesk | undefined;
  onPage: boolean;
  sent: { id: string; termsHash: string; step: string }[];
}
const state = vi.hoisted((): State => ({
  desk: undefined,
  onPage: true,
  sent: [],
}));

function desk() {
  if (state.desk === undefined) throw new Error("No desk yet.");
  return state.desk;
}

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/purchases", () => ({ readSpendLimits: async () => [] }));
vi.mock("@agent/lib/commerce/buyer", () => ({
  buyerOf: () => ({ turn: {}, userId: "person-page" }),
}));
vi.mock("@agent/lib/messaging/taint", () => ({ slotApproval: () => ({}) }));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: async () => ({
    stack: {},
    ctl: () => ({ market: "us", signal: new AbortController().signal }),
  }),
}));
vi.mock("@agent/lib/commerce/mandate-page", () => ({
  sendMandatePage: async (
    ...[, mandate, step]: Parameters<typeof MandatePage.sendMandatePage>
  ) => {
    state.sent.push({ ...mandate, step });
    return "sent";
  },
}));
vi.mock("@compose/production", async () => {
  const { default: file } = await import("@config/control-plane");
  return {
    paymentDeskFor: async () => state.desk,
    productionComposition: {
      source: {
        effective: async () => ({
          plane: {
            ...file,
            markets: {
              ...file.markets,
              us: {
                ...file.markets.us,
                features: {
                  ...file.markets.us?.features,
                  ap2Mandates: state.onPage,
                },
              },
            },
          },
        }),
      },
    },
  };
});

const { setPaymentMandate, confirmPaymentMandate } =
  await import("@agent/tools/pay_mandates");

const proposal = {
  description: "Dinners at Le Petit",
  payees: [{ id: "https://le-petit.example.test", name: "Le Petit" }],
  currency: "USD",
  per_payment_max_minor: 15_000,
  budget_minor: 40_000,
  kind: "recurring" as const,
  frequency: "MONTHLY" as const,
  expires_at: "2027-02-14T00:00:00Z",
};

beforeEach(() => {
  state.desk = new PaymentDesk({
    book: new MemoryPaymentBook(),
    providers: new Map(),
    crypto: testCrypto(),
    config: testSettings(),
    now: () => Date.parse("2026-11-25T10:00:00Z"),
  });
  state.sent = [];
  state.onPage = true;
});

describe("a payment permission where the market has AP2's own page", () => {
  it("sends its page's link by code, and tells the model nothing it could repeat", async () => {
    const said = await setPaymentMandate.execute(
      proposal,
      toolContextFor({ callId: "set-1" })
    );
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]?.step).toBe("drafted");
    expect(JSON.stringify(said)).not.toContain("/pay/mandate");
    expect(said).not.toHaveProperty("terms_hash");
    const [kept] = await desk().mandatesOf("person-page");
    expect(kept?.status).toBe("draft");
    expect(state.sent[0]?.termsHash).toBe(kept?.termsHash);
  });

  it("never turns one on from a yes in chat: it sends the page again", async () => {
    await setPaymentMandate.execute(
      proposal,
      toolContextFor({ callId: "set-2" })
    );
    const [kept] = await desk().mandatesOf("person-page");
    if (!kept) throw new Error("no draft");
    const said = await confirmPaymentMandate.execute(
      {
        mandate_id: kept.id,
        terms_hash: kept.termsHash,
        summary: mandateSummary(kept),
      },
      toolContextFor({ callId: "confirm-1" })
    );
    expect(said).toMatchObject({ done: false });
    expect(state.sent.map(({ step }) => step)).toEqual(["drafted", "again"]);
    expect((await desk().mandatesOf("person-page"))[0]?.status).toBe("draft");
  });
});

describe("a payment permission where the market does not have it", () => {
  it("keeps the chat's own flow: the summary to send, and the yes turns it on", async () => {
    state.onPage = false;
    const drafted = await setPaymentMandate.execute(
      proposal,
      toolContextFor({ callId: "set-3" })
    );
    expect(drafted).toHaveProperty("terms_hash");
    const [kept] = await desk().mandatesOf("person-page");
    if (!kept) throw new Error("no draft");
    const confirmed = await confirmPaymentMandate.execute(
      {
        mandate_id: kept.id,
        terms_hash: kept.termsHash,
        summary: mandateSummary(kept),
      },
      toolContextFor({ callId: "confirm-2" })
    );
    expect(confirmed).toMatchObject({ done: true });
    expect(state.sent).toEqual([]);
  });
});
