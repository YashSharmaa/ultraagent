/**
 * Paying someone, finished on the person's own phone (founder decision N5, not decided; decisions
 * FN5 and FN6). Nothing here moves money and nothing holds a card: a UPI payment opens their UPI
 * app, where they approve it with their PIN, and PayID or BPAY details are copy buttons for their
 * own bank's app. Offered only where `moneyLastMile` is on (the tools table): at `internal`, for
 * the founders and the testers beside them (EON3), and nowhere a market opens. Every value that did not come from them is asked about,
 * with the value shown (`slotApproval`), since a forwarded bill can carry a scammer's details. Over
 * a cap they agreed with someone in their circle, nothing reaches them before that person's tap
 * (9A's second yes, decision XJ2).
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import {
  dollars,
  isPayeeAddress,
  readBpay,
  readPayId,
  rupees,
  upiMostMinor,
} from "@core/commerce/last-mile";
import type { ButtonRows } from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { conversationUserId } from "@db/services/files";
import { secondYesFor, secondYesNote } from "@agent/lib/circles/approvals";
import { handUpiPayment } from "@agent/lib/commerce/pay-links";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { slotApproval } from "@agent/lib/messaging/taint";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { registeredTool } from "@agent/lib/registry/define";

const upiSchema = z.strictObject({
  payee_address: z.string().trim().min(3).max(320),
  payee_name: z.string().trim().min(1).max(50),
  amount_minor: z.number().int().positive().max(upiMostMinor),
  note: z.string().trim().max(50).optional(),
});
type UpiInput = z.infer<typeof upiSchema>;

const notHere = {
  handed: false,
  message: "This only works in a conversation with the person themselves.",
};

export const payByUpi = registeredTool("tool/pay-by-upi", {
  availableInSubagents: false,
  inputSchema: upiSchema,
  approval: slotApproval<UpiInput>("pay_by_upi", {
    ask: (input, notes) =>
      `Okay to send you a UPI link to pay ${input.payee_name} (${input.payee_address}) ${rupees(input.amount_minor)}?${notes ? ` ${notes}` : ""}`,
  }),
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) return notHere;
    const userId = await conversationUserId(db, turn.conversationId);
    if (!userId) return notHere;
    if (!isPayeeAddress(input.payee_address)) {
      return {
        handed: false,
        message:
          "That is not a UPI ID (name@bank). Ask them for the payee's UPI ID.",
      };
    }
    // Over a cap they agreed with someone in their circle, it waits for that person's tap too,
    // bound to this UPI ID and this amount, before the link reaches them (9A, CR10; XJ2).
    const second = await secondYesFor({
      userId,
      conversationId: turn.conversationId,
      payee: input.payee_address,
      what: `UPI payment to ${input.payee_name}${input.note ? ` for ${input.note}` : ""}`,
      amountMinor: input.amount_minor,
      currency: "INR",
      subjectHash: turn.subjectHash,
      market: turn.market,
      now: Date.now(),
    });
    if (second.outcome === "waiting" || second.outcome === "declined") {
      return { handed: false, message: secondYesNote(second) };
    }
    const handed = await handUpiPayment({
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      userId,
      subjectHash: turn.subjectHash,
      key: `${turn.turnKey}:upi:${input.payee_address}:${String(input.amount_minor)}`,
      turnKey: turn.turnKey,
      payment: {
        payeeAddress: input.payee_address,
        payeeName: input.payee_name,
        amountMinor: input.amount_minor,
        currency: "INR",
        note: input.note,
      },
      source: { kind: "their_words" },
    });
    return {
      handed: handed.sent,
      say: handed.sent
        ? "The UPI link is with them already. Add nothing about it, or one short line at most: nothing is paid until they approve it in their app."
        : "It did not reach them. Say it went wrong, in a line.",
    };
  },
});

const billSchema = z.strictObject({
  payee: z.string().trim().min(1).max(80),
  payid: z.string().trim().max(200).optional(),
  bpay_biller_code: z.string().trim().max(20).optional(),
  bpay_reference: z.string().trim().max(40).optional(),
  amount_minor: z.number().int().positive().max(100_000_000).optional(),
});
type BillInput = z.infer<typeof billSchema>;

export const billPayButtons = registeredTool("tool/bill-pay-buttons", {
  availableInSubagents: false,
  inputSchema: billSchema,
  approval: slotApproval<BillInput>("bill_pay_buttons", {
    ask: (input, notes) =>
      `Okay to give you ${input.payid ? `PayID ${input.payid}` : `BPAY biller ${input.bpay_biller_code ?? ""}, reference ${input.bpay_reference ?? ""}`} to pay ${input.payee}${input.amount_minor ? ` ${dollars(input.amount_minor)}` : ""}?${notes ? ` ${notes}` : ""}`,
  }),
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) return { sent: false, message: notHere.message };
    const copy = controlPlane.copy.commerce;
    const named = (text: string) =>
      fillName(controlPlane, text)
        .replaceAll("{{payee}}", input.payee)
        .replaceAll(
          "{{amount}}",
          input.amount_minor ? ` ${dollars(input.amount_minor)}` : ""
        );
    const amount = input.amount_minor
      ? [
          {
            kind: "copy" as const,
            label: named(copy.copyAmount),
            value: (input.amount_minor / 100).toFixed(2),
          },
        ]
      : [];
    let words: string;
    let buttons: ButtonRows;
    if (input.payid) {
      const payId = readPayId(input.payid);
      if (!payId) {
        return {
          sent: false,
          message:
            "That is not a PayID (an email, an Australian mobile, an ABN or an organisation ID). Check the bill.",
        };
      }
      words = named(copy.billPayId);
      buttons = [
        [{ kind: "copy", label: named(copy.copyPayId), value: payId.id }],
        amount,
      ];
    } else {
      const bpay = readBpay(
        input.bpay_biller_code ?? "",
        input.bpay_reference ?? ""
      );
      if (!bpay) {
        return {
          sent: false,
          message:
            "That is not a BPAY biller code and reference (digits only, as the bill prints them). Check the bill.",
        };
      }
      words = named(copy.billBpay);
      buttons = [
        [
          {
            kind: "copy",
            label: named(copy.copyBiller),
            value: bpay.billerCode,
          },
          {
            kind: "copy",
            label: named(copy.copyReference),
            value: bpay.reference,
          },
        ],
        amount,
      ];
    }
    // An amount over a cap they agreed with someone in their circle waits for that person's tap,
    // bound to this payee and amount, as a UPI link does (9A, CR10; XJ2).
    if (input.amount_minor !== undefined) {
      const userId = await conversationUserId(db, turn.conversationId);
      if (!userId) return { sent: false, message: notHere.message };
      const second = await secondYesFor({
        userId,
        conversationId: turn.conversationId,
        payee:
          input.payid ??
          `BPAY ${input.bpay_biller_code ?? ""} ${input.bpay_reference ?? ""}`,
        what: `a bill from ${input.payee}`,
        amountMinor: input.amount_minor,
        currency: "AUD",
        subjectHash: turn.subjectHash,
        market: turn.market,
        now: Date.now(),
      });
      if (second.outcome === "waiting" || second.outcome === "declined") {
        return { sent: false, message: secondYesNote(second) };
      }
    }
    const sent = await sendOwed({
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subjectHash: turn.subjectHash,
      key: `${turn.turnKey}:bill-pay:${context.callId}`,
      turnKey: turn.turnKey,
      body: "[bill pay details]",
      bubbles: [words],
      buttons: buttons.filter((row) => row.length > 0),
    });
    return {
      sent: sent === "landed",
      say:
        sent === "landed"
          ? "The details are with them, as copy buttons. Add nothing about them."
          : "It did not reach them. Say it went wrong, in a line.",
    };
  },
});

export default defineDynamic((context) =>
  resolveModeTools(context, {
    interactive: {
      pay_by_upi: payByUpi,
      bill_pay_buttons: billPayButtons,
    },
  })
);
