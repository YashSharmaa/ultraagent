/**
 * Cold audit 116: revoke_payment_mandate said "Stopped. Nothing more is paid under it." whatever
 * the processor did with a debit already asked for. It now passes the turn's ctl to the desk, and
 * says that only when the desk stopped it there too; otherwise it says what may still go through.
 */
import { describe, expect, it, vi } from "vitest";
import type { Ctl } from "@core/ports/common";
import { toolContextFor } from "@tests/helpers/tool-context";

interface State {
  stopped: boolean;
  ctls: Ctl[];
}
const state = vi.hoisted((): State => ({ stopped: true, ctls: [] }));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@agent/lib/commerce/buyer", () => ({
  buyerOf: () => ({ turn: {}, userId: "person-1" }),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  slotApproval: () => ({}),
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: async () => ({
    stack: {},
    ctl: () => ({ market: "in", signal: new AbortController().signal }),
  }),
}));
vi.mock("@compose/production", () => ({
  paymentDeskFor: async () => ({
    revokeMandate: async (
      _input: { readonly personRef: string; readonly mandateId: string },
      ctl: Ctl
    ) => {
      state.ctls.push(ctl);
      return { kind: "revoked", stopped: state.stopped };
    },
  }),
}));

const { revokePaymentMandate } = await import("@agent/tools/pay_mandates");

async function revoke() {
  return revokePaymentMandate.execute(
    { mandate_id: "mandate-1" },
    toolContextFor({ callId: "revoke-1" })
  );
}

describe("stopping a payment permission", () => {
  it("says nothing more is paid only when the processor took the stop", async () => {
    state.stopped = true;
    expect(await revoke()).toEqual({
      done: true,
      say: "Stopped. Nothing more is paid under it.",
    });
    expect(state.ctls).toEqual([expect.objectContaining({ market: "in" })]);
  });

  it("says a debit already on its way may still go through when it did not", async () => {
    state.stopped = false;
    const said = await revoke();
    expect(said).toMatchObject({ done: true });
    expect(JSON.stringify(said)).not.toContain("Nothing more is paid");
    expect(JSON.stringify(said)).toContain("may still go through");
  });
});
