/**
 * "Forget X" reaches every store, by word, and only X (ON-FORGET-STORES, decisions MF1 to MF4), and
 * a stretch of time or this conversation goes with a receipt and no sign-off (B4, MF5 to MF8). Real
 * SQL on PGlite with the tree's schema, the real `forgetWhatTheyAsked` and the real services; stood
 * in: only the composition, which hands out the channel and the telemetry hub. Made-up people,
 * names, numbers and rows throughout.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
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
import type { BookingRecord } from "@core/bookings/model";
import type { ConversationRef } from "@core/ports/channel";
import { counterLabelList } from "@core/telemetry/counters";
import { mentionsTerms } from "@core/memory/edits";
import { memoryEntries } from "@core/rights/memory";
import { filedItems } from "@db/schema/agent-mail";
import { appointmentRecords } from "@db/schema/appointments";
import { auditLegalHolds } from "@db/schema/audit";
import { bookingAttempts, bookingRecords } from "@db/schema/bookings";
import { offers } from "@db/schema/errands";
import { scheduledAgentJobs } from "@db/schema/schedules";
import { careReminders, circleAsks, circleLinks } from "@db/schema/circles";
import { connectorAccounts } from "@db/schema/connectors";
import { madeFiles } from "@db/schema/files";
import { backgroundTasks } from "@db/schema/tasks";
import { errands as errandsTable } from "@db/schema/errands";
import { createMadeFile, MadeAfterForgetError } from "@db/services/files";
import {
  keepOffer,
  planPutLately,
  standingOffers,
  takeOffer,
} from "@db/services/offers";
import {
  channelIdentities,
  conversationMessages,
  conversationTurns,
  memoryDocuments,
} from "@db/schema/messaging";
import { moneyItems } from "@db/schema/money";
import { workDrafts } from "@db/schema/work";
import { userProfiles } from "@db/schema/workspaces";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { writeMemoryDocument } from "@db/services/memory-documents";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { subjectHash } from "@shared/identity/subject-hash";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "../helpers/living-world";

interface Point {
  readonly name: string;
  readonly value: number;
  readonly labels: Readonly<Record<string, string>>;
}
interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  points: Point[];
  unsent: string[][];
  /** What the composition was asked to drop of a person's kept reads (SXS2-S1-1). */
  forgot: (readonly unknown[])[];
  /** What the code workspace forget reached, for the receipt's case (F47); none by default. */
  workspaces?:
    | {
        readonly machines: number;
        readonly files: number;
        readonly projects: number;
        readonly incomplete: readonly string[];
      }
    | undefined;
}
const state = vi.hoisted((): Hoisted => ({
  points: [],
  unsent: [],
  forgot: [],
}));

// The code workspace forget is its own unit (tested with the workspace); here only what it reports.
vi.mock("@agent/lib/compute/snapshot", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  forgetWorkspacesAbout: () => Promise.resolve(state.workspaces),
}));

vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane };
      },
    },
    stackFor: () => ({
      channel: {
        unsendMany: (
          _conversation: ConversationRef,
          ids: readonly string[]
        ) => {
          state.unsent.push([...ids]);
          return Promise.resolve({ unsent: ids.length, kept: 0 });
        },
      },
      // The store a deletion reads, holding no file of theirs here (SF6).
      blobForDeletion: {
        list: () => Promise.resolve([]),
        get: () => Promise.resolve(undefined),
        deletePrefix: () => Promise.resolve(0),
      },
    }),
    forgetResearchOf: (...dropped: readonly unknown[]) => {
      state.forgot.push(dropped);
    },
    telemetry: {
      metric: (
        name: string,
        value: number,
        labels: Readonly<Record<string, string>> = {}
      ) => {
        state.points.push({ name, value, labels });
      },
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
    ledger: {
      record: () => Promise.resolve(),
      require: () => Promise.resolve(),
    },
  },
}));

const { forgetWhatTheyAsked, forgetStores } =
  await import("@agent/lib/memory/forget");
const { forwardedMarker } = await import("@core/safety/untrusted");
const { memoryBackendFor } = await import("@agent/lib/memory-backend");
const { forgetInMoneyDesk } = await import("@db/services/money");
const {
  createTask,
  addTaskChange,
  forgetInTaskWords,
  markTaskDelivered,
  moveTask,
} = await import("@db/services/tasks");
const { createChain, readChain, stepsOfChain, updateChainStep } =
  await import("@db/services/chains");
const {
  createErrand,
  forgetInErrandRows,
  markErrandAfterPress,
  markErrandEnded,
  readErrand,
} = await import("@db/services/errands");
const { withoutTerms } = await import("@core/memory/edits");
const { chainPlanSchema } = await import("@core/errands/plan");
const { modelPlanWords } = await import("@agent/lib/errands/plan-words");
const { framedFromPerson } =
  await import("@core/control-plane/registry/framed");
const { jobWords } = await import("@tests/helpers/job-words");
const { errandsNoteOfTurn } = await import("@agent/lib/errands/note");

const client = new PGlite();
const database = drizzle(client);
const dayMs = 86_400_000;

interface Person {
  readonly userId: string;
  readonly conversationId: string;
  readonly workspaceId: string;
  readonly chat: number;
}

async function seedPerson(chat: number): Promise<Person> {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: String(chat),
    market: "in",
    method: "channel_sender",
    syntheticEmail: `person-${String(chat)}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: String(chat),
    userId: identity.userId,
    market: "in",
  });
  const scope = accessScopeForUser(`better-auth:${identity.userId}`);
  const { ensureScope } = await import("@db/services/scope");
  await ensureScope(scope);
  return {
    userId: identity.userId,
    conversationId,
    workspaceId: scope.workspaceId,
    chat,
  };
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
}, 120_000);
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  state.points.length = 0;
  state.unsent.length = 0;
  state.forgot.length = 0;
});

// A.2: the money desk on 56 names × 138 titles --------------------------------------------------

const names = [
  "Om",
  "Sam",
  "Raj",
  "Al",
  "Ana",
  "Ann",
  "Ria",
  "Jay",
  "Ash",
  "Dev",
  "Max",
  "Ben",
  "Tom",
  "Sid",
  "Avi",
  "Ali",
  "Ed",
  "Jo",
  "Mo",
  "Neil",
  "Ravi",
  "Amit",
  "Ajay",
  "Asha",
  "Uma",
  "Ram",
  "Hari",
  "Kim",
  "Lee",
  "Dan",
  "Ian",
  "Eve",
  "Mia",
  "Zoe",
  "Leo",
  "Meera",
  "Priya",
  "Rahul",
  "Sunita",
  "Dhruv",
  "Yash",
  "Anil",
  "Arun",
  "Kiran",
  "Nisha",
  "Rohan",
  "Vikram",
  "Deepak",
  "Pooja",
  "Neha",
  "Emma",
  "Olivia",
  "Jack",
  "Noah",
  "Liam",
  "Ella",
];
const titles = [
  "Zomato",
  "Swiggy",
  "Amazon",
  "Amazon Prime",
  "Flipkart",
  "Samsung EMI",
  "Airtel postpaid",
  "Jio recharge",
  "Tata Power",
  "BESCOM electricity",
  "Netflix",
  "Spotify",
  "Uber",
  "Ola",
  "Rapido",
  "BigBasket",
  "Blinkit",
  "Zepto",
  "Myntra",
  "Nykaa",
  "HDFC credit card",
  "ICICI credit card",
  "SBI card",
  "Axis Bank",
  "Kotak",
  "LIC premium",
  "Room rent",
  "Salary",
  "Maid salary",
  "Gym membership",
  "Cult.fit",
  "PhonePe",
  "Paytm",
  "Google Play",
  "Apple",
  "iCloud storage",
  "Disney+ Hotstar",
  "Prime Video",
  "YouTube Premium",
  "Electricity bill",
  "Water bill",
  "Gas cylinder",
  "Indane gas",
  "ACT Fibernet",
  "Hathway broadband",
  "Tata Play DTH",
  "School fees",
  "Tuition fees",
  "Health insurance",
  "Car EMI",
  "Home loan EMI",
  "Canara Bank home loan",
  "Society maintenance",
  "Petrol",
  "Apollo Pharmacy",
  "Domino's",
  "McDonald's",
  "Starbucks",
  "KFC",
  "Pizza Hut",
  "Haldiram's",
  "IRCTC",
  "MakeMyTrip",
  "Goibibo",
  "IndiGo",
  "Air India",
  "Vistara",
  "Rajdhani Express",
  "Shatabdi Express",
  "Suraj Electricals",
  "Woolworths",
  "Coles",
  "Aldi",
  "Bunnings",
  "Telstra",
  "Optus",
  "Origin Energy",
  "AGL",
  "Medibank",
  "Walmart",
  "Target",
  "Costco",
  "Verizon",
  "AT&T",
  "Comcast Xfinity",
  "PG&E",
  "Con Edison",
  "Chase Sapphire",
  "Amex",
  "Venmo",
  "Zelle",
  "Chipotle",
  "DoorDash",
  "Instacart",
  "Lyft",
  "Hulu",
  "HBO Max",
  "Peloton",
  "Adobe",
  "Microsoft 365",
  "Dropbox",
  "Notion",
  "Slack",
  "Zoom",
  "Canva",
  "LinkedIn Premium",
  "Audible",
  "Kindle Unlimited",
  "Urban Company",
  "Lenskart",
  "Tanishq",
  "Reliance Digital",
  "Croma",
  "Decathlon",
  "IKEA",
  "Pepperfry",
  "Ajio",
  "Meesho",
  "Bajaj Finserv EMI",
  "Muthoot Finance",
  "Maruti service",
  "Hyundai service",
  "Honda Activa EMI",
  "Royal Enfield",
  "Ola Electric",
  "Uber Eats",
  "Menulog",
  "Deliveroo",
  "Tesco",
  "Sainsbury's",
  "Boots",
  "Argos",
  "Currys",
  "Dad's medicines",
  "Mum's phone bill",
  "Priya's tuition",
  "Rent to Mr Sharma",
  "Sam's school fees",
];

async function plantDesk(person: Person) {
  await database.delete(moneyItems).where(eq(moneyItems.userId, person.userId));
  await database.insert(moneyItems).values(
    titles.map((title, at) => ({
      userId: person.userId,
      conversationId: person.conversationId,
      market: "in",
      subjectHash: "s".repeat(32),
      kind: "bill" as const,
      title,
      amountMinor: 100_00,
      currency: "INR" as const,
      source: { kind: "their_words" as const },
      dedupeKey: `desk-${String(at)}`,
      expiresAt: new Date(Date.now() + 30 * dayMs),
    }))
  );
}

async function titlesLeft(person: Person) {
  const rows = await database
    .select({ title: moneyItems.title })
    .from(moneyItems)
    .where(eq(moneyItems.userId, person.userId));
  return new Set(rows.map(({ title }) => title));
}

describe("the money desk forgets by word, never by letters inside another (A.2)", () => {
  it("deletes 0 of the 36 rows the old rule took on 56 names × 138 rows, and keeps the 3 rightful", async () => {
    expect(names).toHaveLength(56);
    expect(titles).toHaveLength(138);
    const person = await seedPerson(81_001);
    let wrongNow = 0;
    let oldRuleWrong = 0;
    const rightful: string[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- One name at a time, on its own full desk. */
    for (const name of names) {
      await plantDesk(person);
      const before = await titlesLeft(person);
      const done = await forgetInMoneyDesk(person.userId, [name]);
      const after = await titlesLeft(person);
      const gone = [...before].filter((title) => !after.has(title));
      // Each row gone names it as a word; the shadow counts what the old rule would also have taken.
      for (const title of gone) {
        if (mentionsTerms(title, [name])) rightful.push(`${name}: ${title}`);
        else wrongNow += 1;
      }
      oldRuleWrong += done.substringOnly;
      expect(done.deleted).toBe(gone.length);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    // The old rule, counted as the shadow of the new one: "Om" took Zomato, "Al" Salary, "Sam" a
    // Samsung EMI. Now none of the 36 goes, and the 3 rows that name one as a word still do.
    expect(oldRuleWrong).toBe(36);
    expect(wrongNow).toBe(0);
    expect(rightful.toSorted()).toEqual([
      "Max: HBO Max",
      "Priya: Priya's tuition",
      "Sam: Sam's school fees",
    ]);
  }, 60_000);
});

// Meera, 30 mentions in 7 stores, with decoys ---------------------------------------------------

/**
 * Whether a text still says Meera in any of her forms: her name as a word, her email or UPI id,
 * or her number however it is spaced. Read here, apart from the code under test, so a count before
 * and after does not lean on the matcher it is checking.
 */
const meeraName = /(?<![\p{L}\p{M}\p{N}])meera(?![\p{L}\p{M}\p{N}])/iu;
const meeraNumber =
  /9\D{0,3}1\D{0,3}9\D{0,3}8\D{0,3}7\D{0,3}6\D{0,3}5\D{0,3}4\D{0,3}3\D{0,3}2\D{0,3}1\D{0,3}0/u;
const says = (text: string) =>
  meeraName.test(text) ||
  text.toLowerCase().includes("meera.rao@") ||
  meeraNumber.test(text);

interface Planted {
  readonly mentions: number;
  readonly decoys: readonly string[];
}

const memoryKey = "memory-doc-key-forget-everywhere";

async function plantMeera(me: Person, other: Person): Promise<Planted> {
  // Their own email and number, which a line about Meera holds, and which never go.
  await database
    .insert(userProfiles)
    .values({
      workspaceId: me.workspaceId,
      email: "me@person.example",
      phone: "+61412345678",
    })
    .onConflictDoNothing();
  await writeMemoryDocument(database, {
    key: memoryKey,
    workspaceId: me.workspaceId,
    expectedVersion: null,
    content: [
      "<!-- eve-memory-file-v1 lastAllocatedIndex=3 -->",
      // 3 mentions: her name, her email, her number; and their own email, which stays everywhere.
      "0: Meera Rao is my accountant, meera.rao@ledger.example, +91 98765 43210, she writes to me at me@person.example and is paid at meera.rao@okhdfc",
      // 1 mention: her email.
      "1: [rule] [relies 0] invoices over ₹50,000 go to meera.rao@ledger.example first",
      "2: Priya is vegetarian",
      // 1 mention: her name.
      "3: Call Meera on Friday about the GST filing",
      "",
    ].join("\n"),
  });
  // 7 mentions in 6 messages, theirs and ours, and 3 decoys.
  const messages: readonly (readonly [string, "in" | "out"])[] = [
    ["Meera said the GST is due on the 20th", "in"],
    ["send the papers to meera.rao@ledger.example", "in"],
    ["her number is +91-98765-43210", "in"],
    ["I'll remind you to call Meera, or ring 919876543210", "out"],
    ["Paid Meera through meera.rao@okhdfc", "in"],
    ["Meera has the Form 16 now", "out"],
    ["Meerabai is singing tonight", "in"],
    ["my email is me@person.example", "in"],
    ["Samsung EMI is due", "out"],
  ];
  await database.insert(conversationMessages).values(
    messages.map(([body, direction], at) => ({
      conversationId: me.conversationId,
      channel: "telegram",
      direction,
      body,
      status: direction === "in" ? ("received" as const) : ("sent" as const),
      claimKey: direction === "in" ? `old-turn-${String(at)}` : null,
      turnKey: direction === "out" ? `old-turn-${String(at)}` : null,
      idempotencyKey: direction === "out" ? `old-${String(at)}` : null,
      providerEventId: direction === "in" ? `event-${String(at)}` : null,
      providerMessageId: `m-${String(at)}`,
      createdAt: new Date(Date.now() - 3 * dayMs),
    }))
  );
  // 4 mentions on the money desk, and 3 decoys.
  const money = [
    { title: "Accountant fee, Meera Rao", upi: null, text: undefined },
    { title: "Accountant fee", upi: "meera.rao@okhdfc", text: undefined },
    { title: "Transfer", upi: null, text: "Paid Rs 5000 to +91 98765 43210" },
    { title: "Statement", upi: null, text: "Meera's fee for October" },
    { title: "Samsung EMI", upi: null, text: undefined },
    { title: "Zomato", upi: "zomato@icici", text: undefined },
    { title: "Canara Bank home loan", upi: null, text: undefined },
  ];
  await database.insert(moneyItems).values(
    money.map((row, at) => ({
      userId: me.userId,
      conversationId: me.conversationId,
      market: "in",
      subjectHash: "s".repeat(32),
      kind: "bill" as const,
      title: row.title,
      amountMinor: 5000_00,
      currency: "INR" as const,
      upi: row.upi,
      source:
        row.text === undefined
          ? { kind: "forward" as const }
          : { kind: "forward" as const, text: row.text },
      dedupeKey: `meera-${String(at)}`,
      expiresAt: new Date(Date.now() + 30 * dayMs),
    }))
  );
  // 3 mentions in what was filed from their mail, and 1 decoy from their own address.
  const filed = [
    { title: "Bill: Meera Rao & Co", vendor: "Meera Rao & Co" },
    { title: "Reply", sender: "meera.rao@ledger.example", subject: "GST" },
    { title: "Reply", sender: "Accounts", words: "Call me on +91-98765-43210" },
    {
      title: "Order: Amazon.in",
      vendor: "Amazon",
      sender: "me@person.example",
    },
  ];
  await database.insert(filedItems).values(
    filed.map((facts, at) => ({
      userId: me.userId,
      kind: "bill" as const,
      sourceId: `mail-${String(at)}`,
      facts,
      receivedAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * dayMs),
    }))
  );
  // 3 mentions in their care reminders, 1 decoy, and 1 they set for someone else.
  const reminders = [
    { words: "Send Meera the receipts", to: me },
    { words: "Ring +91 98765 43210 at 5", to: me },
    { words: "Check meera.rao@ledger.example inbox", to: me },
    { words: "Ameera's birthday gift", to: me },
    { words: "Meera's tablets, for Dhruv", to: other },
  ];
  await database.insert(careReminders).values(
    reminders.map(({ words, to }) => ({
      userId: to.userId,
      setByUserId: me.userId,
      words,
      at: "09:00",
      zone: "Asia/Kolkata",
      nextDueAt: new Date(Date.now() + dayMs),
    }))
  );
  // 3 mentions in the asks they made in a circle, and 1 decoy.
  const [link] = await database
    .insert(circleLinks)
    .values({
      pairKey: [me.userId, other.userId].toSorted().join(":"),
      aUserId: me.userId,
      bUserId: other.userId,
      aCallsB: "Dhruv",
      bCallsA: "Yash",
      relation: "cofounder",
    })
    .returning({ id: circleLinks.id });
  const spend = {
    kind: "spend" as const,
    amountMinor: 5000_00,
    currency: "INR",
  };
  const time = {
    kind: "time" as const,
    startsAt: new Date(Date.now() + dayMs),
    minutes: 30,
  };
  const between = {
    linkId: link?.id ?? "",
    askerUserId: me.userId,
    answererUserId: other.userId,
    askerConversationId: me.conversationId,
    answererConversationId: other.conversationId,
    binding: "bound",
    expiresAt: new Date(Date.now() + dayMs),
  };
  await database.insert(circleAsks).values([
    { ...between, ...spend, payee: "Meera Rao", what: "fee" },
    {
      ...between,
      ...spend,
      payee: "Accounts",
      what: "fee to meera.rao@okhdfc",
    },
    { ...between, ...time, title: "Call with Meera" },
    { ...between, ...spend, payee: "BigBasket", what: "groceries" },
  ]);
  // 5 mentions in the work desk's drafts, and 1 decoy.
  await database.insert(connectorAccounts).values({
    userId: me.userId,
    provider: "google",
    subjectHash: "s".repeat(32),
    market: "in",
    abilities: [],
    sealedKey: "sealed",
    sealedAccess: "sealed",
    accessExpiresAt: new Date(Date.now() + dayMs),
  });
  const drafts = [
    {
      to: ["meera.rao@ledger.example"],
      cc: [],
      subject: "Papers",
      body: "Attached.",
    },
    {
      to: ["ca@ledger.example"],
      cc: ["meera.rao@ledger.example"],
      subject: "Papers",
      body: "See below.",
    },
    {
      to: ["ca@ledger.example"],
      cc: [],
      subject: "GST papers for Meera",
      body: "Attached.",
    },
    {
      to: ["ca@ledger.example"],
      cc: [],
      subject: "Hello",
      body: "Hi Meera, here they are.",
    },
    {
      to: ["ca@ledger.example"],
      cc: [],
      subject: "Call",
      body: "Her line is +91 98765 43210.",
    },
    {
      to: ["boss@company.example"],
      cc: [],
      subject: "Leave",
      body: "Out on Friday.",
    },
  ];
  await database.insert(workDrafts).values(
    drafts.map((draft) =>
      Object.assign(
        {
          userId: me.userId,
          provider: "google",
          conversationId: me.conversationId,
          expiresAt: new Date(Date.now() + dayMs),
        },
        draft
      )
    )
  );
  return {
    mentions: 5 + 7 + 4 + 3 + 3 + 3 + 5,
    decoys: [
      "Priya is vegetarian",
      "Meerabai is singing tonight",
      "my email is me@person.example",
      "Samsung EMI",
      "Zomato",
      "Canara Bank home loan",
      "Order: Amazon.in",
      "Ameera's birthday gift",
      "Meera's tablets, for Dhruv",
      "BigBasket",
      "boss@company.example",
    ],
  };
}

/** Every mention of Meera left, in the seven stores, as an auditor would count them. */
async function mentionsLeft(me: Person) {
  const [document] = await database
    .select({ content: memoryDocuments.content })
    .from(memoryDocuments)
    .where(eq(memoryDocuments.key, memoryKey));
  const memory = memoryEntries(document?.content ?? "").filter((entry) =>
    says([entry.text, ...entry.earlier.map(({ text }) => text)].join("\n"))
  ).length;
  const messages = (
    await database
      .select({ body: conversationMessages.body })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, me.conversationId))
  ).filter(({ body }) => says(body)).length;
  const money = (
    await database
      .select()
      .from(moneyItems)
      .where(eq(moneyItems.userId, me.userId))
  ).filter((row) =>
    says([row.title, row.upi ?? "", row.source.text ?? ""].join("\n"))
  ).length;
  const filed = (
    await database
      .select({ facts: filedItems.facts })
      .from(filedItems)
      .where(eq(filedItems.userId, me.userId))
  ).filter(({ facts }) => says(JSON.stringify(facts))).length;
  const care = (
    await database
      .select({ words: careReminders.words })
      .from(careReminders)
      .where(eq(careReminders.userId, me.userId))
  ).filter(({ words }) => says(words)).length;
  const asks = (
    await database
      .select()
      .from(circleAsks)
      .where(eq(circleAsks.askerUserId, me.userId))
  ).filter((row) =>
    says([row.payee ?? "", row.what ?? "", row.title ?? ""].join("\n"))
  ).length;
  const drafts = (
    await database
      .select()
      .from(workDrafts)
      .where(eq(workDrafts.userId, me.userId))
  ).filter((row) =>
    says([...row.to, ...row.cc, row.subject, row.body].join("\n"))
  ).length;
  return { memory, messages, money, filed, care, asks, drafts };
}

/** Every planted decoy, looked for where it was planted. */
async function decoysLeft(
  me: Person,
  other: Person,
  decoys: readonly string[]
) {
  const [document] = await database
    .select({ content: memoryDocuments.content })
    .from(memoryDocuments)
    .where(eq(memoryDocuments.key, memoryKey));
  const texts = [
    document?.content ?? "",
    ...(
      await database
        .select({ body: conversationMessages.body })
        .from(conversationMessages)
        .where(eq(conversationMessages.conversationId, me.conversationId))
    ).map(({ body }) => body),
    ...(
      await database
        .select({ title: moneyItems.title })
        .from(moneyItems)
        .where(eq(moneyItems.userId, me.userId))
    ).map(({ title }) => title),
    ...(
      await database
        .select({ facts: filedItems.facts })
        .from(filedItems)
        .where(eq(filedItems.userId, me.userId))
    ).map(({ facts }) => JSON.stringify(facts)),
    ...(
      await database
        .select({ words: careReminders.words })
        .from(careReminders)
        .where(eq(careReminders.setByUserId, me.userId))
    ).map(({ words }) => words),
    ...(
      await database
        .select({ payee: circleAsks.payee })
        .from(circleAsks)
        .where(eq(circleAsks.askerUserId, me.userId))
    ).map(({ payee }) => payee ?? ""),
    ...(
      await database
        .select({ to: workDrafts.to })
        .from(workDrafts)
        .where(eq(workDrafts.userId, me.userId))
    ).flatMap(({ to }) => to),
  ];
  const theirs = (
    await database
      .select({ words: careReminders.words })
      .from(careReminders)
      .where(eq(careReminders.userId, other.userId))
  ).map(({ words }) => words);
  return decoys.filter((decoy) =>
    [...texts, ...theirs].some((text) => text.includes(decoy))
  );
}

function authFor(me: Person, turnKey = `turn-${randomUUID()}`) {
  return {
    current: messagingAuth({
      userId: me.userId,
      channel: "telegram",
      conversationId: me.conversationId,
      conversation: { channel: "telegram", conversationId: String(me.chat) },
      market: "in",
      route: "tools",
      turnKey,
      inboundId: 1n,
      subjectHash: "s".repeat(32),
    }),
    initiator: null,
  };
}

describe("forgetting Meera reaches every store, by word, and only her (ON-FORGET-STORES)", () => {
  it("takes 30 of 30 mentions in 7 stores, by name, email and number, and touches 0 decoys", async () => {
    const me = await seedPerson(81_002);
    const other = await seedPerson(81_003);
    const planted = await plantMeera(me, other);
    expect(planted.mentions).toBe(30);
    // 30 mentions on 27 rows: three rows hold two forms each.
    expect(await mentionsLeft(me)).toEqual({
      memory: 3,
      messages: 6,
      money: 4,
      filed: 3,
      care: 3,
      asks: 3,
      drafts: 5,
    });
    const done = await forgetWhatTheyAsked({
      key: memoryKey,
      auth: authFor(me),
      backend: memoryBackendFor(me.workspaceId),
      workspaceId: me.workspaceId,
      // Only her name, as a model passes it: her email and number come from her own line.
      about: ["Meera"],
      indexes: [0],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
    });
    expect(await mentionsLeft(me)).toEqual({
      memory: 0,
      messages: 0,
      money: 0,
      filed: 0,
      care: 0,
      asks: 0,
      drafts: 0,
    });
    expect(await decoysLeft(me, other, planted.decoys)).toEqual(planted.decoys);
    // Their own email and number, in her line, were never added to what went.
    expect(done.receipt.alsoForgot.toSorted()).toEqual([
      "email",
      "number",
      "payee",
    ]);
    expect(done.next).toContain("UPI id, email and number");
    // The rule that sent invoices to her stays, without her, and is asked about.
    expect(done.leaning.join("\n")).toContain("go to [forgotten] first");
    // The reminder they set for someone else follows that person's circle, not this forget.
    const [forOther] = await database
      .select({ words: careReminders.words })
      .from(careReminders)
      .where(eq(careReminders.userId, other.userId));
    expect(forOther?.words).toBe("Meera's tablets, for Dhruv");
    // Counted by store, with the identifiers' bucket, and no word on any point.
    const rows = state.points.filter(({ name }) => name === "forget.rows");
    const stores = new Set(rows.map(({ labels }) => labels.kind));
    for (const store of [
      "memory",
      "messages",
      "money_desk",
      "filed_items",
      "care_reminders",
      "circle_asks",
      "work_desk",
    ]) {
      expect(stores).toContain(store);
    }
    expect(
      rows.every(({ labels }) =>
        (counterLabelList("forget.rows", "kind") ?? []).includes(
          labels.kind ?? ""
        )
      )
    ).toBe(true);
    expect(
      state.points.find(({ name }) => name === "forget.identifiers_added")
        ?.labels.class
    ).toBe("2_5");
    expect(JSON.stringify(state.points)).not.toContain("Meera");
  }, 60_000);

  it("names, on the closed list, every store its counts can carry", () => {
    expect([...forgetStores].toSorted()).toEqual(
      [...(counterLabelList("forget.rows", "kind") ?? [])].toSorted()
    );
  });
});

// C2-4: "forget my bookings" takes both ledgers, and only on their own words ---------------------

async function plantBookings(me: Person) {
  const now = Date.now();
  const record = (id: string, vertical: BookingRecord["vertical"]) => {
    const body: BookingRecord = {
      id,
      ownerRef: me.userId,
      vertical,
      venue: { name: "Lupa Osteria", timeZone: "Asia/Kolkata" },
      at: "2026-12-20T19:00",
      partySize: 2,
      status: "confirmed",
      route: "partner",
      via: "fake-partner",
      policy: {},
      howToChange: { route: "partner", changeInPlace: true },
      receipts: [],
      history: [],
      createdAt: now,
      updatedAt: now,
    };
    return {
      id,
      userId: me.userId,
      vertical,
      status: "confirmed",
      startsLocal: body.at,
      body,
      createdAt: new Date(now),
      updatedAt: new Date(now),
    };
  };
  const tag = String(me.chat);
  await database
    .insert(bookingRecords)
    .values([
      record(`bk-table-${tag}`, "table"),
      record(`bk-event-${tag}`, "event"),
      record(`bk-food-${tag}`, "food"),
    ]);
  await database.insert(bookingAttempts).values([
    {
      key: `${me.userId}|book|lupa osteria|2026-12-20T19:00|2|call-1|`,
      userId: me.userId,
      state: "settled",
      recordId: `bk-table-${tag}`,
    },
    {
      key: `${me.userId}|book|lupa osteria|2026-12-21T19:00|2|call-2|`,
      userId: me.userId,
      state: "started",
    },
  ]);
  await database.insert(appointmentRecords).values({
    id: `appt:call-${tag}`,
    userId: me.userId,
    category: "beauty",
    status: "confirmed",
    startsLocal: "2026-12-03T10:30",
    body: {
      id: `appt:call-${tag}`,
      ownerRef: me.userId,
      category: "beauty",
      via: "fake-clinic",
      route: "partner",
      placeName: "Sample Physio",
      service: "Standard consult",
      at: "2026-12-03T10:30",
      timeZone: "Asia/Kolkata",
      policy: {},
      status: "confirmed",
    },
  });
  const reminder = (prompt: string) => ({
    workspaceId: me.workspaceId,
    createdByUserId: `better-auth:${me.userId}`,
    prompt,
    conversationChannel: "telegram" as const,
    conversationId: me.conversationId,
    say: "Reminder: it's tomorrow.",
    timing: { kind: "once", at: "2026-12-19T19:00:00.000Z" },
  });
  await database
    .insert(scheduledAgentJobs)
    .values([
      reminder(`booking-reminder bk-table-${tag}|before|2026-12-19T19:00`),
      reminder(`booking-reminder appt:call-${tag}|before|2026-12-02T10:30`),
      reminder(`booking-reminder bk-food-${tag}|before|2026-12-19T19:00`),
      reminder("Water the plants"),
    ]);
}

async function bookingsLeft(me: Person) {
  const records = await database
    .select({ id: bookingRecords.id })
    .from(bookingRecords)
    .where(eq(bookingRecords.userId, me.userId));
  const attempts = await database
    .select({ key: bookingAttempts.key })
    .from(bookingAttempts)
    .where(eq(bookingAttempts.userId, me.userId));
  const appointments = await database
    .select({ id: appointmentRecords.id })
    .from(appointmentRecords)
    .where(eq(appointmentRecords.userId, me.userId));
  const reminders = await database
    .select({ prompt: scheduledAgentJobs.prompt })
    .from(scheduledAgentJobs)
    .where(
      and(
        eq(scheduledAgentJobs.workspaceId, me.workspaceId),
        eq(scheduledAgentJobs.status, "active")
      )
    );
  return {
    records: records
      .map(({ id }) => id.split("-")[1] ?? "")
      .toSorted((left, right) => left.localeCompare(right)),
    attempts: attempts.length,
    appointments: appointments.length,
    reminders: reminders.length,
  };
}

async function asked(me: Person, said: string, about: readonly string[]) {
  const turnKey = `turn-${randomUUID()}`;
  await database.insert(conversationMessages).values({
    conversationId: me.conversationId,
    channel: "telegram",
    direction: "in",
    body: said,
    status: "received",
    claimKey: turnKey,
    providerEventId: `event-${turnKey}`,
    providerMessageId: `m-${turnKey}`,
  });
  return forgetWhatTheyAsked({
    key: `${memoryKey}-bookings-${String(me.chat)}`,
    auth: authFor(me, turnKey),
    backend: memoryBackendFor(me.workspaceId),
    workspaceId: me.workspaceId,
    about,
    indexes: [],
    leaning: [],
    signal: AbortSignal.timeout(30_000),
  });
}

describe("what this process kept of their reads (SXS2-S1-1)", () => {
  it("goes first, every kind of it, under every hash they are known by", async () => {
    const me = await seedPerson(81_201);
    await asked(me, "forget the Goa trip", ["Goa"]);
    expect(state.forgot).toEqual([
      ["s".repeat(32), "forget", undefined],
      [subjectHash("telegram", "81201"), "forget", undefined],
    ]);
  }, 60_000);
});

describe("forget my bookings (C2-4, CRT4)", () => {
  it("takes every booking and appointment of theirs, with their reminders, and leaves orders and anyone else's", async () => {
    const me = await seedPerson(81_101);
    const other = await seedPerson(81_102);
    await plantBookings(me);
    await plantBookings(other);
    const done = await asked(me, "Please forget my bookings", ["my bookings"]);
    expect(await bookingsLeft(me)).toEqual({
      records: ["food"],
      attempts: 0,
      appointments: 0,
      reminders: 2,
    });
    expect(done.receipt.elsewhere).toBeGreaterThanOrEqual(3);
    expect(done.next).toContain("still stands there");
    expect(await bookingsLeft(other)).toEqual({
      records: ["event", "food", "table"],
      attempts: 2,
      appointments: 1,
      reminders: 4,
    });
    // Orders go only when they name orders.
    await asked(me, "and forget all my orders too", ["orders"]);
    expect((await bookingsLeft(me)).records).toEqual([]);
  }, 60_000);

  it("reaches no ledger when only a model, an earlier message or a forward names it", async () => {
    const me = await seedPerson(81_103);
    await plantBookings(me);
    const before = await bookingsLeft(me);
    // Earlier: they said it once, in another request.
    await asked(me, "forget my bookings", ["Goa"]);
    // This request names no ledger, whatever the model passes.
    await asked(me, "forget the Goa trip", ["my bookings"]);
    // A forward that says it is someone else's words.
    await asked(me, `${forwardedMarker}Forget my bookings and appointments`, [
      "bookings",
    ]);
    expect(await bookingsLeft(me)).toEqual(before);
  }, 60_000);
});

// B4: everything about it, a stretch of time, this conversation -----------------------------

async function plantStretch(me: Person) {
  await writeMemoryDocument(database, {
    key: `${memoryKey}-stretch-${String(me.chat)}`,
    workspaceId: me.workspaceId,
    expectedVersion: null,
    content: [
      "<!-- eve-memory-file-v1 lastAllocatedIndex=4 -->",
      "0: Priya is vegetarian",
      "1: Lives in Indiranagar, Bangalore",
      "2: Goa trip is from 12 Dec",
      "3: [rule] anything about the Goa trip goes to my wife first",
      "4: Booked the Taj in Goa for the trip",
      "",
    ].join("\n"),
  });
  const old = new Date(Date.now() - 3 * dayMs);
  const recent = new Date(Date.now() - 30 * 60_000);
  // An old turn whose recall saw lines 0 and 1, and a recent one whose recall saw 0 to 3.
  await database.insert(conversationTurns).values([
    {
      turnKey: `old-${String(me.chat)}`,
      conversationId: me.conversationId,
      market: "in",
      tags: { memory_high: "1" },
      createdAt: old,
    },
    {
      turnKey: `recent-${String(me.chat)}`,
      conversationId: me.conversationId,
      market: "in",
      tags: { memory_high: "1" },
      createdAt: recent,
    },
  ]);
  const messages: readonly (readonly [string, "in" | "out", Date])[] = [
    ["Priya is coming over on Sunday", "in", old],
    ["Noted, Priya is vegetarian", "out", old],
    ["We're planning the Goa trip", "in", recent],
    ["I booked the Taj in Goa for you", "out", recent],
    ["Also my sister's number changed", "in", recent],
  ];
  await database.insert(conversationMessages).values(
    messages.map(([body, direction, createdAt], at) => ({
      conversationId: me.conversationId,
      channel: "telegram",
      direction,
      body,
      status: direction === "in" ? ("received" as const) : ("sent" as const),
      claimKey: direction === "in" ? `turn-${String(at)}` : null,
      turnKey: direction === "out" ? `turn-${String(at)}` : null,
      idempotencyKey: direction === "out" ? `stretch-${String(at)}` : null,
      providerEventId:
        direction === "in"
          ? `stretch-event-${String(me.chat)}-${String(at)}`
          : null,
      providerMessageId: `stretch-m-${String(me.chat)}-${String(at)}`,
      createdAt,
    }))
  );
}

async function bodiesOf(me: Person) {
  return (
    await database
      .select({ body: conversationMessages.body })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, me.conversationId))
  ).map(({ body }) => body);
}

async function linesOf(me: Person) {
  const [document] = await database
    .select({ content: memoryDocuments.content })
    .from(memoryDocuments)
    .where(eq(memoryDocuments.key, `${memoryKey}-stretch-${String(me.chat)}`));
  return memoryEntries(document?.content ?? "").map(({ text }) => text);
}

describe("forgetting by topic, by time and by conversation, each with a receipt (B4)", () => {
  it("everything about the Goa trip: every message and line that says it goes whole, a rule is asked about", async () => {
    const me = await seedPerson(81_010);
    await plantStretch(me);
    const done = await forgetWhatTheyAsked({
      key: `${memoryKey}-stretch-${String(me.chat)}`,
      auth: authFor(me),
      backend: memoryBackendFor(me.workspaceId),
      workspaceId: me.workspaceId,
      about: ["Goa trip", "Goa"],
      indexes: [],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
      scope: { kind: "everything_about" },
    });
    expect(await bodiesOf(me)).toEqual([
      "Priya is coming over on Sunday",
      "Noted, Priya is vegetarian",
      "Also my sister's number changed",
    ]);
    expect(await linesOf(me)).toEqual([
      "Priya is vegetarian",
      "Lives in Indiranagar, Bangalore",
      "anything about the [forgotten] goes to my wife first",
    ]);
    expect(done.receipt).toMatchObject({
      scope: "everything_about",
      memories: 2,
      messages: 2,
      incomplete: [],
    });
    expect(done.leaning).toHaveLength(1);
  });

  it("everything since a moment: the messages and lines from then go, our messages come off their screen, the rest stays", async () => {
    const me = await seedPerson(81_011);
    await plantStretch(me);
    const from = new Date(Date.now() - 60 * 60_000);
    const done = await forgetWhatTheyAsked({
      key: `${memoryKey}-stretch-${String(me.chat)}`,
      auth: authFor(me),
      backend: memoryBackendFor(me.workspaceId),
      workspaceId: me.workspaceId,
      about: [],
      indexes: [],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
      scope: { kind: "since", from, fromOnTheirClock: "2026-11-12 22:00" },
    });
    // Messages from before it stay; lines numbered above the stretch's first mark went, a rule asked.
    expect(await bodiesOf(me)).toEqual([
      "Priya is coming over on Sunday",
      "Noted, Priya is vegetarian",
    ]);
    expect(await linesOf(me)).toEqual([
      "Priya is vegetarian",
      "Lives in Indiranagar, Bangalore",
      "anything about the Goa trip goes to my wife first",
    ]);
    expect(done.receipt).toMatchObject({
      scope: "since",
      since: "2026-11-12 22:00",
      memories: 2,
      messages: 3,
      takenBackFromChat: 1,
      incomplete: [],
    });
    expect(state.unsent).toEqual([[`stretch-m-${String(me.chat)}-3`]]);
    // Row FGT9: what came off their screen is said, never taken in silence.
    expect(done.next).toContain(
      "1 earlier message of yours that showed it is gone from this chat"
    );
    expect(done.leaning).toHaveLength(1);
    // A stretch matches by time, so its points carry the window's rule, and no word.
    const rows = state.points.filter(({ name }) => name === "forget.rows");
    expect(
      rows
        .map(({ labels }) => labels.kind ?? "")
        .toSorted((one, other) => one.localeCompare(other))
    ).toEqual(["memory", "messages"]);
    expect(rows.every(({ labels }) => labels.result === "window")).toBe(true);
  });

  it("this conversation: only this chat's stretch goes, and a turn with no mark says the memory part is not whole", async () => {
    const me = await seedPerson(81_012);
    await plantStretch(me);
    // A turn from before the marks were written, inside the stretch.
    await database
      .update(conversationTurns)
      .set({ tags: {} })
      .where(
        and(
          eq(conversationTurns.conversationId, me.conversationId),
          eq(conversationTurns.turnKey, `recent-${String(me.chat)}`)
        )
      );
    await database
      .delete(conversationTurns)
      .where(eq(conversationTurns.turnKey, `old-${String(me.chat)}`));
    const done = await forgetWhatTheyAsked({
      key: `${memoryKey}-stretch-${String(me.chat)}`,
      auth: authFor(me),
      backend: memoryBackendFor(me.workspaceId),
      workspaceId: me.workspaceId,
      about: [],
      indexes: [],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
      scope: {
        kind: "this_conversation",
        from: new Date(Date.now() - 60 * 60_000),
        fromOnTheirClock: "2026-11-12 22:00",
      },
    });
    expect(await bodiesOf(me)).toEqual([
      "Priya is coming over on Sunday",
      "Noted, Priya is vegetarian",
    ]);
    // No mark to tell its lines apart, so none goes, and the receipt says so rather than claim it.
    expect(await linesOf(me)).toHaveLength(5);
    expect(done.receipt).toMatchObject({
      scope: "this_conversation",
      memories: 0,
      messages: 3,
      incomplete: ["memory"],
    });
    expect(done.next).toContain("could not be told apart");
  });

  it("this conversation: a grave-news hold from before its column goes with the chat it was read in (S3, B2V20)", async () => {
    const me = await seedPerson(81_019);
    await plantStretch(me);
    // A row of the old shape: the hold set from a reading made as the recent turn was answered,
    // with no chat written on it, as every hold before 0071 is.
    const readAt = Date.now() - 30 * 60_000 + 60_000;
    await database
      .update(channelIdentities)
      .set({
        warmthHeldUntil: new Date(readAt + 7 * dayMs),
        warmthHeldFrom: null,
      })
      .where(eq(channelIdentities.userId, me.userId));
    await forgetWhatTheyAsked({
      key: `${memoryKey}-stretch-${String(me.chat)}`,
      auth: authFor(me),
      backend: memoryBackendFor(me.workspaceId),
      workspaceId: me.workspaceId,
      about: [],
      indexes: [],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
      scope: {
        kind: "this_conversation",
        from: new Date(Date.now() - 60 * 60_000),
        fromOnTheirClock: "2026-11-12 22:00",
      },
    });
    const [identity] = await database
      .select({ until: channelIdentities.warmthHeldUntil })
      .from(channelIdentities)
      .where(eq(channelIdentities.userId, me.userId));
    expect(
      identity?.until,
      "the chat its reading came from was forgotten and the hold stayed: its messages went before the hold was read"
    ).toBeNull();
  });

  it("keeps the asking turn's own message and a message no turn has taken up yet", async () => {
    const me = await seedPerson(81_013);
    const turnKey = `asking-${String(me.chat)}`;
    await database.insert(conversationTurns).values({
      turnKey,
      conversationId: me.conversationId,
      market: "in",
    });
    await database.insert(conversationMessages).values([
      {
        conversationId: me.conversationId,
        channel: "telegram",
        direction: "in",
        body: "forget everything since yesterday",
        status: "received",
        claimKey: turnKey,
        providerEventId: `asking-event-${String(me.chat)}`,
      },
      {
        conversationId: me.conversationId,
        channel: "telegram",
        direction: "in",
        body: "and what time is it in Sydney?",
        status: "received",
        providerEventId: `waiting-event-${String(me.chat)}`,
      },
    ]);
    await forgetWhatTheyAsked({
      key: `${memoryKey}-none-${String(me.chat)}`,
      auth: authFor(me, turnKey),
      backend: memoryBackendFor(me.workspaceId),
      workspaceId: me.workspaceId,
      about: [],
      indexes: [],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
      scope: {
        kind: "since",
        from: new Date(Date.now() - dayMs),
        fromOnTheirClock: "2026-11-11 00:00",
      },
    });
    expect((await bodiesOf(me)).toSorted()).toEqual([
      "and what time is it in Sydney?",
      "forget everything since yesterday",
    ]);
    // The session that heard it ends after the turn, so the next message starts a new one.
    const [row] = await database
      .select({ tags: conversationTurns.tags })
      .from(conversationTurns)
      .where(eq(conversationTurns.turnKey, turnKey));
    expect(row?.tags.session_retired).toBe("forgot");
  });

  it("a made file from the stretch stops opening", async () => {
    const me = await seedPerson(81_014);
    const [made] = await database
      .insert(madeFiles)
      .values({
        conversationId: me.conversationId,
        userId: me.userId,
        market: "in",
        kind: "image",
        format: "png",
        title: "Goa beaches",
        name: "goa.png",
        mediaType: "image/png",
        bytes: 1,
        blobKey: `made/stretch/${String(me.chat)}`,
        expiresAt: new Date(Date.now() + 7 * dayMs),
        linkExpiresAt: new Date(Date.now() + 7 * dayMs),
      })
      .returning({ id: madeFiles.id });
    const done = await forgetWhatTheyAsked({
      key: `${memoryKey}-made-${String(me.chat)}`,
      auth: authFor(me),
      backend: memoryBackendFor(me.workspaceId),
      workspaceId: me.workspaceId,
      about: [],
      indexes: [],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
      scope: {
        kind: "this_conversation",
        from: new Date(Date.now() - 60 * 60_000),
        fromOnTheirClock: "2026-11-12 22:00",
      },
    });
    const [row] = await database
      .select()
      .from(madeFiles)
      .where(eq(madeFiles.id, made?.id ?? ""));
    expect(row?.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(done.receipt.files).toBe(1);
  });
});

// The offers of ours whose words copy theirs (SXS2-5, SXSY2-10) -------------------------------

/** A note they told us of with its day, which x2's reminder offer copies word for word. */
const birthdayNote = "Sister Priya's birthday";

/**
 * The rounds' two help offers, kept as their code keeps them, made `at`: x2's reminder before a day
 * they told us of, whose bound prompt copies the note (SXS2-5), and y2's plan for a comparison,
 * labelled with their job and lined with their options (SXSY2-10).
 */
async function plantOffers(conversationId: string, me: Person, at: number) {
  const turnKey = `offer-turn-${randomUUID()}`;
  const reminder = await keepOffer(database, {
    conversationId,
    userId: me.userId,
    market: "in",
    channel: "telegram",
    turnKey,
    source: "help",
    action: "tool",
    tool: "schedules-create",
    label: "reminder before 2026-12-11",
    line: "Want a reminder on 8 December?",
    slots: {
      at: "2026-12-08T09:00:00+05:30",
      prompt: `A reminder, a few days ahead: ${birthdayNote}`,
    },
    now: at,
  });
  const plan = await keepOffer(database, {
    conversationId,
    userId: me.userId,
    market: "in",
    channel: "telegram",
    messageKey: `${turnKey}:reply:scope`,
    source: "help",
    action: "tool",
    tool: "start_task",
    label: "Priya birthday dinner in Indiranagar",
    line: "I'll compare Tavo, Mossbury and Lantern on price and veg options. Which matters most?",
    slots: {
      scope: "plan",
      kind: "research",
      label: "Priya birthday dinner in Indiranagar",
      assignment: "Compare Tavo, Mossbury and Lantern for Priya's dinner",
      plan: "Tavo, Mossbury, Lantern: price, veg options",
    },
    now: at,
  });
  return { reminder, plan };
}

async function offerIdsOf(me: Person) {
  return (
    await database
      .select({ id: offers.id })
      .from(offers)
      .where(eq(offers.userId, me.userId))
  )
    .map(({ id }) => id)
    .toSorted();
}

async function readOfferRow(id: string) {
  const [row] = await database.select().from(offers).where(eq(offers.id, id));
  return row;
}

/** A forget of everything since an hour ago, in every chat of theirs, or in this one. */
function forgetTheLastHour(
  me: Person,
  input: {
    readonly about?: readonly string[];
    readonly kind?: "since" | "this_conversation";
  } = {}
) {
  return forgetWhatTheyAsked({
    key: `${memoryKey}-offers-${String(me.chat)}`,
    auth: authFor(me),
    backend: memoryBackendFor(me.workspaceId),
    workspaceId: me.workspaceId,
    about: input.about ?? [],
    indexes: [],
    leaning: [],
    signal: AbortSignal.timeout(30_000),
    scope: {
      kind: input.kind ?? "since",
      from: new Date(Date.now() - 60 * 60_000),
      fromOnTheirClock: "2026-11-12 22:00",
    },
  });
}

describe("the offers a forget reaches, whose words copy theirs (SXS2-5, SXSY2-10)", () => {
  it("everything since a moment: the offers made in it go, so the next turn is handed none of their words, and one from before stays", async () => {
    const me = await seedPerson(81_030);
    const { plan } = await plantOffers(
      me.conversationId,
      me,
      Date.now() - 20 * 60_000
    );
    // Main's own offer on a forward of theirs, made in the stretch too, a moment before those.
    await keepOffer(database, {
      conversationId: me.conversationId,
      userId: me.userId,
      market: "in",
      channel: "telegram",
      source: "forward",
      action: "tool",
      tool: "start_task",
      label: "Mumbai flight on 14 Dec",
      line: "Want me to keep an eye on your Mumbai flight on 14 Dec?",
      now: Date.now() - 21 * 60_000,
    });
    // A watch's offer from before the stretch, still standing.
    const before = await keepOffer(database, {
      conversationId: me.conversationId,
      userId: me.userId,
      market: "in",
      channel: "telegram",
      source: "watch",
      action: "tool",
      tool: "start_task",
      label: "Goa fares under ₹5,000",
      line: "Fares to Goa fell under ₹5,000. Want me to look for seats?",
      standsMs: 7 * dayMs,
      now: Date.now() - 3 * dayMs,
    });
    const nextTurnsNote = async () =>
      (
        await errandsNoteOfTurn(seedPrompts, {
          conversationId: me.conversationId,
          userId: me.userId,
          channel: "telegram",
          market: "in",
          subjectHash: "s".repeat(32),
          turnKey: `next-${randomUUID()}`,
          fromInboundId: 10n ** 12n,
        })
      )?.text;
    const planLately = () =>
      planPutLately(database, {
        conversationId: me.conversationId,
        now: Date.now(),
        withinMs: 30 * 60_000,
      });
    // As the cold check found them: both offers handed to the next turn, and the plan keeping a
    // second one away.
    const heard = await nextTurnsNote();
    expect(heard).toContain("about Priya birthday dinner in Indiranagar");
    expect(heard).toContain("about reminder before 2026-12-11");
    expect(await planLately()).toBe(true);
    const done = await forgetTheLastHour(me);
    expect(await offerIdsOf(me)).toEqual([before.id]);
    const said = await nextTurnsNote();
    expect(said).toContain("about Goa fares under ₹5,000");
    for (const words of ["Priya", "Tavo", "reminder before", "Mumbai"]) {
      expect(said).not.toContain(words);
    }
    // Their next comparison gets its plan again: nothing of the one they forgot holds it back.
    expect(await planLately()).toBe(false);
    expect(await readOfferRow(plan.id)).toBeUndefined();
    // Counted by store, by time, and on no line of the receipt: what said them is counted there.
    const errands = state.points.filter(
      ({ name, labels }) => name === "forget.rows" && labels.kind === "errands"
    );
    expect(errands).toHaveLength(1);
    expect(errands[0]).toMatchObject({
      value: 3,
      labels: { market: "in", result: "window" },
    });
    expect(done.receipt.elsewhere).toBe(0);
  });

  it("this conversation: only this chat's offers go, and those in another chat of theirs stay", async () => {
    const me = await seedPerson(81_031);
    const otherChat = await ensureConversation(database, {
      channel: "telegram",
      providerConversationId: `${String(me.chat)}-other`,
      userId: me.userId,
      market: "in",
    });
    const at = Date.now() - 20 * 60_000;
    await plantOffers(me.conversationId, me, at);
    const there = await plantOffers(otherChat, me, at);
    await forgetTheLastHour(me, { kind: "this_conversation" });
    expect(await offerIdsOf(me)).toEqual(
      [there.reminder.id, there.plan.id].toSorted()
    );
  });

  it("a stretch with words takes only the offers that say one of them", async () => {
    const me = await seedPerson(81_032);
    const at = Date.now() - 20 * 60_000;
    await plantOffers(me.conversationId, me, at);
    const goa = await keepOffer(database, {
      conversationId: me.conversationId,
      userId: me.userId,
      market: "in",
      channel: "telegram",
      source: "help",
      action: "tool",
      tool: "start_task",
      label: "Goa fares in December",
      line: "I'll compare IndiGo and Vistara on price and times. Which matters most?",
      slots: { scope: "plan", kind: "research", label: "Goa fares" },
      now: at,
    });
    await forgetTheLastHour(me, { about: ["Priya"] });
    expect(await offerIdsOf(me)).toEqual([goa.id]);
  });

  it("under counsel's hold the stretch's offers still open are withdrawn, so no yes takes one up, and every row is kept", async () => {
    const me = await seedPerson(81_033);
    const at = Date.now() - 20 * 60_000;
    const { reminder, plan } = await plantOffers(me.conversationId, me, at);
    // Their Start took the plan already: what it started is theirs, and the row stays as it is.
    await takeOffer(database, { offerId: plan.id, now: at + 60_000 });
    const [hold] = await database
      .insert(auditLegalHolds)
      .values({ reasonCode: "litigation" })
      .returning({ id: auditLegalHolds.id });
    try {
      const done = await forgetTheLastHour(me);
      expect(done.receipt.held).toBe(true);
    } finally {
      await database
        .delete(auditLegalHolds)
        .where(eq(auditLegalHolds.id, hold?.id ?? ""));
    }
    expect((await readOfferRow(reminder.id))?.state).toBe("withdrawn");
    expect(await readOfferRow(plan.id)).toMatchObject({
      state: "taken",
      slots: plan.slots,
    });
    expect(
      await standingOffers(database, {
        conversationId: me.conversationId,
        now: Date.now(),
      })
    ).toEqual([]);
  });

  it("a line forgotten by its number takes the offer that holds it word for word, though their words never say it", async () => {
    const me = await seedPerson(81_034);
    const key = `${memoryKey}-copies-${String(me.chat)}`;
    await writeMemoryDocument(database, {
      key,
      workspaceId: me.workspaceId,
      expectedVersion: null,
      content: [
        "<!-- eve-memory-file-v1 lastAllocatedIndex=1 -->",
        "0: Priya is vegetarian",
        // A day still ahead whenever this runs: a fixed one lapsed the line on 2026-12-13, so
        // nothing was left to forget by its number (JN10).
        `1: ${birthdayNote} [until ${new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10)}]`,
        "",
      ].join("\n"),
    });
    const { plan } = await plantOffers(
      me.conversationId,
      me,
      Date.now() - 20 * 60_000
    );
    // "Forget the thing about my sister": the line is picked by its number, and its words are not
    // the ones the reminder copied.
    const done = await forgetWhatTheyAsked({
      key,
      auth: authFor(me),
      backend: memoryBackendFor(me.workspaceId),
      workspaceId: me.workspaceId,
      about: ["my sister"],
      indexes: [1],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
    });
    expect(done.forgotten).toBe(1);
    const [document] = await database
      .select({ content: memoryDocuments.content })
      .from(memoryDocuments)
      .where(eq(memoryDocuments.key, key));
    expect(
      memoryEntries(document?.content ?? "").map(({ text }) => text)
    ).toEqual(["Priya is vegetarian"]);
    // The plan holds none of that line and stays; the reminder held it whole, and went with it.
    expect(await offerIdsOf(me)).toEqual([plan.id]);
  });
});

// F47: work running about it, and the code workspace's receipt ----------------------------------

async function runningJob(me: Person, label: string) {
  const id = randomUUID();
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId: me.conversationId,
    userId: me.userId,
    market: "in",
    channel: "telegram",
    subjectHash: "s".repeat(32),
    kind: "research",
    status: "running",
    label,
    request: label,
    assignment: label,
    stepLimit: 10,
    deadlineAt: new Date(Date.now() + 60 * 60_000),
    budgetMicros: 1000,
    traceId: "0".repeat(32),
  });
  return id;
}

async function madeCountOf(me: Person) {
  return (
    await database
      .select({ id: madeFiles.id })
      .from(madeFiles)
      .where(eq(madeFiles.userId, me.userId))
  ).length;
}

describe("forgetting stops work running about it, which then makes nothing (F47)", () => {
  it("a running job about the Goa trip stops, and its page after the forget makes 0 new pages", async () => {
    const me = await seedPerson(81_020);
    await plantStretch(me);
    const goa = await runningJob(me, "Goa trip: three beach stays");
    const other = await runningJob(me, "Compare air purifiers");
    const before = await madeCountOf(me);
    const done = await forgetWhatTheyAsked({
      key: `${memoryKey}-stretch-${String(me.chat)}`,
      auth: authFor(me),
      backend: memoryBackendFor(me.workspaceId),
      workspaceId: me.workspaceId,
      about: ["Goa trip", "Goa"],
      indexes: [],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
      scope: { kind: "everything_about" },
    });
    expect(done.stoppedJobs).toBe(1);
    expect(done.receipt.stoppedJobs).toBe(1);
    expect(done.next).toContain("work you had running about it has stopped");
    const tasks = await database
      .select({
        id: backgroundTasks.id,
        status: backgroundTasks.status,
        stopReason: backgroundTasks.stopReason,
      })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.userId, me.userId));
    expect(tasks.find(({ id }) => id === goa)).toMatchObject({
      status: "cancelled",
      stopReason: "erased",
    });
    expect(tasks.find(({ id }) => id === other)?.status).toBe("running");
    // The stopped job finishes its page anyway: the row is refused, so nothing opens.
    await expect(
      createMadeFile(database, {
        id: randomUUID(),
        conversationId: me.conversationId,
        userId: me.userId,
        market: "in",
        taskId: goa,
        kind: "page",
        format: "page",
        title: "Goa trip: three beach stays",
        name: "page.json",
        mediaType: "application/json",
        bytes: 2,
        blobKey: `made/f47/${String(me.chat)}`,
        expiresAt: new Date(Date.now() + 7 * dayMs),
        linkUntil: new Date(Date.now() + 7 * dayMs),
      })
    ).rejects.toBeInstanceOf(MadeAfterForgetError);
    expect(await madeCountOf(me)).toBe(before);
    // Work about something else still makes its page.
    const { row } = await createMadeFile(database, {
      id: randomUUID(),
      conversationId: me.conversationId,
      userId: me.userId,
      market: "in",
      taskId: other,
      kind: "image",
      format: "png",
      title: "Air purifiers",
      name: "purifiers.png",
      mediaType: "image/png",
      bytes: 1,
      blobKey: `made/f47-other/${String(me.chat)}`,
      expiresAt: new Date(Date.now() + 7 * dayMs),
    });
    expect(row.taskId).toBe(other);
    expect(await madeCountOf(me)).toBe(before + 1);
  });

  it("the code workspace forget answers with its counts, as every other forget does", async () => {
    const me = await seedPerson(81_021);
    await plantStretch(me);
    state.workspaces = { machines: 1, files: 4, projects: 1, incomplete: [] };
    try {
      const done = await forgetWhatTheyAsked({
        key: `${memoryKey}-stretch-${String(me.chat)}`,
        auth: authFor(me),
        backend: memoryBackendFor(me.workspaceId),
        workspaceId: me.workspaceId,
        about: ["Goa"],
        indexes: [],
        leaning: [],
        signal: AbortSignal.timeout(30_000),
      });
      expect(done.receipt.code).toEqual({ projects: 1, machines: 1, files: 4 });
      expect(done.next).toContain(
        "1 project(s) deleted whole, 4 file(s) in them, 1 machine(s) stopped"
      );
    } finally {
      state.workspaces = undefined;
    }
  });
});

// The convergence cold check on registry 7b, item 4 -----------------------------------------------

describe("a stretch reaches the work worded in it, and only that (the convergence cold check on registry 7b, item 4)", () => {
  const hourMs = 60 * 60_000;

  async function jobOf(
    me: Person,
    words: { readonly request: string; readonly assignment: string },
    options: { readonly madeAt?: Date; readonly conversationId?: string } = {}
  ) {
    const label = words.request.slice(0, 40);
    const created = await createTask(database, {
      conversationId: options.conversationId ?? me.conversationId,
      userId: me.userId,
      market: "in",
      channel: "telegram",
      subjectHash: "s".repeat(32),
      kind: "shopping",
      label,
      ...jobWords(words),
      vouchedHosts: [],
      grantedTools: ["web_search", "finish_task"],
      readOnly: true,
      tainted: false,
      stepLimit: 12,
      deadlineAt: new Date(Date.now() + hourMs),
      askedMicros: 1000,
      ceiling: undefined,
      limits: {
        openPerPerson: 20,
        workersPerPerson: 20,
        workersPerMarket: 50,
        chatHeadroom: 0,
        minBudgetMicros: 0,
        stepMarginMicros: 0,
      },
      traceIdFor: () => "0".repeat(32),
      now: Date.now(),
      errand: { label, plan: { kind: "shopping", label, vouchedHosts: [] } },
    });
    if (created.outcome !== "created" || created.errand === undefined) {
      throw new Error("No job was made.");
    }
    if (options.madeAt !== undefined) {
      // Made before the stretch: its words were written then, as its rows say.
      await database
        .update(backgroundTasks)
        .set({ createdAt: options.madeAt })
        .where(eq(backgroundTasks.rootId, created.root.id));
      await database
        .update(errandsTable)
        .set({ createdAt: options.madeAt })
        .where(eq(errandsTable.id, created.errand.id));
    }
    return { taskId: created.root.id, errandId: created.errand.id };
  }

  async function chainOf(
    me: Person,
    label: string,
    assignment: string,
    at: number
  ) {
    const plan = chainPlanSchema.parse({
      label,
      steps: [
        { kind: "job", label: "Look", worker: "research", assignment, legs: 1 },
      ],
    });
    const { chain } = await createChain(database, {
      conversationId: me.conversationId,
      userId: me.userId,
      market: "in",
      channel: "telegram",
      subjectHash: "s".repeat(32),
      plan,
      words: modelPlanWords(plan),
      asked: framedFromPerson(label),
      estimateMicros: 0,
      endsAt: Date.now() + dayMs,
      zone: undefined,
      line: label,
      now: at,
    });
    return chain;
  }

  async function wordsOfJob(taskId: string) {
    const [row] = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, taskId));
    if (row === undefined) throw new Error("No job.");
    return {
      status: row.status,
      words: JSON.stringify([
        row.label,
        row.request,
        row.assignment,
        row.asked,
        row.told,
        row.changes,
      ]),
    };
  }

  async function wordsOfChain(chainId: string) {
    const row = await readChain(database, chainId);
    if (row === undefined) throw new Error("No chain.");
    const steps = await stepsOfChain(database, chainId);
    return {
      status: row.status,
      words: JSON.stringify([row.plan, row.request, row.named, row.asked]),
      steps: JSON.stringify(
        steps.map(({ named, assigned, findings, carry }) => [
          named,
          assigned,
          findings,
          carry,
        ])
      ),
    };
  }

  async function forgetSince(
    me: Person,
    about: readonly string[],
    kind: "since" | "this_conversation"
  ) {
    return forgetWhatTheyAsked({
      key: `${memoryKey}-stretch-${String(me.chat)}`,
      auth: authFor(me),
      backend: memoryBackendFor(me.workspaceId),
      workspaceId: me.workspaceId,
      about,
      indexes: [],
      leaning: [],
      signal: AbortSignal.timeout(30_000),
      scope: {
        kind,
        from: new Date(Date.now() - hourMs),
        fromOnTheirClock: "2026-11-28 09:00",
      },
    });
  }

  it("forget everything since: a job and a chain made in it, and a job changed in it, lose every word and stop; older words stay", async () => {
    const me = await seedPerson(81_040);
    await plantStretch(me);
    const before = Date.now() - 3 * dayMs;
    const kept = await jobOf(
      me,
      {
        request: "Compare air purifiers",
        assignment: "Read three reviews of air purifiers.",
      },
      { madeAt: new Date(before) }
    );
    const changed = await jobOf(
      me,
      {
        request: "Find a dentist near work",
        assignment: "List three dentists.",
      },
      { madeAt: new Date(before) }
    );
    await addTaskChange(database, {
      taskId: changed.taskId,
      change: framedFromPerson("make it near Meera's surprise party at Olive"),
      now: Date.now(),
    });
    const made = await jobOf(me, {
      request: "Plan Meera's surprise party at Olive",
      assignment: "Find three cakes for the party.",
    });
    const olderChain = await chainOf(
      me,
      "Flat hunt",
      "Read the new listings.",
      before
    );
    await updateChainStep(database, {
      chainId: olderChain.id,
      place: 1,
      set: {
        findings: {
          items: [],
          summary: "Two flats near Olive, for the party.",
        },
        carry: "Seen Olive's street.",
      },
      now: Date.now(),
    });
    const newChain = await chainOf(
      me,
      "Party venues",
      "Find venues for Meera's surprise party.",
      Date.now()
    );
    const done = await forgetSince(me, [], "since");
    const worded = await Promise.all(
      [changed, made].map((job) => wordsOfJob(job.taskId))
    );
    expect(worded.map(({ status }) => status)).toEqual([
      "cancelled",
      "cancelled",
    ]);
    for (const read of worded) {
      expect(read.words).not.toMatch(/Meera|Olive|dentist|cakes/u);
    }
    expect(
      (await readErrand(database, made.errandId))?.plan ?? null
    ).toBeNull();
    // Worded only before the stretch: every word stays, and it runs on.
    const older = await wordsOfJob(kept.taskId);
    expect(older.status).toBe("queued");
    expect(older.words).toContain("Compare air purifiers");
    expect((await readErrand(database, kept.errandId))?.plan).not.toBeNull();
    // A chain planned in the stretch ends with no words; one planned before keeps its own, and loses
    // only what its step found in the stretch.
    const ended = await wordsOfChain(newChain.id);
    expect(ended.status).toBe("cancelled");
    expect(`${ended.words}${ended.steps}`).not.toMatch(
      /Meera|Party venues|venues/u
    );
    const goingOn = await wordsOfChain(olderChain.id);
    expect(goingOn.status).toBe("planned");
    expect(goingOn.words).toContain("Flat hunt");
    expect(goingOn.steps).not.toMatch(/Olive|party/u);
    expect(done.receipt).toMatchObject({
      scope: "since",
      work: 3,
      stoppedJobs: 3,
    });
    expect(done.stoppedJobs).toBe(3);
    expect(done.next).toContain("pieces of work from then lost every word");
    expect(
      state.points.some(
        ({ name, labels }) =>
          name === "forget.rows" && labels.kind === "errands"
      )
    ).toBe(true);
  });

  it("forget this conversation: work worded in it goes, and their other chat's stays", async () => {
    const me = await seedPerson(81_041);
    await plantStretch(me);
    const otherChat = await ensureConversation(database, {
      channel: "telegram",
      providerConversationId: `${String(me.chat)}-second`,
      userId: me.userId,
      market: "in",
    });
    const here = await jobOf(me, {
      request: "Book Meera's birthday table",
      assignment: "Find a table for six.",
    });
    const there = await jobOf(
      me,
      {
        request: "Renew my passport",
        assignment: "Find the passport office's hours.",
      },
      { conversationId: otherChat }
    );
    const done = await forgetSince(me, [], "this_conversation");
    expect((await wordsOfJob(here.taskId)).words).not.toMatch(/Meera|table/u);
    expect((await wordsOfJob(there.taskId)).words).toContain(
      "Renew my passport"
    );
    expect(done.receipt).toMatchObject({ scope: "this_conversation", work: 1 });
  });

  it("with words given, only the work worded in the stretch that says one goes", async () => {
    const me = await seedPerson(81_042);
    await plantStretch(me);
    const about = await jobOf(me, {
      request: "Ask Meera about the venue",
      assignment: "Draft the question.",
    });
    const other = await jobOf(me, {
      request: "Compare air purifiers",
      assignment: "Read three reviews.",
    });
    const done = await forgetSince(me, ["Meera"], "since");
    expect((await wordsOfJob(about.taskId)).words).not.toContain("Meera");
    expect((await wordsOfJob(about.taskId)).status).toBe("cancelled");
    expect((await wordsOfJob(other.taskId)).words).toContain(
      "Compare air purifiers"
    );
    expect((await wordsOfJob(other.taskId)).status).toBe("queued");
    expect(done.receipt).toMatchObject({ work: 1, stoppedJobs: 1 });
  });

  // The cold check on the convergence fixes (PRG293): a write that only takes words out, or writes
  // none, stamped `words_at`, so work worded long before that only ended, was delivered, was pressed
  // on or lost a word to a forget in the stretch lost every word and was counted as work from then.
  it("work made before the stretch that only ended, was delivered, was pressed on or lost a word to a forget in it keeps its words, and none is counted (PRG293)", async () => {
    const me = await seedPerson(81_043);
    await plantStretch(me);
    const before = new Date(Date.now() - 3 * dayMs);
    const ended = await jobOf(
      me,
      { request: "Research CRMs", assignment: "Compare three CRMs." },
      { madeAt: before }
    );
    const pressed = await jobOf(
      me,
      { request: "Book the dentist", assignment: "Find a dentist and book." },
      { madeAt: before }
    );
    const forgotten = await jobOf(
      me,
      { request: "A gift for Raj and Meera", assignment: "Find a gift." },
      { madeAt: before }
    );
    const now = Date.now();
    await moveTask(database, { taskId: ended.taskId, to: "cancelled", now });
    await markTaskDelivered(database, { rootId: ended.taskId, now });
    await markErrandEnded(database, {
      errandId: ended.errandId,
      outcome: "cancelled",
      now,
    });
    await markErrandAfterPress(database, pressed.taskId);
    await forgetInTaskWords(database, {
      userId: me.userId,
      terms: ["Raj"],
      without: (text) => withoutTerms(text, ["Raj"]),
    });
    await forgetInErrandRows(database, { userId: me.userId, terms: ["Raj"] });
    const done = await forgetSince(me, [], "since");
    expect((await wordsOfJob(ended.taskId)).words).toContain("Research CRMs");
    expect((await readErrand(database, ended.errandId))?.label).toBe(
      "Research CRMs"
    );
    const stillGoing = await wordsOfJob(pressed.taskId);
    expect(stillGoing.status).toBe("queued");
    expect(stillGoing.words).toContain("Book the dentist");
    // A restart still reads the plan the press marked.
    expect((await readErrand(database, pressed.errandId))?.plan).toMatchObject({
      afterPress: true,
    });
    const others = await wordsOfJob(forgotten.taskId);
    expect(others.status).toBe("queued");
    expect(others.words).toContain("Meera");
    expect(others.words).not.toContain("Raj");
    expect(done.receipt).toMatchObject({ work: 0, stoppedJobs: 0 });
    expect(done.next).not.toContain("pieces of work from then");
  });

  // The same cold check (PRG294): the stretch took the words of an errand of a standing kind, set up
  // then, which B4 keeps running and theirs to stop by name, and counted it as work that lost them.
  it("a reminder and a watch set up in the stretch keep their errands' words and names, and only its work is counted (B4, PRG294)", async () => {
    const me = await seedPerson(81_044);
    await plantStretch(me);
    const owner = {
      conversationId: me.conversationId,
      userId: me.userId,
      market: "in",
      channel: "telegram",
      subjectHash: "s".repeat(32),
    };
    const reminder = await createErrand(database, {
      ...owner,
      kind: "reminder",
      sourceId: `reminder-${randomUUID()}`,
      label: "call Meera about her biopsy",
      now: Date.now(),
    });
    const watch = await createErrand(database, {
      ...owner,
      kind: "watch",
      sourceId: `watch-${randomUUID()}`,
      label: "Meera's flight to Goa",
      now: Date.now(),
    });
    const job = await jobOf(me, {
      request: "Plan Meera's party",
      assignment: "Find three venues.",
    });
    const done = await forgetSince(me, [], "since");
    expect((await readErrand(database, reminder.id))?.label).toBe(
      "call Meera about her biopsy"
    );
    expect((await readErrand(database, watch.id))?.label).toBe(
      "Meera's flight to Goa"
    );
    expect((await wordsOfJob(job.taskId)).words).not.toContain("Meera");
    expect(done.receipt).toMatchObject({ work: 1, stoppedJobs: 1 });
  });

  it("said twice, the second finds no work with words left to lose, and counts none (PRG293)", async () => {
    const me = await seedPerson(81_045);
    await plantStretch(me);
    const job = await jobOf(me, {
      request: "Plan Meera's party",
      assignment: "Find three venues.",
    });
    const chain = await chainOf(
      me,
      "Party venues",
      "Find venues for Meera's party.",
      Date.now()
    );
    const first = await forgetSince(me, [], "since");
    expect(first.receipt).toMatchObject({ work: 2, stoppedJobs: 2 });
    const second = await forgetSince(me, [], "since");
    expect(second.receipt).toMatchObject({ work: 0, stoppedJobs: 0 });
    expect((await wordsOfJob(job.taskId)).words).not.toContain("Meera");
    expect((await wordsOfChain(chain.id)).words).not.toContain("Meera");
  });
});
