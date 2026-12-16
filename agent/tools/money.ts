/**
 * The money desk in chat (wave 9, 9B; GAP-51; MY-01 to MY-04; decisions MO1 to MO12), at `internal`
 * for the founders (FD1) and wherever a market turns `moneyDesk` on. Nothing here moves money, and
 * every figure it says is worked out in code from rows, never by a model:
 *
 * - `money-desk` turns the desk on ("keep track of my money"), off, or shows the card now;
 * - `money-note` keeps something from their own words: money out or in, a bill, a payee they pay
 *   every month (MY-02: on its day, a reminder with [Pay] where the money last mile is on, and
 *   [Paid]), or a subscription;
 * - `money-update` marks a row on their newest card paid, not theirs, or stopped;
 * - `invoice-make` makes a GST or ABN invoice from our own template, read back from the file, with a
 *   UPI QR code (MY-03); `invoice-update` marks one paid or cancelled, or chases it now;
 * - `subscription-cancel` asks, naming the service and its site, then the browser cancels it there
 *   (N4); `price-protect` watches a purchase's price inside its return window (MY-04).
 *
 * Forwarded bank alerts, bills and price notices come in with no tool at all (`lib/money/inbound`).
 */
import { defineDynamic } from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { moneyDesk as moneyConfig } from "@config/money";
import { fill, moneyCopy, ordinal } from "@core/money/copy";
import { readAbn, readGstin } from "@core/money/invoice";
import {
  addDays,
  dayShown,
  isoDayOf,
  moneyCurrencySchema,
  moneyText,
} from "@core/money/model";
import type { MoneyCurrency } from "@core/money/model";
import { protectionSet } from "@core/money/protect";
import { bareSite, cancelSiteOf } from "@core/money/subscriptions";
import { isPayeeAddress } from "@core/commerce/last-mile";
import { db } from "@db";
import { conversationUserId } from "@db/services/files";
import {
  invoiceByNumber,
  keepMoneyItem,
  moneyDeskOf,
  moneyItemOf,
  moneyItemsOfKinds,
  setInvoiceStatus,
  setMoneyItemStatus,
  turnOffMoneyDesk,
  turnOnMoneyDesk,
} from "@db/services/money";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { slotApproval } from "@agent/lib/messaging/taint";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { scheduleOwner } from "@agent/lib/schedules/tools";
import { turnStack } from "@agent/lib/turn-stack";
import {
  drawMoneyCard,
  refreshMoneyCard,
  sendCardInTurn,
} from "@agent/lib/money/card";
import { ensureDesk } from "@agent/lib/money/desk";
import { chaserOf, invoicePdfOf } from "@agent/lib/money/invoice-file";
import { makeInvoice } from "@agent/lib/money/invoices";
import { keepRead } from "@agent/lib/money/keep";
import { cancelsOnSitesOn, placeOf } from "@agent/lib/money/place";
import { protectPurchase } from "@agent/lib/money/protect";
import { startCancel } from "@agent/lib/money/subscriptions";
import { showChaser } from "@agent/lib/money/taps";
import { chaserMessage } from "@core/money/chasers";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const moneyDeskWords = toolWords("tool/money-desk");
const moneyNoteWords = toolWords("tool/money-note");
const moneyUpdateWords = toolWords("tool/money-update");
const invoiceMakeWords = toolWords("tool/invoice-make");
const invoiceUpdateWords = toolWords("tool/invoice-update");
const subscriptionCancelWords = toolWords("tool/subscription-cancel");
const priceProtectWords = toolWords("tool/price-protect");

const notHere = {
  done: false,
  note: "The money desk is kept in their own chat, never in a group.",
};

/** The person and chat a call is for, from our own attributes: never a group. */
async function ownerOf(context: ToolContext) {
  const turn = turnAttributes(context.session.auth);
  if (!turn || turn.inGroup) return undefined;
  const userId = await conversationUserId(db, turn.conversationId);
  if (!userId) return undefined;
  return {
    userId,
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.market,
    subjectHash: turn.subjectHash,
    turnKey: turn.turnKey,
  };
}

async function todayFor(owner: { conversationId: string; market: string }) {
  const place = await placeOf(owner.conversationId, owner.market);
  const zone = place?.zone ?? "UTC";
  return { zone, today: isoDayOf(Date.now(), zone), place };
}

const marketCurrency = (market: string): MoneyCurrency =>
  market === "in"
    ? "INR"
    : market === "au"
      ? "AUD"
      : market === "ca"
        ? "CAD"
        : "USD";

// The desk ---------------------------------------------------------------------------------------

const deskSchema = z.strictObject({
  action: z
    .enum(["on", "off", "show"])
    .describe(moneyDeskWords.parameter("action")),
});

export const moneyDeskTool = registeredTool("tool/money-desk", {
  availableInSubagents: false,
  inputSchema: deskSchema,
  async execute(input, context) {
    const owner = await ownerOf(context);
    if (!owner) return notHere;
    if (input.action === "off") {
      await turnOffMoneyDesk(owner.userId);
      return {
        done: true,
        say: "Say in one line that the Monday card has stopped and what they forwarded stays until they say forget it.",
      };
    }
    if (input.action === "on") {
      await turnOnMoneyDesk(owner);
      return {
        done: true,
        say: "Say in one line: forward bank alerts, bills and price notices and they go on their money card, which comes every Monday at 9, and they can ask for it any time.",
      };
    }
    const desk = await ensureDesk(owner);
    const shown = await sendCardInTurn({
      desk,
      conversationId: owner.conversationId,
      conversation: owner.conversation,
      market: owner.market,
      subjectHash: owner.subjectHash,
      turnKey: owner.turnKey,
      callId: context.callId,
    });
    return {
      done: shown.sent,
      rows: shown.card.rows.map((row) => ({
        number: row.n,
        section: row.section,
      })),
      say: shown.sent
        ? "The card is with them. Add nothing, or one short line at most."
        : "It did not reach them. Say it went wrong, in a line.",
    };
  },
});

// Notes from their words ---------------------------------------------------------------------------

const noteSchema = z.strictObject({
  kind: z
    .enum(["spent", "received", "bill", "payee", "subscription"])
    .describe(moneyNoteWords.parameter("kind")),
  title: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe(moneyNoteWords.parameter("title")),
  amount_minor: z
    .number()
    .int()
    .positive()
    .max(100_000_000_000)
    .describe(moneyNoteWords.parameter("amount_minor")),
  // Always named, so the question shows what the row keeps (finding 246).
  currency: moneyCurrencySchema.describe(moneyNoteWords.parameter("currency")),
  on: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/u)
    .optional()
    .describe(moneyNoteWords.parameter("on")),
  every_day: z
    .number()
    .int()
    .min(1)
    .max(31)
    .optional()
    .describe(moneyNoteWords.parameter("every_day")),
  upi: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe(moneyNoteWords.parameter("upi")),
});
type NoteInput = z.infer<typeof noteSchema>;

export const moneyNoteTool = registeredTool("tool/money-note", {
  availableInSubagents: false,
  inputSchema: noteSchema,
  approval: slotApproval<NoteInput>("money-note", {
    ask: (input, notes) =>
      `Okay to keep ${input.title} ${moneyText(input.amount_minor, input.currency, { cents: true })}${input.upi ? ` (UPI ID ${input.upi})` : ""} on your money card?${notes ? ` ${notes}` : ""}`,
    reach: () => "back_to_them",
  }),
  async execute(input, context) {
    const owner = await ownerOf(context);
    if (!owner) return notHere;
    if (input.upi !== undefined && !isPayeeAddress(input.upi)) {
      return {
        kept: false,
        note: "That is not a UPI ID (name@bank). Ask for it again.",
      };
    }
    if (input.kind === "payee" && input.every_day === undefined) {
      return {
        kept: false,
        note: "A payee needs the day of the month. Ask which day.",
      };
    }
    const { today, place } = await todayFor(owner);
    if (input.kind === "payee") await turnOnMoneyDesk(owner);
    else await ensureDesk(owner);
    const currency = input.currency;
    if (input.kind === "payee" || input.kind === "subscription") {
      const kept = await keepMoneyItem(
        {
          ...owner,
          kind: input.kind,
          title: input.title,
          amountMinor: input.amount_minor,
          currency,
          day: input.on,
          everyDay: input.every_day,
          upi: input.upi,
          source: { kind: "their_words" },
        },
        moneyConfig.keepDays
      );
      if (!kept)
        return {
          kept: false,
          note: "It could not be kept just now. Say so in a line.",
        };
      const amount = moneyText(input.amount_minor, currency, { cents: true });
      return {
        kept: true,
        say:
          input.kind === "payee"
            ? `Say in one line: on the ${ordinal(input.every_day ?? 1)} of every month at 9 they get a reminder to pay ${input.title} ${amount}${input.upi ? ", with a Pay button that opens their UPI app" : ""} and a Paid button.${input.upi ? "" : ` Offer to add ${input.title}'s UPI ID for a Pay button.`}`
            : `Say in one line that ${input.title} ${amount} is on their money card as a subscription.`,
      };
    }
    const kept = await keepRead(
      owner,
      {
        kind: input.kind,
        title: input.title,
        amountMinor: input.amount_minor,
        currency,
        day: input.on,
        upi: input.upi,
        line: "",
      },
      { kind: "their_words" },
      { today, buttons: place?.buttons ?? false }
    );
    if (!kept)
      return {
        kept: false,
        note: "It could not be kept just now. Say so in a line.",
      };
    return {
      kept: true,
      already: !kept.kept,
      said: kept.text,
      note: "Say what said says, in one line.",
    };
  },
});

// A row of theirs, by its number on their newest card ---------------------------------------------

const updateSchema = z.strictObject({
  item: z
    .number()
    .int()
    .min(1)
    .max(200)
    .describe(moneyUpdateWords.parameter("item")),
  action: z
    .enum(["paid", "not_mine", "stop"])
    .describe(moneyUpdateWords.parameter("action")),
});

export const moneyUpdateTool = registeredTool("tool/money-update", {
  availableInSubagents: false,
  inputSchema: updateSchema,
  approval: slotApproval<z.infer<typeof updateSchema>>("money-update", {
    ask: (input, notes) =>
      `Okay to mark ${String(input.item)} on your money card ${input.action.replace("_", " ")}?${notes ? ` ${notes}` : ""}`,
    reach: () => "back_to_them",
  }),
  async execute(input, context) {
    const owner = await ownerOf(context);
    if (!owner) return notHere;
    const desk = await moneyDeskOf(owner.userId);
    if (!desk?.card)
      return {
        done: false,
        note: "No money card has been shown yet. Show it first (money-desk show).",
      };
    const { zone, place } = await todayFor(owner);
    const card = await drawMoneyCard({
      userId: owner.userId,
      market: owner.market,
      zone,
      today: desk.card.today,
      mode: desk.card.mode,
      buttons: place?.buttons ?? false,
    });
    const row = card.rows.find((each) => each.n === input.item);
    if (row?.of !== "item") {
      return {
        done: false,
        note: "There is no such row on their newest card. Ask which one.",
      };
    }
    const item = await moneyItemOf(owner.userId, row.id);
    if (!item) return { done: false, note: "That row is gone." };
    const status =
      input.action === "paid"
        ? "paid"
        : input.action === "stop"
          ? "stopped"
          : "dismissed";
    if (input.action === "stop" && item.kind !== "payee") {
      return {
        done: false,
        note: "Only a payee's reminder stops; ask whether it is not theirs instead.",
      };
    }
    await setMoneyItemStatus(
      owner.userId,
      item.id,
      {
        status,
        paidDay:
          input.action === "paid" ? isoDayOf(Date.now(), zone) : undefined,
      },
      moneyConfig.keepDays
    );
    const ticked = await refreshMoneyCard(owner.userId).catch(() => false);
    return {
      done: true,
      say: ticked
        ? "Their card changed in place. Say nothing more than a word or two."
        : `Say in a line that ${item.title} is marked ${input.action.replace("_", " ")}.`,
    };
  },
});

// Invoices ---------------------------------------------------------------------------------------

const invoiceSchema = z.strictObject({
  client: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe(invoiceMakeWords.parameter("client")),
  client_email: formats
    .email()
    .max(254)
    .optional()
    .describe(invoiceMakeWords.parameter("client_email")),
  client_tax_id: z
    .string()
    .trim()
    .max(20)
    .optional()
    .describe(invoiceMakeWords.parameter("client_tax_id")),
  client_state: z
    .string()
    .regex(/^\d{2}$/u)
    .optional()
    .describe(invoiceMakeWords.parameter("client_state")),
  lines: z
    .array(
      z.strictObject({
        description: z.string().trim().min(1).max(200),
        unit_minor: z
          .number()
          .int()
          .positive()
          .describe(invoiceMakeWords.parameter("lines.unit_minor")),
        quantity: z.number().positive().max(100_000).default(1),
        code: z
          .string()
          .trim()
          .max(12)
          .optional()
          .describe(invoiceMakeWords.parameter("lines.code")),
      })
    )
    .min(1)
    .max(30),
  rate_percent: z
    .number()
    .min(0)
    .max(40)
    .optional()
    .describe(invoiceMakeWords.parameter("rate_percent")),
  prices_include_tax: z
    .boolean()
    .optional()
    .describe(invoiceMakeWords.parameter("prices_include_tax")),
  due_days: z.number().int().min(0).max(120).optional(),
  seller_name: z
    .string()
    .trim()
    .max(80)
    .optional()
    .describe(invoiceMakeWords.parameter("seller_name")),
  seller_tax_id: z
    .string()
    .trim()
    .max(20)
    .optional()
    .describe(invoiceMakeWords.parameter("seller_tax_id")),
  seller_upi: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe(invoiceMakeWords.parameter("seller_upi")),
  seller_email: formats.email().max(254).optional(),
  seller_address: z.array(z.string().trim().min(1).max(120)).max(4).optional(),
});
type InvoiceInput = z.infer<typeof invoiceSchema>;

export const invoiceMakeTool = registeredTool("tool/invoice-make", {
  availableInSubagents: false,
  inputSchema: invoiceSchema,
  approval: slotApproval<InvoiceInput>("invoice-make", {
    ask: (input, notes) =>
      `Okay to make an invoice for ${input.client}${input.client_email ? ` (${input.client_email})` : ""}?${notes ? ` ${notes}` : ""}`,
    reach: () => "back_to_them",
  }),
  async execute(input, context) {
    const owner = await ownerOf(context);
    if (!owner) return notHere;
    if (input.seller_upi !== undefined && !isPayeeAddress(input.seller_upi)) {
      return {
        made: false,
        note: "Their UPI ID is not one (name@bank). Ask for it again.",
      };
    }
    if (input.seller_tax_id !== undefined) {
      const valid =
        owner.market === "au"
          ? readAbn(input.seller_tax_id)
          : readGstin(input.seller_tax_id);
      if (valid === undefined) {
        return {
          made: false,
          note: "Their GSTIN or ABN does not check out. Ask them to send it again.",
        };
      }
    }
    const { stack, ctl } = await turnStack(context);
    const made = await makeInvoice({
      owner,
      stack,
      ctl: () => ctl(context.abortSignal),
      callId: context.callId,
      client: {
        name: input.client,
        email: input.client_email,
        taxId: input.client_tax_id,
        stateCode: input.client_state,
      },
      lines: input.lines.map((line) => ({
        description: line.description,
        quantity: line.quantity,
        unitMinor: line.unit_minor,
        code: line.code,
      })),
      rateBp:
        input.rate_percent === undefined
          ? undefined
          : Math.round(input.rate_percent * 100),
      pricesIncludeTax: input.prices_include_tax,
      dueDays: input.due_days,
      seller: {
        name: input.seller_name,
        taxId:
          input.seller_tax_id === undefined
            ? undefined
            : owner.market === "au"
              ? readAbn(input.seller_tax_id)
              : readGstin(input.seller_tax_id)?.gstin,
        upi: input.seller_upi,
        email: input.seller_email,
        address: input.seller_address,
      },
    });
    if (!made.made) return { made: false, note: made.why };
    return {
      made: true,
      number: made.number,
      said: made.said,
      assumed: made.assumptions.map((assumption) =>
        fill(moneyCopy.invoice.assumed, { assumption })
      ),
      missing: made.missing.map((missing) =>
        fill(moneyCopy.invoice.missing, { missing })
      ),
      note: "The PDF is with them. Say the first of said in one line, then any assumed or missing line, nothing else. Don't repeat the figures in the file.",
    };
  },
});

const invoiceUpdateSchema = z.strictObject({
  invoice: z
    .string()
    .trim()
    .min(3)
    .max(20)
    .describe(invoiceUpdateWords.parameter("invoice")),
  action: z
    .enum(["paid", "cancel", "chase"])
    .describe(invoiceUpdateWords.parameter("action")),
});

export const invoiceUpdateTool = registeredTool("tool/invoice-update", {
  availableInSubagents: false,
  inputSchema: invoiceUpdateSchema,
  approval: slotApproval<z.infer<typeof invoiceUpdateSchema>>(
    "invoice-update",
    {
      ask: (input, notes) =>
        `Okay to mark ${input.invoice} ${input.action}?${notes ? ` ${notes}` : ""}`,
      reach: () => "back_to_them",
    }
  ),
  async execute(input, context) {
    const owner = await ownerOf(context);
    if (!owner) return notHere;
    const invoice = await invoiceByNumber(
      owner.userId,
      input.invoice.toUpperCase()
    );
    if (!invoice)
      return {
        done: false,
        note: "There is no invoice of theirs with that number. Ask which one.",
      };
    const { today } = await todayFor(owner);
    if (input.action === "chase") {
      const pdf = await invoicePdfOf(invoice);
      const shown = await showChaser(
        { ...owner, eventId: `${owner.turnKey}:${context.callId}` },
        invoice,
        chaserMessage(chaserOf(invoice, pdf)),
        context.callId,
        pdf !== undefined
      );
      return {
        done: shown,
        say: shown
          ? "The reminder is with them, ready. Add nothing."
          : "It did not reach them. Say so in a line.",
      };
    }
    await setInvoiceStatus(owner.userId, invoice.id, {
      status: input.action === "paid" ? "paid" : "cancelled",
      paidOn: input.action === "paid" ? today : undefined,
    });
    if (input.action === "paid") {
      await keepMoneyItem(
        {
          ...owner,
          kind: "received",
          title: invoice.client.name,
          amountMinor: invoice.totalMinor,
          currency: invoice.currency,
          day: today,
          source: { kind: "invoice", text: invoice.number },
        },
        moneyConfig.keepDays
      );
    }
    await refreshMoneyCard(owner.userId).catch(() => false);
    return {
      done: true,
      say:
        input.action === "paid"
          ? `Say in one line: ${invoice.number} marked paid, ${moneyText(invoice.totalMinor, invoice.currency, { cents: true })} in.`
          : `Say in one line that ${invoice.number} is cancelled and won't be chased.`,
    };
  },
});

// Subscriptions ----------------------------------------------------------------------------------

const cancelSchema = z.strictObject({
  service: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe(subscriptionCancelWords.parameter("service")),
  site: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe(subscriptionCancelWords.parameter("site")),
});
type CancelInput = z.infer<typeof cancelSchema>;

function siteFor(input: CancelInput) {
  return (
    cancelSiteOf(input.service, moneyConfig.cancelSites) ??
    (input.site === undefined ? undefined : bareSite(input.site))
  );
}

export const subscriptionCancelTool = registeredTool(
  "tool/subscription-cancel",
  {
    availableInSubagents: false,
    inputSchema: cancelSchema,
    approval: slotApproval<CancelInput>("subscription-cancel", {
      always: true,
      ask: (input, notes) =>
        `Okay to cancel your ${input.service} subscription on ${siteFor(input) ?? "its own site"}? I'll do it in the browser and ask again before the last press.${notes ? ` ${notes}` : ""}`,
    }),
    async execute(input, context) {
      const owner = await ownerOf(context);
      if (!owner) return notHere;
      const site = siteFor(input);
      if (site === undefined) {
        return {
          started: false,
          note: "Ask which site the subscription is on.",
        };
      }
      if (!(await cancelsOnSitesOn(owner.market))) {
        return {
          started: false,
          say: fill(moneyCopy.subscription.cancelNotOn, {
            title: input.service,
          }),
        };
      }
      // Their row for it, or one kept now from their words, so the card follows the cancel.
      const rows = await moneyItemsOfKinds(owner.userId, [
        "subscription",
        "price_change",
      ]);
      const folded = input.service.toLowerCase();
      const known = rows.find(
        (row) =>
          (row.kind === "subscription" || row.kind === "price_change") &&
          row.title.toLowerCase() === folded
      );
      const row =
        known ??
        (
          await keepMoneyItem(
            {
              ...owner,
              kind: "subscription",
              title: input.service,
              amountMinor: 0,
              currency: marketCurrency(owner.market),
              source: { kind: "their_words" },
            },
            moneyConfig.keepDays
          )
        )?.row;
      if (!row)
        return {
          started: false,
          note: "It could not start just now. Say so in a line.",
        };
      const started = await startCancel({ row, site, owner });
      return {
        started,
        say: started
          ? fill(moneyCopy.subscription.cancelStarted, {
              title: input.service,
              site,
            })
          : "Say in a line that the browser couldn't start just now.",
      };
    },
  }
);

// Price protection -------------------------------------------------------------------------------

const protectSchema = z.strictObject({
  url: z.url().max(2000).describe(priceProtectWords.parameter("url")),
  item: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe(priceProtectWords.parameter("item")),
  paid_minor: z
    .number()
    .int()
    .positive()
    .describe(priceProtectWords.parameter("paid_minor")),
  currency: moneyCurrencySchema.optional(),
  until: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/u)
    .optional()
    .describe(priceProtectWords.parameter("until")),
  return_days: z
    .number()
    .int()
    .min(1)
    .max(90)
    .optional()
    .describe(priceProtectWords.parameter("return_days")),
});
type ProtectInput = z.infer<typeof protectSchema>;

export const priceProtectTool = registeredTool("tool/price-protect", {
  availableInSubagents: false,
  inputSchema: protectSchema,
  approval: slotApproval<ProtectInput>("price-protect", {
    ask: (input, notes) =>
      `Okay to watch the price of ${input.item} at ${input.url}?${notes ? ` ${notes}` : ""}`,
    reach: () => "back_to_them",
  }),
  async execute(input, context) {
    const owner = await ownerOf(context);
    if (!owner) return notHere;
    const { zone, today } = await todayFor(owner);
    const until = input.until ?? addDays(today, input.return_days ?? 7);
    if (until < today)
      return {
        set: false,
        note: "That return window has closed. Say so in a line.",
      };
    const currency = input.currency ?? marketCurrency(owner.market);
    const scheduled = scheduleOwner(context);
    const made = await protectPurchase({
      scope: scheduled.scope,
      market: owner.market,
      conversation: scheduled.conversation,
      url: input.url,
      item: input.item,
      paidMinor: input.paid_minor,
      currency,
      until,
      zone,
      now: Date.now(),
    });
    if (made.outcome === "full") {
      return {
        set: false,
        note: "They are watching as many things as one person may. Ask which to stop first.",
      };
    }
    return {
      set: true,
      say: `Say: ${protectionSet({ item: input.item, paidMinor: input.paid_minor, currency, until })}`,
      until: dayShown(until),
    };
  },
});

export default defineDynamic((context) =>
  resolveModeTools(context, {
    interactive: {
      "money-desk": moneyDeskTool,
      "money-note": moneyNoteTool,
      "money-update": moneyUpdateTool,
      "invoice-make": invoiceMakeTool,
      "invoice-update": invoiceUpdateTool,
      "subscription-cancel": subscriptionCancelTool,
      "price-protect": priceProtectTool,
    },
  })
);
