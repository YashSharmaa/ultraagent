/**
 * Payment rails behind the market's chain. Which rail serves is settled before anyone is asked,
 * because the yes is bound to it, and every later step goes to that rail alone, re-decided each
 * time, so a kill reaches a purchase already under way. Each step leaves its row: the intent
 * before any rail hears of it, and the store's receipt once it comes back.
 */
import type { PaymentMode } from "@core/control-plane/types";
import { receiptMismatches } from "@core/commerce/rules";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type {
  HandOffPayment,
  Purchase,
  RailReceipt,
  RailStart,
  RailState,
} from "@core/ports/payments";
import type { PortGate } from "../gate";

export interface GatedPayments {
  /**
   * A payment link a store's page offers, read by the first rail this market may use whose format
   * it is (FN5), or nothing: a market with no such rail reads none.
   */
  readHandOff(link: string, ctl: Ctl): Promise<HandOffPayment | undefined>;
  /** The link that opens the person's own app on this payment, by this market's rail (FN6). */
  handOffLink(payment: HandOffPayment, ctl: Ctl): Promise<string | undefined>;
  /** The first rail this market may use that can take this purchase, or nothing. */
  railFor(
    purchase: Omit<Purchase, "approvalHash" | "idempotencyKey">,
    ctl: Ctl
  ): Promise<{ readonly rail: string; readonly mode: PaymentMode } | undefined>;
  start(rail: string, purchase: Purchase, ctl: Ctl): Promise<RailStart>;
  status(
    rail: string,
    railRef: string,
    purchase: Purchase,
    ctl: Ctl
  ): Promise<RailState>;
  finish(
    rail: string,
    railRef: string,
    purchase: Purchase,
    ctl: Ctl
  ): Promise<RailReceipt>;
  cancel(
    rail: string,
    railRef: string,
    purchase: Purchase,
    ctl: Ctl
  ): Promise<void>;
}

/** A store's receipt that is not for what was approved is not a receipt for it. */
class ReceiptMismatchError extends PortError {
  constructor() {
    super(
      "payments.receipt_mismatch",
      "The store's receipt does not match what was approved."
    );
    this.name = "ReceiptMismatchError";
  }
}

export function gatedPaymentsPort(gate: PortGate): GatedPayments {
  const fields = async (purchase: Purchase, rail: string, ctl: Ctl) => ({
    actor: { kind: "agent" as const },
    subject: ctl.correlationHash,
    market: ctl.market,
    adapter: rail,
    effectClass: "irreversible" as const,
    traceId: ctl.trace?.traceId,
    policyVersion: await gate.policyVersion(),
    target: { kind: "purchase", id: purchase.approvalHash },
    money: true,
    detail: {
      amountMinor: purchase.total.amountMinor,
      currency: purchase.total.currency,
      payee: purchase.merchant.name.slice(0, 200),
      domain: new URL(purchase.merchant.origin).hostname,
    },
  });
  return {
    async readHandOff(link, ctl) {
      const seats = await gate.seats("payments", {}, ctl).catch(() => []);
      for (const seat of seats) {
        const read = seat.port().readHandOff?.(link);
        if (read) return read;
      }
      return undefined;
    },
    async handOffLink(payment, ctl) {
      const seats = await gate.seats("payments", {}, ctl).catch(() => []);
      for (const seat of seats) {
        const link = seat.port().handOffLink?.(payment);
        if (link) return link;
      }
      return undefined;
    },
    async railFor(purchase, ctl) {
      const seats = await gate.seats("payments", {}, ctl).catch(() => []);
      for (const seat of seats) {
        const mode = gate.paymentModeOf(seat.adapter);
        if (mode && seat.port().accepts(purchase)) {
          return { rail: seat.adapter, mode };
        }
      }
      return undefined;
    },
    start: (rail, purchase, ctl) =>
      gate.pinned("payments", rail, {}, ctl, async (port) => {
        const row = await fields(purchase, rail, ctl);
        // Money starts to move past here. With no row, no rail hears of it.
        await gate.ledger.require({
          ...row,
          type: "purchase.intent_created",
          dedupeKey: `purchase:intent:${purchase.idempotencyKey}`,
        });
        const started = await port.start(purchase, ctl);
        await gate.ledger.record({
          ...row,
          type:
            started.kind === "pay_on_device"
              ? "purchase.handoff_sent"
              : "purchase.submitted",
          reasonCode:
            started.kind === "pay_on_device"
              ? `handoff_${started.what}`
              : "awaiting_wallet_approval",
          dedupeKey: `purchase:started:${purchase.idempotencyKey}`,
        });
        return started;
      }),
    status: (rail, railRef, purchase, ctl) =>
      gate.pinned("payments", rail, {}, ctl, (port) =>
        port.status(railRef, purchase, ctl)
      ),
    finish: (rail, railRef, purchase, ctl) =>
      gate.pinned("payments", rail, {}, ctl, async (port) => {
        const row = await fields(purchase, rail, ctl);
        await gate.ledger.require({
          ...row,
          type: "purchase.credential_issued",
          dedupeKey: `purchase:credential:${purchase.idempotencyKey}`,
        });
        let receipt: RailReceipt;
        try {
          receipt = await port.finish(railRef, purchase, ctl);
        } catch (error) {
          await gate.ledger.record({
            ...row,
            type: "purchase.failed",
            reasonCode: error instanceof PortError ? error.code : "rail_failed",
            dedupeKey: `purchase:failed:${purchase.idempotencyKey}`,
          });
          throw error;
        }
        const matches =
          receiptMismatches(
            { total: purchase.total, merchantOrigin: purchase.merchant.origin },
            receipt
          ).length === 0;
        await gate.ledger.require({
          ...row,
          type: matches ? "purchase.confirmed" : "purchase.failed",
          reasonCode: matches ? "receipt_matches" : "receipt_mismatch",
          detail: {
            amountMinor: receipt.total.amountMinor,
            currency: receipt.total.currency,
            payee: purchase.merchant.name.slice(0, 200),
            domain: new URL(receipt.merchantOrigin).hostname,
          },
          dedupeKey: `purchase:receipt:${purchase.idempotencyKey}`,
        });
        if (!matches) throw new ReceiptMismatchError();
        return receipt;
      }),
    cancel: (rail, railRef, purchase, ctl) =>
      gate.pinned("payments", rail, {}, ctl, (port) =>
        port.cancel(railRef, purchase, ctl)
      ),
  };
}
