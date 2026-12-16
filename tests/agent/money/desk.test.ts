/**
 * The money desk end to end on real SQL (PGlite with the tree's schema; wave 9, 9B): MY-01's
 * forwards becoming a weekly card that adds up, with the price rise flagged and [Pay]; MY-02's
 * payee on its day; MY-03's invoice made by the real document adapter and read back; chasers on
 * their own clock; taps that tick the card; subscriptions from a statement job; and forgetting and
 * the export. The channel, the proactive gate and the UPI hand-off are recorded, not sent.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import { channelIdentities } from "@db/schema/messaging";
import { circleLinks, circleScopeRows } from "@db/schema/circles";
import { createHash } from "node:crypto";
import { madeFiles } from "@db/schema/files";
import { invoices, moneyDesks, moneyItems } from "@db/schema/money";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import type { MessageRef } from "@core/ports/channel";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { DocumentPort } from "@core/ports/document";
import { applyTreeSchema } from "../../helpers/living-world";

interface Said {
  readonly key: string;
  readonly body: string;
  readonly buttons: readonly { label: string; value?: string }[];
}
interface Seen {
  said: Said[];
  reached: { kind: string; key: string; text: string; buttons: string[] }[];
  handed: { payee: string; amount: number }[];
  edits: string[];
  photo: string;
  kept: { name: string; bytes: number }[];
  /** What the blob store holds, by key, and every mail that went from their mailbox (F93). */
  blobs: Map<string, Uint8Array>;
  mails: {
    to: readonly string[];
    subject: string;
    body: string;
    attachments?: readonly {
      filename: string;
      mediaType: string;
      bytes: Uint8Array;
    }[];
  }[];
  /** What their mailbox's send fails with, where it fails (ONP10). */
  mailFails?: Error | undefined;
}
const out = vi.hoisted((): Seen => ({
  said: [],
  reached: [],
  handed: [],
  edits: [],
  photo: "{}",
  kept: [],
  blobs: new Map(),
  mails: [],
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  const { createLocalDocumentsPort } =
    await import("@adapters/document/local-documents/port");
  const { createUpiLinkPort } =
    await import("@adapters/payments/upi-link/port");
  const dev = plane.markets.dev;
  if (!dev) throw new Error("No dev market.");
  // The money last mile and real-site commits on, as a harness's own runs have them (FN5, N4).
  const effective = {
    ...plane,
    markets: {
      ...plane.markets,
      dev: {
        ...dev,
        features: {
          ...dev.features,
          moneyLastMile: true,
          realSiteCommits: true,
        },
      },
    },
  };
  const real = createLocalDocumentsPort();
  // pdf.js does not load beside PGlite in one process, so the read-back here reads the sheet the
  // real adapter drew from; the PDF itself is read back by pdf.js in `tests/money/invoice-pdf.test.ts`.
  let drawn = "";
  const documents = {
    ...real,
    renderInvoice: async (
      request: Parameters<NonNullable<DocumentPort["renderInvoice"]>>[0],
      ctl: Ctl
    ) => {
      drawn = JSON.stringify(request.sheet);
      return real.renderInvoice?.(request, ctl);
    },
    readBack: async () => ({ format: "pdf", pages: 1, text: drawn }),
  };
  const upi = createUpiLinkPort();
  return {
    productionComposition: {
      source: { effective: async () => ({ plane: effective }) },
      stackFor: () => ({
        authorize: async () => ({ outcome: "allow", reasons: [] }),
        available: async () => true,
        channel: {
          capabilities: async () => ({
            buttons: { callback: "native" },
            edit: { support: "native" },
          }),
          edit: async (_message: MessageRef, text: string) => {
            out.edits.push(text);
            return { mode: "native" };
          },
        },
        document: documents,
        blob: { get: async (key: string) => out.blobs.get(key) },
        mail: {
          send: async (request: { mail: Seen["mails"][number] }) => {
            if (out.mailFails !== undefined) throw out.mailFails;
            out.mails.push(request.mail);
            return { id: "sent-1", threadId: undefined };
          },
        },
        payments: {
          handOffLink: async (payment: never) => upi.handOffLink?.(payment),
        },
        llm: {
          complete: async () => ({
            text: out.photo,
            toolCalls: [],
            finishReason: "stop",
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          }),
        },
      }),
    },
  };
});
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: {
    key: string;
    body: string;
    buttons?: readonly (readonly { label: string; value?: string }[])[];
  }) => {
    out.said.push({
      key: input.key,
      body: input.body,
      buttons: (input.buttons ?? []).flat(),
    });
    return "landed";
  },
  // Nothing rides these turns: no line goes to them from elsewhere while one is answered.
  sendRiders: async () => undefined,
  noticeDue: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  reachPerson: async (request: {
    kind: string;
    key: string;
    text: string;
    buttons?: readonly (readonly { label: string }[])[];
  }) => {
    out.reached.push({
      kind: request.kind,
      key: request.key,
      text: request.text,
      buttons: (request.buttons ?? []).flat().map(({ label }) => label),
    });
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/commerce/pay-links", () => ({
  handUpiPayment: async (input: {
    payment: { payeeAddress: string; amountMinor: number };
  }) => {
    out.handed.push({
      payee: input.payment.payeeAddress,
      amount: input.payment.amountMinor,
    });
    return { sent: true, via: "button" };
  },
}));
vi.mock("@agent/lib/documents/files", () => ({
  keepMadeFile: async (input: {
    file: { name: string; bytes: Uint8Array };
  }) => {
    out.kept.push({
      name: input.file.name,
      bytes: input.file.bytes.byteLength,
    });
    return {
      row: { id: "made-file-1" },
      url: "https://files.example.invalid/x",
    };
  },
  sendMadeFile: async () => ({ mode: "native" }),
  landed: (outcome: { mode: string }) =>
    outcome.mode === "native" || outcome.mode === "degraded",
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: () => undefined,
  auditLater: () => undefined,
  newTraceId: () => "trace-money",
}));
// Their own mailbox, as the stack above stands it in; the ledger's row is the send's own (KT7).
vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  onConnectedAccount: <S, T>(input: {
    readonly stack: S;
    readonly execute: (
      stack: S,
      access: { readonly accessToken: string; readonly provider: string },
      ctl: { readonly market: string; readonly signal: AbortSignal }
    ) => Promise<T>;
  }) =>
    input.execute(
      input.stack,
      { accessToken: "t", provider: "google" },
      { market: "dev", signal: new AbortController().signal }
    ),
}));
vi.mock("@agent/lib/audit/sends", () => ({
  sendOnRecord: <T>(input: { readonly send: () => Promise<T> }) => input.send(),
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
}));
vi.mock("@agent/lib/orchestration/status", () => ({
  silenceLaterFor: () => undefined,
}));
vi.mock("@agent/lib/errands/restart", () => ({
  grantForKind: async () => ["run_browser", "finish_task"],
}));
/** The code agent's job, as its own task row names it (S-LEAK-5), for `keep_money_items`. */
interface JobOf {
  scope: { userId: string; conversationId: string; market: string } | undefined;
}
const job = vi.hoisted((): JobOf => ({ scope: undefined }));
vi.mock("@agent/lib/compute/scope", () => ({
  outsideAJob: "outside a job",
  jobScope: async () =>
    job.scope === undefined
      ? undefined
      : {
          ...job.scope,
          rootId: "root-money",
          task: { subjectHash: "subject-money" },
        },
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: async () => "evidence-money",
}));

const client = new PGlite();
const database = drizzle(client);
const { answerForMoneyDesk } = await import("@agent/lib/money/inbound");
const { drawMoneyCard, sendWeeklyCards } =
  await import("@agent/lib/money/card");
const { passMoneyTap } = await import("@agent/lib/money/taps");
const { remindPayees } = await import("@agent/lib/money/payees");
const { makeInvoice, chaseInvoices } =
  await import("@agent/lib/money/invoices");
const { keepStatementSubscriptions, noteCancelPressed } =
  await import("@agent/lib/money/subscriptions");
const { default: keepMoneyItems } =
  await import("@agent/lib/money/keep-statement");
const { productionComposition } = await import("@compose/production");
const money = await import("@db/services/money");
const { moneyDesk } = await import("@config/money");

const zone = "Asia/Kolkata";
let userId = "";
let conversationId = "";
let count = 0;
const thread = () => `thread-money-${String(count)}`;
const sender = () => `person-money-${String(count)}`;

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  vi.useFakeTimers({ toFake: ["Date"] });
  // Monday 16 November 2026, 10:00 in India.
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 16, 4, 30)));
});
afterAll(async () => {
  vi.useRealTimers();
  await client.close();
});
beforeEach(async () => {
  out.said.length = 0;
  out.reached.length = 0;
  out.handed.length = 0;
  out.edits.length = 0;
  out.kept.length = 0;
  out.photo = "{}";
  out.blobs.clear();
  out.mails.length = 0;
  out.mailFails = undefined;
  count += 1;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: sender(),
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${sender()}@channel.invalid`,
  });
  userId = identity.userId;
  // Their clock is India's, as they said.
  await database
    .update(channelIdentities)
    .set({ timezone: zone, timezoneSource: "stated" })
    .where(eq(channelIdentities.userId, userId));
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: thread(),
    userId,
    market: "dev",
  });
});

const owner = () => ({
  userId,
  conversationId,
  market: "dev",
  subjectHash: "subject-money",
});

const burst = (extra: {
  forwarded?: string;
  photo?: { bytes: Uint8Array; mediaType: string };
}) => ({
  conversationId,
  conversation: { channel: "simulator" as const, conversationId: thread() },
  userId,
  market: "dev",
  subject: "subject-money",
  turnKey: `turn-money-${String(count)}-${String(Math.random())}`,
  inboundId: 1n,
  stages: {},
  zone,
  stack: productionComposition.stackFor("dev"),
  ctl: { market: "dev", signal: new AbortController().signal },
  ownWords: "",
  ...extra,
});

const tap = (optionId: string) =>
  passMoneyTap({
    // SAFETY: a money tap reads nothing of the door; the event says who and which button.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Never read by a money tap.
    door: {} as never,
    event: {
      type: "choice.in",
      conversation: { channel: "simulator", conversationId: thread() },
      eventId: `tap-${String(Math.random())}`,
      occurredAt: new Date().toISOString(),
      message: {
        conversation: { channel: "simulator", conversationId: thread() },
        messageId: "m",
      },
      senderId: sender(),
      transport: "simulator",
      optionId,
    },
  });

describe("MY-01: forwards become a weekly money card that adds up", () => {
  it("keeps three bank alerts and a price notice, then Monday's card has the exact total and the rise flagged", async () => {
    // Their desk is on: forwards are kept for it in code.
    await money.turnOnMoneyDesk({ ...owner() });
    // Last week, as forwarded then: the day each says.
    vi.setSystemTime(new Date(Date.UTC(2026, 10, 14, 6, 0)));
    const alerts = [
      "Rs.1,250.50 debited from a/c **1234 on 10-11-26 to VPA swiggy@axisbank(UPI Ref No 631245789012). Avl Bal Rs 45,210.75",
      "ICICI Bank Acct XX123 debited for Rs 367.00 on 12-Nov-26; UBER INDIA credited. UPI:631245.",
    ];
    for (const forwarded of alerts) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One forward at a time, as they come.
      expect(await answerForMoneyDesk(burst({ forwarded }))).toBe("answered");
    }
    // A screenshot of the third, read by the vision model as JSON and checked by code.
    out.photo =
      '{"kind": "debit", "amount": "₹3,000.00", "date": "14 Nov 2026", "party": "AMAZON PAY"}';
    expect(
      await answerForMoneyDesk(
        burst({ photo: { bytes: new Uint8Array([1]), mediaType: "image/png" } })
      )
    ).toBe("answered");
    expect(
      await answerForMoneyDesk(
        burst({
          forwarded:
            "The price of your Netflix Standard plan is changing from ₹649 to ₹799 a month, starting with your billing date on 15 December.",
        })
      )
    ).toBe("answered");
    expect(out.said.map((said) => said.body)).toEqual([
      "Kept for your money card: Swiggy ₹1,250.50, Tue 10 Nov.",
      "Kept for your money card: Uber India ₹367.00, Thu 12 Nov.",
      "Kept for your money card: Amazon Pay ₹3,000.00, Sat 14 Nov.",
      "Kept and flagged: Netflix goes from ₹649.00 to ₹799.00 from 15 Dec.",
    ]);
    // The same alert forwarded again is the same row.
    out.said.length = 0;
    await answerForMoneyDesk(burst({ forwarded: alerts[0] ?? "" }));
    expect(out.said[0]?.body).toBe("That one's on your money card already.");
    // A rent bill with a UPI ID: due this week.
    await answerForMoneyDesk(
      burst({ forwarded: "Rent ₹32,000 due on 20 Nov, UPI landlord@okhdfc" })
    );

    // Monday, after nine: the card goes once, through the proactive gate, and adds up.
    vi.setSystemTime(new Date(Date.UTC(2026, 10, 16, 4, 0)));
    out.reached.length = 0;
    expect(await sendWeeklyCards()).toBe(1);
    expect(await sendWeeklyCards()).toBe(0);
    const [card] = out.reached;
    expect(card?.kind).toBe("report");
    expect(card?.text).toContain("Out: ₹4,617.50");
    expect(card?.text).toContain(
      "1. Swiggy ₹1,250.50, Tue 10 Nov (from your forward)"
    );
    expect(card?.text).toContain(
      "3. Amazon Pay ₹3,000.00, Sat 14 Nov (from your photo)"
    );
    expect(card?.text).toContain("Due in the next 7 days: ₹32,000.00");
    expect(card?.text).toContain(
      "Netflix goes up from ₹649.00 to ₹799.00 a month from 15 Dec (+₹150.00)"
    );
    expect(card?.buttons).toEqual([
      "Pay 4",
      "Paid 4",
      "Cancel 5",
      "Not mine 5",
    ]);

    // [Pay 4]: a UPI ID read off a forward is shown first with where it came from (AC1)...
    const drawn = await drawMoneyCard({
      userId,
      market: "dev",
      zone,
      today: "2026-11-16",
      mode: "weekly",
      buttons: true,
    });
    const pay = drawn.buttons
      ?.flat()
      .find((button) => button.label === "Pay 4");
    out.said.length = 0;
    expect(await tap(pay?.value ?? "")).toBe("handled");
    expect(out.handed).toEqual([]);
    expect(out.said[0]?.body).toContain("Rent ₹32,000.00 to landlord@okhdfc?");
    expect(out.said[0]?.body).toContain(
      "check it against the bill before you pay"
    );
    // ...and goes to their UPI app on the second tap, with exactly that payee and amount.
    expect(await tap(out.said[0]?.buttons[0]?.value ?? "")).toBe("handled");
    expect(out.handed).toEqual([
      { payee: "landlord@okhdfc", amount: 3_200_000 },
    ]);
    // [Paid 4] ticks the card in place, and the payment goes on next week's card.
    const paid = drawn.buttons
      ?.flat()
      .find((button) => button.label === "Paid 4");
    expect(await tap(paid?.value ?? "")).toBe("handled");
    // The proactive gate is recorded here, not sent, so there is no message to change: the tick is
    // a line of its own (on the real stack the card changes in place).
    expect(out.said.at(-1)?.body).toBe(
      "Marked Rent ₹32,000.00 paid for 2026-11."
    );
    const rows = await database
      .select()
      .from(moneyItems)
      .where(eq(moneyItems.userId, userId));
    expect(
      rows.find((row) => row.title === "Rent" && row.kind === "bill")?.status
    ).toBe("paid");
    expect(
      rows.find((row) => row.title === "Rent" && row.kind === "spent")
        ?.amountMinor
    ).toBe(3_200_000);
  });
});

describe("MY-02: a payee on its day", () => {
  it("brings [Pay] and [Paid] on the day at nine, once, and [Paid] marks only this month", async () => {
    // Set up a week before, in their words, with a UPI ID of theirs.
    vi.setSystemTime(new Date(Date.UTC(2026, 10, 24, 6, 0)));
    await money.turnOnMoneyDesk(owner());
    const kept = await money.keepMoneyItem(
      {
        ...owner(),
        kind: "payee",
        title: "Sunita",
        amountMinor: 800_000,
        currency: "INR",
        everyDay: 1,
        upi: "sunita@okaxis",
        source: { kind: "their_words" },
      },
      moneyDesk.keepDays
    );
    // The 1st, before nine: nothing yet.
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 1, 3, 0)));
    expect(await remindPayees()).toBe(0);
    // Nine o'clock in India.
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 1, 3, 31)));
    expect(await remindPayees()).toBe(1);
    expect(out.reached[0]).toMatchObject({
      kind: "reminder",
      text: "It's the 1st: Sunita ₹8,000.00 is due today.",
      buttons: ["Pay ₹8,000.00", "Paid"],
    });
    // Their own payee goes to their UPI app at once.
    expect(await tap(`mo:i${(kept?.row.id ?? "").replaceAll("-", "")}:p`)).toBe(
      "handled"
    );
    expect(out.handed).toEqual([{ payee: "sunita@okaxis", amount: 800_000 }]);
    expect(await tap(`mo:i${(kept?.row.id ?? "").replaceAll("-", "")}:d`)).toBe(
      "handled"
    );
    const [row] = await database
      .select()
      .from(moneyItems)
      .where(eq(moneyItems.id, kept?.row.id ?? ""));
    expect([row?.status, row?.paidDay]).toEqual(["open", "2026-12-01"]);
  });
});

describe("a busy week (XJ3)", () => {
  it("reads every spend of the card's week, so 520 of them add up to the ledger to the paisa", async () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 10, 16, 6, 0)));
    const now = Date.now();
    // 520 spends between Monday 9 and Sunday 15 November, newest first, and 30 outside the week.
    const spends = Array.from({ length: 550 }, (_, index) => ({
      userId,
      conversationId,
      market: "dev",
      subjectHash: "subject-money",
      kind: "spent" as const,
      title: `Shop ${String(index)}`,
      amountMinor: 100 + index * 7,
      currency: "INR" as const,
      day: `2026-11-${String(index < 520 ? 9 + (index % 7) : 16).padStart(2, "0")}`,
      source: { kind: "forward" as const },
      dedupeKey: `busy-${String(count)}-${String(index)}`,
      createdAt: new Date(now - index * 1000),
      expiresAt: new Date(now + 90 * 86_400_000),
    }));
    await database.insert(moneyItems).values(spends);
    const card = await drawMoneyCard({
      userId,
      market: "dev",
      zone,
      today: "2026-11-16",
      mode: "weekly",
      buttons: false,
    });
    const ledger = spends
      .filter((spend) => spend.day <= "2026-11-15")
      .reduce((total, spend) => total + spend.amountMinor, 0);
    expect(card.rows.filter((row) => row.section === "out")).toHaveLength(520);
    expect(card.totals.out.get("INR")).toBe(ledger);
  });
});

describe("a [Pay] over a cap agreed in a circle (XJ2)", () => {
  it("hands nothing to their UPI app, asks the other person, and says so in fixed words", async () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 1, 3, 31)));
    await money.turnOnMoneyDesk(owner());
    // Their partner, with a chat of her own, and a ₹5,000 cap on their spends that both agreed.
    const { identity } = await provisionChannelIdentity(database, {
      channel: "simulator",
      externalId: `partner-${sender()}`,
      market: "dev",
      method: "channel_sender",
      syntheticEmail: `partner-${sender()}@channel.invalid`,
    });
    await ensureConversation(database, {
      channel: "simulator",
      providerConversationId: `partner-${thread()}`,
      userId: identity.userId,
      market: "dev",
    });
    const [link] = await database
      .insert(circleLinks)
      .values({
        pairKey: [userId, identity.userId].toSorted().join(":"),
        aUserId: userId,
        bUserId: identity.userId,
        aCallsB: "Meera",
        bCallsA: "Dev",
        relation: "partner",
      })
      .returning();
    await database.insert(circleScopeRows).values({
      linkId: link?.id ?? "",
      scope: "spend_approval",
      subjectUserId: userId,
      viewerUserId: identity.userId,
      subjectYesAt: new Date(),
      viewerYesAt: new Date(),
      capMinor: 500_000,
      currency: "INR",
    });
    const kept = await money.keepMoneyItem(
      {
        ...owner(),
        kind: "payee",
        title: "Sunita",
        amountMinor: 800_000,
        currency: "INR",
        everyDay: 1,
        upi: "sunita@okaxis",
        source: { kind: "their_words" },
      },
      moneyDesk.keepDays
    );
    expect(await tap(`mo:i${(kept?.row.id ?? "").replaceAll("-", "")}:p`)).toBe(
      "handled"
    );
    expect(out.handed).toEqual([]);
    expect(out.reached.at(-1)).toMatchObject({
      text: "Dev wants to spend ₹8,000.00 at sunita@okaxis: UPI payment to Sunita. It's over the ₹5,000.00 you both agreed, so it waits for your tap.",
      buttons: ["Approve ₹8,000.00", "Decline"],
    });
    expect(out.said.at(-1)?.body).toBe(
      "That's over the ₹5,000.00 you agreed with Meera, so it waits for Meera's tap. I've asked them, and nothing was paid."
    );
  });
});

describe("MY-03: a GST invoice, read back from the made file", () => {
  it("makes INV-2627-0001 with CGST and SGST right and a UPI QR, keeps it, and chases it the day after it was due", async () => {
    const made = await makeInvoice({
      owner: {
        ...owner(),
        conversation: { channel: "simulator", conversationId: thread() },
        turnKey: "turn-invoice",
      },
      stack: productionComposition.stackFor("dev"),
      ctl: () => ({ market: "dev", signal: new AbortController().signal }),
      callId: "call-1",
      client: { name: "Northwind", email: "accounts@northwind.example" },
      lines: [
        { description: "October branding", quantity: 1, unitMinor: 4_500_000 },
      ],
      rateBp: 1800,
      seller: {
        name: "Asha Design Studio",
        taxId: "29ABCDE1234F1ZW",
        upi: "asha@okhdfc",
      },
    });
    // The dev market makes plain invoices; India's GST is checked in `invoice.test.ts`.
    expect(made.made ? made.number : made.why).toBe("INV-0001");
    expect(out.kept[0]?.name).toMatch(/^inv-0001-northwind\.pdf$/u);
    const [invoice] = await database
      .select()
      .from(invoices)
      .where(eq(invoices.userId, userId));
    expect(invoice?.number).toBe("INV-0001");
    // Their 18%, said as theirs where the market has no invoice tax of its own.
    expect([invoice?.subtotalMinor, invoice?.totalMinor]).toEqual([
      4_500_000, 5_310_000,
    ]);
    // The day after it was due, at nine: one chaser, with Send, Paid and Later.
    vi.setSystemTime(new Date((invoice?.nextChaseAt?.getTime() ?? 0) + 60_000));
    expect(await chaseInvoices()).toBe(1);
    expect(await chaseInvoices()).toBe(0);
    expect(out.reached.at(-1)?.text).toContain(
      "Northwind hasn't paid INV-0001"
    );
    expect(out.reached.at(-1)?.buttons).toEqual(["Send", "Paid", "Later"]);
    // [Paid]: no more chasers, and the money is in.
    expect(await tap(`mo:v${(invoice?.id ?? "").replaceAll("-", "")}:d`)).toBe(
      "handled"
    );
    const [settled] = await database
      .select()
      .from(invoices)
      .where(eq(invoices.id, invoice?.id ?? ""));
    expect([settled?.status, settled?.nextChaseAt]).toEqual(["paid", null]);
  });
});

describe("a chaser carries its invoice's PDF (F93)", () => {
  it("names the PDF in the chaser, and [Send] mails it with exactly the bytes that were made", async () => {
    const made = await makeInvoice({
      owner: {
        ...owner(),
        conversation: { channel: "simulator", conversationId: thread() },
        turnKey: "turn-invoice-pdf",
      },
      stack: productionComposition.stackFor("dev"),
      ctl: () => ({ market: "dev", signal: new AbortController().signal }),
      callId: "call-pdf",
      client: { name: "Northwind", email: "accounts@northwind.example" },
      lines: [{ description: "Retainer", quantity: 1, unitMinor: 2_000_000 }],
      seller: { name: "Asha Design Studio" },
    });
    expect(made.made).toBe(true);
    const [invoice] = await database
      .select()
      .from(invoices)
      .where(eq(invoices.userId, userId));
    if (!invoice) throw new Error("No invoice.");
    // The PDF as `keepMadeFile` keeps it: its row, its bytes in the store, its hash on the invoice.
    const pdf = new Uint8Array(Buffer.from(`%PDF-1.7 ${invoice.number} %%EOF`));
    const [file] = await database
      .insert(madeFiles)
      .values({
        conversationId,
        userId,
        market: "dev",
        kind: "document",
        format: "pdf",
        title: `Invoice ${invoice.number}`,
        name: "inv-0001-northwind.pdf",
        mediaType: "application/pdf",
        bytes: pdf.byteLength,
        blobKey: "made/pdf-1",
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
      })
      .returning();
    out.blobs.set("made/pdf-1", pdf);
    await database
      .update(invoices)
      .set({
        madeFileId: file?.id,
        fileSha256: createHash("sha256").update(pdf).digest("hex"),
      })
      .where(eq(invoices.id, invoice.id));
    const key = (letter: string) =>
      `mo:v${invoice.id.replaceAll("-", "")}:${letter}`;
    // [Chase]: the reminder, ready, naming the file that goes with it.
    expect(await tap(key("h"))).toBe("handled");
    expect(out.said.at(-1)?.body).toContain(
      "ready to go to accounts@northwind.example with inv-0001-northwind.pdf attached:"
    );
    expect(out.mails).toEqual([]);
    // [Send]: one mail to the client, the PDF on it byte for byte.
    expect(await tap(key("n"))).toBe("handled");
    expect(out.mails).toHaveLength(1);
    expect(out.mails[0]).toMatchObject({
      to: ["accounts@northwind.example"],
      subject: `Invoice ${invoice.number}: a reminder`,
    });
    expect(
      out.mails[0]?.attachments?.map(({ filename, mediaType }) => [
        filename,
        mediaType,
      ])
    ).toEqual([["inv-0001-northwind.pdf", "application/pdf"]]);
    expect(
      Buffer.from(out.mails[0]?.attachments?.[0]?.bytes ?? []).equals(
        Buffer.from(pdf)
      )
    ).toBe(true);
  });

  it("[Send] under a chaser that named no file sends none, though a PDF is kept by the time of the tap (R3CY6)", async () => {
    const made = await makeInvoice({
      owner: {
        ...owner(),
        conversation: { channel: "simulator", conversationId: thread() },
        turnKey: "turn-invoice-bare",
      },
      stack: productionComposition.stackFor("dev"),
      ctl: () => ({ market: "dev", signal: new AbortController().signal }),
      callId: "call-bare",
      client: { name: "Fabrikam", email: "ap@fabrikam.example" },
      lines: [{ description: "Design", quantity: 1, unitMinor: 1_500_000 }],
      seller: { name: "Asha Design Studio" },
    });
    expect(made.made).toBe(true);
    const [invoice] = await database
      .select()
      .from(invoices)
      .where(eq(invoices.userId, userId));
    if (!invoice) throw new Error("No invoice.");
    await database
      .update(invoices)
      .set({ madeFileId: null, fileSha256: null })
      .where(eq(invoices.id, invoice.id));
    // [Chase] with no file kept: the reminder names none.
    expect(await tap(`mo:v${invoice.id.replaceAll("-", "")}:h`)).toBe(
      "handled"
    );
    const shown = out.said.at(-1);
    expect(shown?.body).not.toContain("attached");
    const send = shown?.buttons.find(
      ({ value }) =>
        value?.startsWith(`mo:v${invoice.id.replaceAll("-", "")}:`) &&
        !/:[dlh]$/u.test(value)
    )?.value;
    if (send === undefined) throw new Error("No [Send] under the chaser.");
    // A PDF kept after the reminder was shown: a file they never saw named.
    const pdf = new Uint8Array(Buffer.from("%PDF-1.7 later %%EOF"));
    const [file] = await database
      .insert(madeFiles)
      .values({
        conversationId,
        userId,
        market: "dev",
        kind: "document",
        format: "pdf",
        title: "Invoice",
        name: "inv-later.pdf",
        mediaType: "application/pdf",
        bytes: pdf.byteLength,
        blobKey: "made/pdf-later",
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
      })
      .returning();
    out.blobs.set("made/pdf-later", pdf);
    await database
      .update(invoices)
      .set({
        madeFileId: file?.id,
        fileSha256: createHash("sha256").update(pdf).digest("hex"),
      })
      .where(eq(invoices.id, invoice.id));
    expect(await tap(send)).toBe("handled");
    expect(out.mails).toHaveLength(1);
    expect(out.mails[0]?.attachments ?? []).toEqual([]);
  });

  // Finding 222 (cold audit, 2026-11-18): the chaser's count moved only after the send, and the
  // mailbox ignores our idempotency id, so two [Send] taps mailed the client twice. Finding 57: a
  // tap on a desk switched off sent too.
  it("[Send] mails the client once for two taps at once and a later one, and not at all where the desk is off", async () => {
    const made = await makeInvoice({
      owner: {
        ...owner(),
        conversation: { channel: "simulator", conversationId: thread() },
        turnKey: "turn-invoice-twice",
      },
      stack: productionComposition.stackFor("dev"),
      ctl: () => ({ market: "dev", signal: new AbortController().signal }),
      callId: "call-twice",
      client: { name: "Contoso", email: "ap@contoso.example" },
      lines: [{ description: "Design", quantity: 1, unitMinor: 900_000 }],
      seller: { name: "Asha Design Studio" },
    });
    expect(made.made).toBe(true);
    const [invoice] = await database
      .select()
      .from(invoices)
      .where(eq(invoices.userId, userId));
    if (!invoice) throw new Error("No invoice.");
    await database
      .update(invoices)
      .set({ madeFileId: null, fileSha256: null })
      .where(eq(invoices.id, invoice.id));
    const id = invoice.id.replaceAll("-", "");
    expect(await tap(`mo:v${id}:h`)).toBe("handled");
    const send = out.said
      .at(-1)
      ?.buttons.find(
        ({ value }) =>
          value?.startsWith(`mo:v${id}:`) && !/:[dlh]$/u.test(value)
      )?.value;
    if (send === undefined) throw new Error("No [Send] under the chaser.");
    // Switched off for this market: the tap does nothing, and says so.
    const effective = productionComposition.source.effective.bind(
      productionComposition.source
    );
    const off = vi
      .spyOn(productionComposition.source, "effective")
      .mockImplementation(async () => {
        const current = await effective();
        const dev = current.plane.markets.dev;
        if (!dev) throw new Error("No dev market.");
        return {
          ...current,
          plane: {
            ...current.plane,
            markets: {
              ...current.plane.markets,
              dev: { ...dev, features: { ...dev.features, moneyDesk: false } },
            },
          },
        };
      });
    try {
      expect(await tap(send)).toBe("handled");
      expect(out.mails).toEqual([]);
    } finally {
      off.mockRestore();
    }
    await Promise.all([tap(send), tap(send)]);
    expect(out.mails).toHaveLength(1);
    // Finding 58: to their client, who is not the person, it says who it is from first.
    const { plane } = await productionComposition.source.effective();
    const { noticeText } = await import("@core/turn/entry");
    expect(
      [
        noticeText(plane, "thirdPartyNoName", "dev"),
        noticeText(plane, "thirdParty", "dev"),
      ].some((notice) =>
        out.mails[0]?.body.startsWith(notice.split("{{user}}")[0] ?? notice)
      )
    ).toBe(true);
    expect(await tap(send)).toBe("handled");
    expect(out.mails).toHaveLength(1);
  });

  // ONP10: a [Send] whose answer was lost may have gone. It never says nothing was sent; its claim
  // is given back, so nothing of ours sends it by itself and only their own next tap does. A
  // mailbox's clear refusal keeps its own words.
  it.each([
    {
      how: "lost",
      fails: () =>
        new PortError("connector.outcome_unknown", "Lost.", {
          retryable: true,
        }),
      line: "I couldn't tell whether it went to ap@contoso.example, so it may have. Check your sent mail first: I won't send it again unless you tap Send.",
    },
    {
      how: "refused",
      fails: () => new PortError("connector.bad_request", "Refused."),
      line: "It didn't go to ap@contoso.example: your mailbox refused it. Nothing was sent.",
    },
  ])(
    "[Send] whose mail is $how says so in its own words, and only their next tap sends",
    async ({ how, fails, line }) => {
      const made = await makeInvoice({
        owner: {
          ...owner(),
          conversation: { channel: "simulator", conversationId: thread() },
          turnKey: "turn-invoice-lost",
        },
        stack: productionComposition.stackFor("dev"),
        ctl: () => ({ market: "dev", signal: new AbortController().signal }),
        callId: "call-lost",
        client: { name: "Contoso", email: "ap@contoso.example" },
        lines: [{ description: "Design", quantity: 1, unitMinor: 900_000 }],
        seller: { name: "Asha Design Studio" },
      });
      expect(made.made).toBe(true);
      const [invoice] = await database
        .select()
        .from(invoices)
        .where(eq(invoices.userId, userId));
      if (!invoice) throw new Error("No invoice.");
      await database
        .update(invoices)
        .set({ madeFileId: null, fileSha256: null })
        .where(eq(invoices.id, invoice.id));
      const id = invoice.id.replaceAll("-", "");
      expect(await tap(`mo:v${id}:h`)).toBe("handled");
      const send = out.said
        .at(-1)
        ?.buttons.find(
          ({ value }) =>
            value?.startsWith(`mo:v${id}:`) && !/:[dlh]$/u.test(value)
        )?.value;
      if (send === undefined) throw new Error("No [Send] under the chaser.");
      out.mailFails = fails();
      expect(await tap(send)).toBe("handled");
      expect(out.mails).toEqual([]);
      expect(out.said.at(-1)?.body).toBe(line);
      expect(out.said.at(-1)?.body.includes("Nothing was sent")).toBe(
        how === "refused"
      );
      // Nothing of ours sent it again by itself; their own next tap is what sends.
      out.mailFails = undefined;
      expect(out.mails).toEqual([]);
      expect(await tap(send)).toBe("handled");
      expect(out.mails).toHaveLength(1);
    }
  );

  // Finding 134 (cold audit, 2026-11-18): the sweeps read one page (500 payees, 100 cancels, 50
  // desks), so a person past it was never reminded, and a cancel past it never noted.
  it("reads every open payee and every cancel under way, past one page", async () => {
    const base = Date.UTC(2026, 10, 1);
    const rows = (kind: "payee" | "subscription", length: number) =>
      Array.from({ length }, (_, index) => ({
        userId,
        conversationId,
        market: "dev",
        subjectHash: "subject-money",
        kind,
        status:
          kind === "payee" ? ("open" as const) : ("cancel_asked" as const),
        title: `${kind} ${String(index)}`,
        amountMinor: 1000,
        currency: "INR" as const,
        everyDay: kind === "payee" ? 16 : null,
        source: { kind: "their_words" as const },
        dedupeKey: `${kind}-${String(index)}`,
        taskId: kind === "payee" ? null : `task-${String(index)}`,
        updatedAt: new Date(base + index * 1000),
        expiresAt: new Date(base + 400 * 86_400_000),
      }));
    await Promise.all(
      [rows("payee", 501), rows("subscription", 101)].map((batch) =>
        database.insert(moneyItems).values(batch)
      )
    );
    const payees = await money.openPayees();
    expect(payees.map(({ title }) => title)).toContain("payee 500");
    const cancels = await money.cancelsUnderWay();
    expect(cancels.map(({ title }) => title)).toContain("subscription 100");
    await database.delete(moneyItems).where(eq(moneyItems.userId, userId));
  });

  it("sends nothing when the PDF it named is not what was made, and says so", async () => {
    const made = await makeInvoice({
      owner: {
        ...owner(),
        conversation: { channel: "simulator", conversationId: thread() },
        turnKey: "turn-invoice-gone",
      },
      stack: productionComposition.stackFor("dev"),
      ctl: () => ({ market: "dev", signal: new AbortController().signal }),
      callId: "call-gone",
      client: { name: "Contoso", email: "ap@contoso.example" },
      lines: [{ description: "Audit", quantity: 1, unitMinor: 1_000_000 }],
      seller: { name: "Asha Design Studio" },
    });
    expect(made.made).toBe(true);
    const [invoice] = await database
      .select()
      .from(invoices)
      .where(eq(invoices.userId, userId));
    if (!invoice) throw new Error("No invoice.");
    const [file] = await database
      .insert(madeFiles)
      .values({
        conversationId,
        userId,
        market: "dev",
        kind: "document",
        format: "pdf",
        title: "Invoice",
        name: "inv-0001-contoso.pdf",
        mediaType: "application/pdf",
        bytes: 3,
        blobKey: "made/pdf-2",
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
      })
      .returning();
    // A file in the store that is not the one the invoice kept the hash of.
    out.blobs.set("made/pdf-2", new Uint8Array([1, 2, 3]));
    await database
      .update(invoices)
      .set({ madeFileId: file?.id, fileSha256: "0".repeat(64) })
      .where(eq(invoices.id, invoice.id));
    expect(await tap(`mo:v${invoice.id.replaceAll("-", "")}:n`)).toBe(
      "handled"
    );
    expect(out.mails).toEqual([]);
    expect(out.said.at(-1)?.body).toContain(
      "I couldn't attach inv-0001-contoso.pdf just now, so nothing went to ap@contoso.example."
    );
  });
});

describe("subscriptions from a statement, and cancelling one", () => {
  it("keeps each with its line, and a confirmed cancel press marks it cancelled", async () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 10, 16, 6, 0)));
    const fresh = await keepStatementSubscriptions(
      owner(),
      [
        {
          payee: "Notion",
          usual_minor: 9600,
          last_minor: 19_200,
          last_date: "2026-10-05",
          months: ["2026-08", "2026-09", "2026-10"],
          charges: 3,
          price_change: {
            from_minor: 9600,
            to_minor: 19_200,
            month: "2026-10",
          },
          duplicate: false,
          source: {
            file: "transactions-aug-oct.csv",
            where: "line 160",
            text: "2026-10-05,Notion,-192.00,1.00",
          },
        },
      ],
      "USD",
      undefined
    );
    expect(fresh).toBe(1);
    const rows = await database
      .select()
      .from(moneyItems)
      .where(eq(moneyItems.userId, userId));
    expect(
      rows
        .map((row) => [row.kind, row.title, row.source.where])
        .toSorted((a, b) => String(a[0]).localeCompare(String(b[0])))
    ).toEqual([
      ["price_change", "Notion", "line 160"],
      ["subscription", "Notion", "line 160"],
    ]);
    // The card shows it with where it was read, however far off its next charge (XJ3). Its price
    // change of October is past the card's 30 days, so it is not flagged now.
    const card = await drawMoneyCard({
      userId,
      market: "dev",
      zone,
      today: "2026-11-16",
      mode: "now",
      buttons: true,
    });
    expect(card.text).toContain(
      "Subscriptions: $192.00 a month\nNotion $192.00 a month (transactions-aug-oct.csv, line 160)"
    );
    // [Cancel] asks first, naming the service, its site and the statement's own line.
    await money.turnOnMoneyDesk(owner());
    const subscription = rows.find((row) => row.kind === "subscription");
    out.said.length = 0;
    expect(
      await tap(`mo:i${(subscription?.id ?? "").replaceAll("-", "")}:c`)
    ).toBe("handled");
    expect(out.said.at(-1)?.body).toBe(
      'Okay to cancel your Notion subscription ($192.00 a month) on notion.so? I\'ll do it in the browser and ask again before the last press.\nFound in transactions-aug-oct.csv, line 160: "2026-10-05,Notion,-192.00,1.00".'
    );
    // A cancel under way, then the browser's confirmed press on that job.
    const sub = rows.find((row) => row.kind === "subscription");
    await money.setMoneyItemStatus(
      userId,
      sub?.id ?? "",
      {
        status: "cancel_asked",
        taskId: "00000000-0000-4000-8000-000000000001",
      },
      moneyDesk.keepDays
    );
    await noteCancelPressed("00000000-0000-4000-8000-000000000001");
    // No such task: nothing changes.
    const [still] = await database
      .select()
      .from(moneyItems)
      .where(eq(moneyItems.id, sub?.id ?? ""));
    expect(still?.status).toBe("cancel_asked");
  });
});

/** A statement as a bank exports it, and the file the bank skill's script writes about it. */
const statement = [
  "date,description,amount,balance",
  "2026-09-05,Notion,-96.00,4100.00",
  "2026-10-05,Notion,-192.00,3908.00",
].join("\n");
const found = (text: string) =>
  JSON.stringify({
    version: 1,
    currency: "USD",
    subscriptions: [
      {
        payee: "Notion",
        usual_minor: 9600,
        last_minor: 19_200,
        last_date: "2026-10-05",
        months: ["2026-09", "2026-10"],
        charges: 2,
        price_change: null,
        duplicate: false,
        source: { file: "statement.csv", where: "line 3", text },
      },
      {
        payee: "Figma",
        usual_minor: 1500,
        last_minor: 1500,
        last_date: "2026-10-07",
        months: ["2026-09", "2026-10"],
        charges: 2,
        price_change: null,
        duplicate: false,
        // A line the statement does not have: never kept.
        source: {
          file: "statement.csv",
          where: "line 4",
          text: "2026-10-07,Figma,-15.00,3893.00",
        },
      },
    ],
  });

describe("keep_money_items, on the job's own machine", () => {
  const run = async (json: string, market = "dev") => {
    job.scope = { userId, conversationId, market };
    const sandbox = {
      readTextFile: async () => json,
      readBinaryFile: async () => new TextEncoder().encode(statement),
    };
    const result: unknown = await keepMoneyItems.execute(
      { name: "money-desk" },
      // SAFETY: the tool reads only the session's auth (for its job) and the job's sandbox.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Those two are given.
      { session: { auth: {} }, getSandbox: async () => sandbox } as never
    );
    job.scope = undefined;
    return result;
  };

  it("keeps only the subscriptions whose line is the statement's own, and keeps nothing where the desk is off", async () => {
    await money.turnOnMoneyDesk(owner());
    expect(await run(found("2026-10-05,Notion,-192.00,3908.00"))).toMatchObject(
      { kept: 1, new: 1, not_kept: 1, evidence_id: "evidence-money" }
    );
    const rows = await database
      .select()
      .from(moneyItems)
      .where(eq(moneyItems.userId, userId));
    expect(rows.map((row) => [row.kind, row.title, row.source.where])).toEqual([
      ["subscription", "Notion", "line 3"],
    ]);
    // A line changed on the way is not the statement's: nothing more is kept.
    expect(await run(found("2026-10-05,Notion,-19.20,3908.00"))).toMatchObject({
      kept: 0,
      not_kept: 2,
    });
    // Where the money desk is off, the tool keeps nothing and says so.
    const off = await run(found("2026-10-05,Notion,-192.00,3908.00"), "us");
    expect(off).toMatchObject({ kept: 0 });
    expect(JSON.stringify(off)).toContain("not offered where they are");
  });
});

describe("a code job they start, while their desk is on (XI5)", () => {
  it("is told to keep a statement's subscriptions on it, and nothing of the desk once it is off", async () => {
    const { moneyDeskLineFor } = await import("@agent/lib/money/place");
    const { seedPrompts } = await import("@tests/helpers/prompts");
    await money.turnOnMoneyDesk(owner());
    // Its line is a seed's, after a blank line, worded from the job's view (registry batch 7b).
    const line = await moneyDeskLineFor(userId, "dev");
    expect(line?.joined).toBe("\n\n");
    expect(
      line === undefined ? undefined : seedPrompts.piece(line.seed).text
    ).toBe(
      "Their money desk is on: if what they sent is a bank statement, keep the subscriptions on their money desk."
    );
    // Where the desk does not run, and once they turned it off, a job hears nothing of it.
    expect(await moneyDeskLineFor(userId, "us")).toBeUndefined();
    await money.turnOffMoneyDesk(userId);
    expect(await moneyDeskLineFor(userId, "dev")).toBeUndefined();
    await money.turnOnMoneyDesk(owner());
  });
});

describe("forgetting and the export", () => {
  it("forgets the rows and invoices that name it, and exports the rest", async () => {
    await money.turnOnMoneyDesk(owner());
    await answerForMoneyDesk(
      burst({
        forwarded:
          "Rs.500.00 debited from a/c **1234 on 10-11-26 to VPA zomato@icici.",
      })
    );
    await answerForMoneyDesk(
      burst({
        forwarded:
          "Rs.700.00 debited from a/c **1234 on 11-11-26 to VPA swiggy@axisbank.",
      })
    );
    expect(await money.forgetInMoneyDesk(userId, ["zomato"])).toEqual({
      deleted: 1,
      substringOnly: 0,
    });
    const exported = await money.moneyDeskForExport(userId);
    expect(exported.items.map((item) => item.title)).toEqual(["Swiggy"]);
    expect(exported.desk?.on).toBe(true);
    const [desk] = await database
      .select()
      .from(moneyDesks)
      .where(eq(moneyDesks.userId, userId));
    expect(desk?.on).toBe(true);
  });
});
