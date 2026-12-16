/**
 * Their invoices (MY-03; decisions MO5, MO6 and MO9). An invoice is made from our own template in
 * the document port, never from cells a model typed: the model gives the client, the lines, the
 * rate and their details as it heard them, and every figure is worked out in code
 * (`core/money/invoice.ts`), drawn, then read back from the made PDF by a parser that had no part
 * in writing it; one figure missing and nothing goes. The UPI QR code their client scans holds the
 * market's own rail's link (`handOffLink`). The PDF goes to them in the chat; it is theirs to send.
 *
 * A chaser comes the day after it was due if it is not marked paid, then weekly, three at most,
 * each shown in its exact words and sent to the client only on [Send].
 */
import { createHash } from "node:crypto";
import { productionComposition } from "@compose/production";
import { moneyDesk as moneyConfig } from "@config/money";
import { makeQrCode } from "@core/commerce/qr/encode";
import { chaserMessage, nextChaseAt } from "@core/money/chasers";
import {
  invoiceFigures,
  invoiceNumber,
  missingFromReadBack,
  rowsMissingFromReadBack,
} from "@core/money/invoice";
import type { InvoiceLineAsk, InvoiceRefusal } from "@core/money/invoice";
import { invoiceSaid, invoiceSheet } from "@core/money/invoice-sheet";
import { addDays, isoDayOf } from "@core/money/model";
import type { ConversationRef } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type { MoneyClient, MoneySeller } from "@db/schema/money";
import {
  claimChase,
  invoicesToChase,
  keepInvoice,
  setSeller,
  takeInvoiceSequence,
} from "@db/services/money";
import { keepMadeFile, landed, sendMadeFile } from "@agent/lib/documents/files";
import { reachPerson } from "@agent/lib/messaging/proactive";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { ensureDesk } from "./desk";
import { placeOf } from "./place";
import { chaserOf, invoicePdfOf } from "./invoice-file";
import { chaserButtons } from "./taps";

type Stack = ReturnType<typeof productionComposition.stackFor>;

export interface InvoiceAskInput {
  readonly owner: {
    readonly userId: string;
    readonly conversationId: string;
    readonly conversation: ConversationRef;
    readonly market: string;
    readonly subjectHash: string;
    readonly turnKey: string;
  };
  readonly stack: Stack;
  readonly ctl: () => Ctl;
  readonly callId: string;
  readonly client: MoneyClient;
  readonly lines: readonly InvoiceLineAsk[];
  readonly rateBp?: number | undefined;
  readonly pricesIncludeTax?: boolean | undefined;
  /** What they said of themselves this time; kept for their next invoice. */
  readonly seller?: Partial<MoneySeller> | undefined;
  readonly dueDays?: number | undefined;
}

export type InvoiceOutcome =
  | {
      readonly made: true;
      readonly number: string;
      readonly said: readonly string[];
      readonly assumptions: readonly string[];
      readonly missing: readonly string[];
    }
  | { readonly made: false; readonly why: string };

function refusalWords(refusal: InvoiceRefusal) {
  switch (refusal.refused) {
    case "rate_not_a_slab":
      return `That rate is not a GST slab. The slabs are ${refusal.rates.map((rate) => `${String(rate / 100)}%`).join(", ")}: ask which they meant.`;
    case "seller_tax_id_invalid":
      return `Their ${refusal.label} does not check out (its last character is a check on the rest). Ask them to send it again.`;
    case "client_tax_id_invalid":
      return `The client's ${refusal.label} does not check out. Ask for it again, or make it without one.`;
    case "no_lines":
      return "There is nothing to bill. Ask what it is for and how much.";
    default:
      return "That total is too large for an invoice made here. Ask them to check it.";
  }
}

/** Makes, reads back, keeps and sends one invoice, or says why not in words for the model. */
export async function makeInvoice(
  input: InvoiceAskInput
): Promise<InvoiceOutcome> {
  const { owner } = input;
  const tax = moneyConfig.invoiceTax[owner.market] ?? {
    kind: "none" as const,
    currency: "USD",
    title: "Invoice",
    dueDays: 30,
    footer: [],
  };
  const desk = await ensureDesk(owner);
  const given = input.seller ?? {};
  const before = desk.seller ?? undefined;
  const seller: MoneySeller = {
    name: given.name ?? before?.name ?? "",
    taxId: given.taxId ?? before?.taxId,
    address: given.address ?? before?.address,
    email: given.email ?? before?.email,
    upi: given.upi ?? before?.upi,
  };
  if (seller.name.trim() === "") {
    return {
      made: false,
      why: "Their name or their business's name for the invoice is not known yet. Ask for it, with their GSTIN or ABN if they have one and their UPI ID, once.",
    };
  }
  const figures = invoiceFigures({
    tax,
    seller: { name: seller.name, taxId: seller.taxId },
    client: input.client,
    lines: input.lines,
    rateBp: input.rateBp,
    pricesIncludeTax: input.pricesIncludeTax,
  });
  if ("refused" in figures) {
    traceMetric("money.invoice", 1, {
      market: owner.market,
      kind: tax.kind,
      outcome: figures.refused,
    });
    return { made: false, why: refusalWords(figures) };
  }
  // Their details as they now stand, for the next invoice too.
  await setSeller(owner.userId, seller);
  const place = await placeOf(owner.conversationId, owner.market);
  const zone = place?.zone ?? "UTC";
  const issuedOn = isoDayOf(Date.now(), zone);
  const dueOn = addDays(issuedOn, input.dueDays ?? tax.dueDays);
  const sequence = await takeInvoiceSequence(owner.userId);
  if (sequence === undefined)
    return {
      made: false,
      why: "It could not be numbered just now. Say it didn't work, in a line.",
    };
  const number = invoiceNumber(tax, sequence, issuedOn);
  // Their own UPI ID, as the rail writes its link, into the code their client scans.
  const link =
    seller.upi === undefined || figures.currency !== "INR"
      ? undefined
      : await input.stack.payments
          .handOffLink(
            {
              payeeAddress: seller.upi,
              payeeName: seller.name.slice(0, 50),
              amountMinor: figures.totalMinor,
              currency: "INR",
              note: number,
            },
            input.ctl()
          )
          .catch(() => undefined);
  const qr = link === undefined ? undefined : makeQrCode(link);
  const { sheet, mustSay, rows } = invoiceSheet({
    figures,
    number,
    issuedOn,
    dueOn,
    parties: { seller, client: input.client },
    qr,
    footer: tax.footer,
  });
  const { plane } = await productionComposition.source.effective();
  let made;
  let back;
  try {
    made = await input.stack.document.renderInvoice?.(
      { sheet, author: plane.product.name, createdAt: Date.now() },
      input.ctl()
    );
    if (!made) throw new Error("This document adapter makes no invoices.");
    back = await input.stack.document.readBack(
      { format: "pdf", bytes: made.bytes },
      input.ctl()
    );
  } catch (cause) {
    logFailure("invoice make", cause);
    traceMetric("money.invoice", 1, {
      market: owner.market,
      kind: tax.kind,
      outcome: "failed",
    });
    return {
      made: false,
      why: "The invoice could not be made just now. Say it didn't work, in a line.",
    };
  }
  // Every figure it must say, each on its own row (MD3).
  const missing = [
    ...missingFromReadBack(mustSay, back.text),
    ...rowsMissingFromReadBack(rows, back.text),
  ];
  if (missing.length > 0) {
    traceMetric("money.invoice", 1, {
      market: owner.market,
      kind: tax.kind,
      outcome: "unread",
    });
    return {
      made: false,
      why: "The invoice did not read back as made, so it was not sent. Say it didn't work.",
    };
  }
  const kept = await keepMadeFile({
    stack: input.stack,
    ctl: input.ctl(),
    conversationId: owner.conversationId,
    userId: owner.userId,
    market: owner.market,
    kind: "document",
    file: made,
    title: `${figures.title} ${number}`,
  });
  const said = invoiceSaid({
    figures,
    number,
    client: input.client.name,
    dueOn,
  });
  const outcome = await sendMadeFile({
    stack: input.stack,
    ctl: input.ctl(),
    conversation: owner.conversation,
    file: made,
    kept,
    caption: said.headline,
    idempotencyKey: `${owner.turnKey}:invoice:${input.callId}`,
    // An invoice they asked for goes to their own store first, as its link (DFO1, R3Y2).
    toStore: true,
  });
  if (!landed(outcome)) {
    return {
      made: false,
      why: "The invoice was made but could not be sent here. Say so plainly.",
    };
  }
  const first = nextChaseAt({
    dueOn,
    chased: 0,
    zone,
    config: moneyConfig.chasers,
  });
  await keepInvoice(
    {
      userId: owner.userId,
      conversationId: owner.conversationId,
      market: owner.market,
      subjectHash: owner.subjectHash,
      number,
      currency: figures.currency,
      client: input.client,
      seller,
      lines: figures.lines,
      taxes: figures.taxes,
      subtotalMinor: figures.subtotalMinor,
      taxMinor: figures.taxMinor,
      totalMinor: figures.totalMinor,
      issuedOn,
      dueOn,
      madeFileId: kept?.row.id,
      fileSha256: createHash("sha256").update(made.bytes).digest("hex"),
      nextChaseAt: first === undefined ? undefined : new Date(first),
    },
    moneyConfig.keepDays
  );
  traceMetric("money.invoice", 1, {
    market: owner.market,
    kind: tax.kind,
    outcome: "made",
  });
  return {
    made: true,
    number,
    said: [
      said.headline,
      ...(said.taxes === undefined ? [] : [said.taxes]),
      ...(qr === undefined
        ? seller.upi === undefined && figures.currency === "INR"
          ? [
              "Add your UPI ID and it will carry a QR code they can scan to pay.",
            ]
          : []
        : [`It carries a UPI QR code for the total to ${seller.upi ?? ""}.`]),
      "Every figure was read back from the PDF itself.",
    ],
    assumptions: figures.assumptions,
    missing: figures.missing,
  };
}

/** Every chaser whose moment has come, each shown once, moved on to its next or ended. */
export async function chaseInvoices(now = Date.now()) {
  const due = await invoicesToChase(now);
  let shown = 0;
  for (const invoice of due) {
    const at = invoice.nextChaseAt;
    if (at === null) continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- A sweep's handful, one after another.
    const place = await placeOf(invoice.conversationId, invoice.market).catch(
      () => undefined
    );
    if (!place) continue;
    const chased = invoice.chased + 1;
    const next = nextChaseAt({
      dueOn: invoice.dueOn,
      chased,
      zone: place.zone,
      config: moneyConfig.chasers,
    });
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const claimed = await claimChase(
      invoice.id,
      at,
      next === undefined ? undefined : new Date(next),
      chased
    );
    if (!claimed) continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const pdf = await invoicePdfOf(invoice);
    const text = chaserMessage(chaserOf(invoice, pdf));
    // Its time is theirs: they made the invoice, and a chaser only ever comes to them first.
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const outcome = await reachPerson({
      kind: "reminder",
      conversationId: invoice.conversationId,
      key: `money:chaser:${invoice.id}:${String(chased)}`,
      text,
      askedForThisTime: true,
      whole: true,
      buttons: place.buttons
        ? chaserButtons({ ...invoice, chased }, pdf !== undefined)
        : undefined,
      dueAt: at.getTime(),
    }).catch((cause: unknown) => {
      logFailure("invoice chaser", cause);
      return undefined;
    });
    if (
      outcome !== undefined &&
      "outcome" in outcome &&
      outcome.outcome === "sent"
    ) {
      shown += 1;
      traceMetric("money.chaser", 1, {
        market: invoice.market,
        outcome: "shown",
      });
    }
  }
  return shown;
}
