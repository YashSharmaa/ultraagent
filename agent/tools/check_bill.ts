/**
 * The sums of a bill read off a photo, redone in code (I-13, decision FI17). The model reads each
 * line as printed, and code checks it: each line's quantity times its rate, a line billed twice,
 * the lines against the subtotal, the tax against its rate, the total, and the due date against
 * the terms, with the corrected total in whole cents. The same rules a PDF's words get.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { moneyDesk } from "@config/money";
import { billArithmetic } from "@core/documents/invoice";
import type { BillSums } from "@core/documents/invoice";
import { billLinesSchema, billText } from "@core/turn/bills";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { keepDraftOffer } from "@agent/lib/messaging/offers";
import { traceMetric } from "@agent/lib/messaging/trace";
import { withJobsAnswered } from "@agent/lib/orchestration/start";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { registeredTool } from "@agent/lib/registry/define";

/** The GST slabs in force, which a rate read off a photo is held to (MD2). */
const india = moneyDesk.invoiceTax.in;
const gstSlabsBp = india?.kind === "gst-india" ? india.ratesBp : undefined;

/**
 * Its sums cannot be redone, which is no reason to ask for the file again: a bill or a PDF that
 * shows only a total is said as printed.
 */
const billUncheckedNote =
  "Its sums can't be redone from this: that takes at least two lines and a subtotal or a total. If it shows more lines than you gave, give them all again. If not, tell them what it shows as printed, such as its total and its due date, and that there were no lines to check. Never add it up yourself.";

/** What the sums came to, as the code `bill.check` counts (B3X4): never a figure or a line. */
function billCheckOutcome(sums: BillSums | undefined) {
  if (sums === undefined) return "too_few";
  if (sums.outcome === "abstained") return "abstained";
  return sums.differences > 0 ? "differences" : "clear";
}

/**
 * Who sent the bill, as a name a note can be addressed to (OM-3): letters and digits with the few
 * marks a business name uses, short, with no address or link in it. Anything else names nobody,
 * and then nothing is offered.
 */
function partyOf(supplier: string | undefined) {
  if (supplier === undefined) return undefined;
  const name = supplier.normalize("NFKC").replaceAll(/\s+/gu, " ").trim();
  return name.length > 0 &&
    name.length <= 60 &&
    name.split(" ").length <= 6 &&
    /\p{L}/u.test(name) &&
    /^[\p{L}\p{M}\p{N} .,&'()-]+$/u.test(name)
    ? name
    : undefined;
}

/**
 * The one offer after a difference was found, to draft the note to the bill's sender (OM-3, ruling
 * E6), kept on the turn so a bare yes runs it. Only in their own chat, only where the bill names
 * who sent it, once an answer.
 */
async function draftOffer(
  sums: BillSums,
  supplier: string | undefined,
  turn: ReturnType<typeof turnAttributes>
) {
  const party = partyOf(supplier);
  if (
    sums.outcome !== "checked" ||
    sums.differences === 0 ||
    party === undefined ||
    turn === undefined ||
    turn.inGroup === true
  ) {
    return undefined;
  }
  const { plane } = await productionComposition.source.effective();
  return keepDraftOffer({
    conversationId: turn.conversationId,
    turnKey: turn.turnKey,
    label: `note to ${party}`,
    line: plane.copy.commerce.billDraftOffer.replaceAll("{{party}}", party),
    slots: { draft: "a note asking them to correct the bill", party },
  });
}

const checkBill = registeredTool("tool/check-bill", {
  inputSchema: billLinesSchema.extend({
    // Its length is held where it is read (`partyOf`), so the tool's schema stays short (K10).
    supplier: z.string().optional(),
  }),
  async execute(bill, context) {
    const sums = billArithmetic(billText(bill), { gstSlabsBp });
    const turn = turnAttributes(context.session.auth);
    traceMetric("bill.check", 1, {
      outcome: billCheckOutcome(sums),
      market: turn?.market,
    });
    const offer =
      sums === undefined
        ? undefined
        : await draftOffer(sums, bill.supplier, turn);
    const result =
      sums?.outcome !== "checked"
        ? {
            checked: false,
            note:
              sums === undefined
                ? billUncheckedNote
                : `${sums.note} If a line was read wrong, give them all again. If not, tell them what it shows as printed and that its sums could not be checked. Never add it up yourself.`,
          }
        : {
            checked: true,
            sums: sums.note,
            // The sum as one line, from the same figures (OM-4): what makes a total trusted.
            working: sums.working,
            offer,
            note: `Answer from this, in their language: every difference it found, then the corrected total with its cents, and what to check before paying. Keep every figure exactly. A difference that is only a line you left out or misread is yours, not the bill's: call check_bill again with every line as printed. Never mention this check or how you read the bill.${sums.working === undefined ? "" : " Put working in that answer, as written, so they see the sum."}${offer === undefined ? "" : " End your reply with offer, in their language, as its one question: ask nothing else, and a Yes button goes under it."}`,
          };
    // A job this turn started for the same ask ends here, and the model hears so (OX3).
    return result.checked
      ? withJobsAnswered(
          turn,
          { callId: context.callId, name: "check_bill" },
          result
        )
      : result;
  },
});

export default defineDynamic((context) =>
  resolveModeTools(context, { interactive: { check_bill: checkBill } })
);
