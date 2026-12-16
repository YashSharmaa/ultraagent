/**
 * The held-read store through the real gate (the speed design's first round, step S1; decisions
 * SXS2-S1-1 to SXS2-S1-4). A person's own calendar and mail reads are kept for the turn that read
 * them, never across their messages and never for a sweep's or a watch's read, and only where the
 * market's `speculation` is on; a change through that account drops them, a read that began before
 * it included; a read done ahead writes nothing (no ledger row, no record of what was read) until a
 * turn of theirs takes it, whose rows are then those its own read would have written; a read ahead
 * of mail, of another method's kind or with the switch off is refused before the gate; and its cost
 * row says `speculation` and `speculative`. Anywhere but its kind's own read, the gate refuses it
 * (decision SXS2-S1-6): a send, a mailbox and a calendar change, a thread read, another
 * connection's read and a sign-in's renewal, for each kind, and every other entry of the gate, with
 * no vendor reached and no row written, while a person's own call goes on. That only the reads a
 * kind names may name their method to the gate, so every other method of every port refuses one,
 * is read from the source in `tests/speed/speculation-kinds.test.ts`. Made-up adapters, accounts
 * and words only.
 */
import { describe, expect, it } from "vitest";
import { createComposition } from "@compose/stack";
import type { CostLedgerRow } from "@compose/metering";
import type { DeliveredInput } from "@compose/sends";
import {
  countSkipped,
  countThrough,
  createResearchShared,
  forgetHeldReads,
  readThrough,
} from "@compose/research";
import { speculation } from "@config/settings";
import type { AuditEventInput } from "@core/audit/events";
import type { ControlPlaneInput, DecisionRow } from "@core/control-plane/types";
import type { CalendarEvent, CalendarPort } from "@core/ports/calendar";
import { defineAdapter, plannedAdapter, PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import type { ChannelPort } from "@core/ports/channel";
import type { LlmPort } from "@core/ports/llm";
import type { MailPort, MailSearchResult } from "@core/ports/mail";
import type { SearchPort } from "@core/ports/search";
import type { TelemetryFields } from "@core/ports/telemetry";
import {
  readAheadRefused,
  readAheadWork,
  speculationKindNames,
} from "@core/speed/speculation/kinds";
import { testHandling, testNow, testPlane } from "@tests/helpers/control-plane";

const placeholders: readonly AnyAdapterDefinition[] = [
  plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-a", "llm") }),
  plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-b", "llm") }),
  plannedAdapter<"channel", ChannelPort>({
    handling: testHandling("chat-a", "channel"),
  }),
  plannedAdapter<"channel", ChannelPort>({
    handling: testHandling("chat-b", "channel"),
  }),
];

/** What reached the made-up vendors, and a read held open until a test lets it land. */
interface Vendor {
  listEvents: number;
  freeBusy: number;
  writes: number;
  mailSearches: number;
  threadReads: number;
  sends: number;
  searches: number;
  hold?: Promise<void> | undefined;
}

const event = (summary: string): CalendarEvent => ({
  id: "event-1",
  summary,
  start: "2026-11-27T15:00:00+05:30",
  end: "2026-11-27T16:00:00+05:30",
  location: undefined,
  description: undefined,
  attendees: [],
  organizer: undefined,
  status: "confirmed",
});

function vendors(vendor: Vendor): readonly AnyAdapterDefinition[] {
  const calendar = defineAdapter({
    handling: testHandling("calendar-a", "calendar"),
    create: (): CalendarPort => ({
      async listEvents() {
        vendor.listEvents += 1;
        const read = vendor.listEvents;
        await vendor.hold;
        return [event(`read ${String(read)}`)];
      },
      freeBusy() {
        vendor.freeBusy += 1;
        return Promise.resolve([{ calendar: "primary", busy: [] }]);
      },
      createEvent() {
        vendor.writes += 1;
        return Promise.resolve(event("made"));
      },
      updateEvent() {
        vendor.writes += 1;
        return Promise.resolve(event("moved"));
      },
      deleteEvent() {
        vendor.writes += 1;
        return Promise.resolve();
      },
    }),
  });
  const mail = defineAdapter({
    handling: testHandling("mail-a", "mail"),
    create: (): MailPort => ({
      search(query) {
        vendor.mailSearches += 1;
        return Promise.resolve([
          {
            id: `m${String(vendor.mailSearches)}`,
            threadId: "t1",
            from: undefined,
            to: undefined,
            subject: query.text,
            date: undefined,
            messageId: undefined,
            snippet: "made up",
            labels: [],
          },
        ]);
      },
      // A thread read and a send land, so one that got past the gate would be seen to.
      readThread(request) {
        vendor.threadReads += 1;
        return Promise.resolve({ id: request.threadId, messages: [] });
      },
      organize() {
        vendor.writes += 1;
        return Promise.resolve({ updated: 1 });
      },
      draft: () => Promise.reject(new Error("not in this test")),
      send() {
        vendor.sends += 1;
        return Promise.resolve({ id: "sent-1", threadId: undefined });
      },
    }),
  });
  const search = defineAdapter({
    handling: testHandling("search-a", "search"),
    create: (): SearchPort => ({
      async search(query, ctl) {
        vendor.searches += 1;
        await vendor.hold;
        ctl.account?.({
          kind: "search",
          state: "finished",
          calls: 1,
          costMicros: 5000,
        });
        return {
          hits: [
            { url: "https://a.example/1", title: "A", snippet: query.text },
          ],
          latencyMs: 1,
        };
      },
    }),
  });
  return [calendar, mail, search];
}

function composed(options: { readonly speculation: boolean }) {
  let now = testNow;
  const vendor: Vendor = {
    listEvents: 0,
    freeBusy: 0,
    writes: 0,
    mailSearches: 0,
    threadReads: 0,
    sends: 0,
    searches: 0,
  };
  const ledger: AuditEventInput[] = [];
  const sources: string[] = [];
  const costs: CostLedgerRow[] = [];
  const decisions: DecisionRow[] = [];
  const delivered: DeliveredInput[] = [];
  const composition = createComposition({
    file: testPlane((input: ControlPlaneInput) => {
      const main = input.stacks.main;
      if (main) {
        main.calendar = ["calendar-a"];
        main.mail = ["mail-a"];
        main.search = ["search-a"];
      }
      const us = input.markets.us;
      if (us)
        us.features = { ...us.features, speculation: options.speculation };
    }),
    registry: [...placeholders, ...vendors(vendor)],
    readEnv: () => undefined,
    refreshMs: 1000,
    production: true,
    now: () => now,
    decisionSink: (rows) => {
      decisions.push(...rows);
      return Promise.resolve();
    },
    ledgerWriter: {
      append: (row) => {
        ledger.push(row);
        return Promise.resolve();
      },
      traceRef: (kind, value) => `${kind}:${value}`,
    },
    writeSources: (rows) => {
      sources.push(...rows.map((row) => `${row.traceId} ${row.sourceKind}`));
      return Promise.resolve();
    },
    writeCost: (row) => {
      costs.push(row);
      return Promise.resolve();
    },
    writeDelivered: (rows) => {
      delivered.push(...rows);
      return Promise.resolve();
    },
    fetch,
  });
  return {
    composition,
    stack: composition.stackFor("us"),
    vendor,
    ledger,
    sources,
    costs,
    decisions,
    delivered,
    later: (ms: number) => {
      now += ms;
    },
  };
}

const hex = (seed: string) => seed.repeat(32).slice(0, 32);

/** Two people, by made-up subject hashes. */
const person = "0123456789abcdef";
const someoneElse = "fedcba9876543210";

/** A tool call in one of their turns. */
function turn(subject: string, turnKey: string, call = "call-1"): Ctl {
  return {
    market: "us",
    signal: new AbortController().signal,
    correlationHash: subject,
    trace: { traceId: hex(turnKey.slice(-1)), turnKey, toolCallId: call },
  };
}

/** A read nobody's turn made: a sweep's, a watch's or a push's look. */
function background(subject: string): Ctl {
  return {
    market: "us",
    signal: new AbortController().signal,
    correlationHash: subject,
  };
}

/** A read done ahead, for the person, of one kind, as `agent/lib/speculation/run.ts` starts it. */
function ahead(subject: string, kind: string, trigger = "offer"): Ctl {
  return {
    market: "us",
    signal: new AbortController().signal,
    correlationHash: subject,
    trace: {
      traceId: hex("e"),
      turnKey: "turn-before",
      work: readAheadWork,
      ahead: { kind, trigger },
    },
  };
}

const access = { accessToken: "made-up-token-1" };
const friday = {
  access,
  calendarId: "primary",
  timeMin: "2026-11-27T00:00:00+05:30",
  timeMax: "2026-11-28T00:00:00+05:30",
  maxResults: 20,
};

/** A ledger's read rows, by what a read's row says and nothing of when. */
function rowsOf(rows: readonly AuditEventInput[]) {
  return rows
    .filter((row) => row.type === "connector.read")
    .map(({ type, subject, target, effectClass, itemCount, dedupeKey }) => ({
      type,
      subject,
      target,
      effectClass,
      itemCount,
      dedupeKey,
    }));
}

describe("a person's own read, kept for its turn", () => {
  it("answers the same read again in the same turn, and reads again in their next one", async () => {
    const { stack, vendor } = composed({ speculation: true });
    const first = await stack.calendar.listEvents(
      friday,
      turn(person, "turn-1")
    );
    const again = await stack.calendar.listEvents(
      friday,
      turn(person, "turn-1", "call-2")
    );
    expect(again).toEqual(first);
    expect(vendor.listEvents).toBe(1);
    // Their next message is news: something may have changed outside the chat.
    const next = await stack.calendar.listEvents(
      friday,
      turn(person, "turn-2")
    );
    expect(vendor.listEvents).toBe(2);
    expect(next[0]?.summary).toBe("read 2");
    // Another person, or another of their accounts, is never answered from it.
    await stack.calendar.listEvents(friday, turn(someoneElse, "turn-2"));
    await stack.calendar.listEvents(
      { ...friday, access: { accessToken: "made-up-token-2" } },
      turn(person, "turn-2", "call-3")
    );
    expect(vendor.listEvents).toBe(4);
  });

  it("keeps nothing for a sweep's or a watch's read, nor where the switch is off", async () => {
    const on = composed({ speculation: true });
    await on.stack.calendar.listEvents(friday, background(person));
    await on.stack.calendar.listEvents(friday, background(person));
    expect(on.vendor.listEvents).toBe(2);
    const off = composed({ speculation: false });
    await off.stack.calendar.listEvents(friday, turn(person, "turn-1"));
    await off.stack.calendar.listEvents(
      friday,
      turn(person, "turn-1", "call-2")
    );
    await off.stack.mail.search(
      { access, text: "from:anna@a.example", maxResults: 5 },
      turn(person, "turn-1", "call-3")
    );
    await off.stack.mail.search(
      { access, text: "from:anna@a.example", maxResults: 5 },
      turn(person, "turn-1", "call-4")
    );
    expect([off.vendor.listEvents, off.vendor.mailSearches]).toEqual([2, 2]);
  });

  it("writes a read's row for a kept read as for one it made, under the turn's one key", async () => {
    const { stack, ledger, composition } = composed({ speculation: true });
    await stack.calendar.listEvents(friday, turn(person, "turn-1"));
    await stack.calendar.listEvents(friday, turn(person, "turn-1", "call-2"));
    await composition.flushObservability();
    const reads = ledger.filter((row) => row.type === "connector.read");
    // Each call writes its row; the ledger keeps one a turn per connector by its key (L11).
    expect(reads).toHaveLength(2);
    expect(reads.every((row) => row.target?.id === "calendar")).toBe(true);
    expect(new Set(reads.map((row) => row.dedupeKey)).size).toBe(1);
  });
});

describe("a change through the account", () => {
  it("drops what its turn kept, and a read that began before it never lands", async () => {
    const { stack, vendor } = composed({ speculation: true });
    await stack.calendar.listEvents(friday, turn(person, "turn-1"));
    await stack.calendar.createEvent(
      {
        access,
        calendarId: "primary",
        event: {
          summary: "Dentist",
          start: "2026-11-27T17:00:00+05:30",
          end: "2026-11-27T18:00:00+05:30",
          attendees: [],
        },
        idempotencyId: "made-up-1",
      },
      turn(person, "turn-1", "call-2")
    );
    await stack.calendar.listEvents(friday, turn(person, "turn-1", "call-3"));
    expect(vendor.listEvents).toBe(2);

    // A read on its way while a change goes through is not kept once it lands.
    const opened = Promise.withResolvers<undefined>();
    vendor.hold = opened.promise;
    const reading = stack.calendar.listEvents(
      friday,
      turn(person, "turn-2", "call-1")
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    await stack.calendar.deleteEvent(
      { access, calendarId: "primary", eventId: "event-1" },
      turn(person, "turn-2", "call-2")
    );
    opened.resolve(undefined);
    vendor.hold = undefined;
    await reading;
    await stack.calendar.listEvents(friday, turn(person, "turn-2", "call-3"));
    expect(vendor.listEvents).toBe(4);
  });

  it("drops a mail search with a change to the mailbox, and leaves the calendar's", async () => {
    const { stack, vendor } = composed({ speculation: true });
    const query = { access, text: "from:anna@a.example", maxResults: 5 };
    await stack.mail.search(query, turn(person, "turn-1"));
    await stack.calendar.listEvents(friday, turn(person, "turn-1", "call-2"));
    await stack.mail.organize(
      { access, messageIds: ["m1"], action: "archive" },
      turn(person, "turn-1", "call-3")
    );
    await stack.mail.search(query, turn(person, "turn-1", "call-4"));
    await stack.calendar.listEvents(friday, turn(person, "turn-1", "call-5"));
    expect([vendor.mailSearches, vendor.listEvents]).toEqual([2, 1]);
  });
});

describe("a forget, a push and an erasure", () => {
  it("drop a person's kept reads: a push their mail alone, an erasure every kind", async () => {
    const { stack, vendor, composition } = composed({ speculation: true });
    const query = { access, text: "from:anna@a.example", maxResults: 5 };
    await stack.mail.search(query, turn(person, "turn-1"));
    await stack.calendar.listEvents(friday, turn(person, "turn-1", "call-2"));
    composition.forgetResearchOf(person, "ping", ["mail"]);
    await stack.mail.search(query, turn(person, "turn-1", "call-3"));
    await stack.calendar.listEvents(friday, turn(person, "turn-1", "call-4"));
    expect([vendor.mailSearches, vendor.listEvents]).toEqual([2, 1]);
    await stack.search.search({ text: "llc fees" }, turn(person, "turn-1"));
    composition.forgetResearchOf(person);
    await stack.mail.search(query, turn(person, "turn-1", "call-5"));
    await stack.calendar.listEvents(friday, turn(person, "turn-1", "call-6"));
    await stack.search.search({ text: "llc fees" }, turn(person, "turn-1"));
    expect([vendor.mailSearches, vendor.listEvents, vendor.searches]).toEqual([
      3, 2, 2,
    ]);
  });
});

describe("a read done ahead", () => {
  it("writes nothing until a turn of theirs takes it, which then writes what its own read would", async () => {
    const held = composed({ speculation: true });
    await held.stack.calendar.listEvents(friday, ahead(person, "calendar_day"));
    await held.composition.flushObservability();
    expect(held.vendor.listEvents).toBe(1);
    expect(held.ledger.filter((row) => row.type === "connector.read")).toEqual(
      []
    );
    expect(held.sources).toEqual([]);

    // Their yes: the turn's own call is answered from it, and writes its own read's rows.
    const taken = await held.stack.calendar.listEvents(
      friday,
      turn(person, "turn-3")
    );
    await held.composition.flushObservability();
    expect(held.vendor.listEvents).toBe(1);
    expect(taken[0]?.summary).toBe("read 1");
    const live = composed({ speculation: true });
    await live.stack.calendar.listEvents(friday, turn(person, "turn-3"));
    await live.composition.flushObservability();
    expect(rowsOf(held.ledger)).toEqual(rowsOf(live.ledger));
    expect(rowsOf(held.ledger)).toHaveLength(1);
    expect(held.sources).toEqual(live.sources);
    expect(held.sources).toHaveLength(1);

    // Taken once: the turn after reads for itself.
    await held.stack.calendar.listEvents(friday, turn(person, "turn-4"));
    expect(held.vendor.listEvents).toBe(2);
  });

  it("is waited for by the turn that asks while it is on its way, and read once", async () => {
    const { stack, vendor } = composed({ speculation: true });
    const opened = Promise.withResolvers<undefined>();
    vendor.hold = opened.promise;
    const early = stack.calendar.listEvents(
      friday,
      ahead(person, "calendar_day")
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    const asked = stack.calendar.listEvents(friday, turn(person, "turn-1"));
    opened.resolve(undefined);
    vendor.hold = undefined;
    const [, answer] = await Promise.all([early, asked]);
    expect(answer[0]?.summary).toBe("read 1");
    expect(vendor.listEvents).toBe(1);
  });

  it("is refused before the gate where the switch is off, for mail, and for another method's kind", async () => {
    const off = composed({ speculation: false });
    await expect(
      off.stack.calendar.listEvents(friday, ahead(person, "calendar_day"))
    ).rejects.toMatchObject({ code: readAheadRefused });
    await expect(
      off.stack.search.search(
        { text: "llc fees" },
        ahead(person, "public_lookup")
      )
    ).rejects.toMatchObject({ code: readAheadRefused });
    const on = composed({ speculation: true });
    await expect(
      on.stack.mail.search(
        { access, text: "from:anna@a.example", maxResults: 5 },
        ahead(person, "calendar_day")
      )
    ).rejects.toMatchObject({ code: readAheadRefused });
    await expect(
      on.stack.calendar.freeBusy(
        {
          access,
          calendars: ["primary"],
          timeMin: friday.timeMin,
          timeMax: friday.timeMax,
          timeZone: "Asia/Kolkata",
        },
        ahead(person, "calendar_day")
      )
    ).rejects.toMatchObject({ code: readAheadRefused });
    await expect(
      on.stack.calendar.listEvents(friday, {
        ...background(person),
        trace: { traceId: hex("e"), work: readAheadWork },
      })
    ).rejects.toMatchObject({ code: readAheadRefused });
    expect([
      off.vendor.listEvents,
      off.vendor.searches,
      on.vendor.mailSearches,
      on.vendor.freeBusy,
      on.vendor.listEvents,
    ]).toEqual([0, 0, 0, 0, 0]);
  });

  it("goes on the cost ledger as speculation's first try, and on the day's count for its caps", async () => {
    const { stack, vendor, costs, composition, ledger, sources } = composed({
      speculation: true,
    });
    await stack.search.search(
      { text: "llc fees" },
      ahead(person, "public_lookup")
    );
    await composition.flushObservability();
    expect(costs).toHaveLength(1);
    expect(costs[0]).toMatchObject({
      work: "speculation",
      attempt: "speculative",
      costMicros: 5000,
    });
    expect(composition.meter.aheadMicros("us", person)).toBe(5000);
    expect(composition.meter.aheadMicros("us", someoneElse)).toBe(0);
    // Nothing of it is written as read until their own search takes it, which asks no vendor.
    expect(ledger.filter((row) => row.type === "web.read")).toEqual([]);
    expect(sources).toEqual([]);
    await stack.search.search({ text: "llc fees" }, turn(person, "turn-1"));
    await composition.flushObservability();
    expect(vendor.searches).toBe(1);
    expect(ledger.filter((row) => row.type === "web.read")).toHaveLength(1);
    expect(sources).toHaveLength(1);
    // A person's own search is its first try, as before.
    await stack.search.search({ text: "other fees" }, turn(person, "turn-1"));
    await composition.flushObservability();
    expect(costs[1]?.attempt).toBeUndefined();
    expect(costs[1]?.work).not.toBe("speculation");
  });
});

/** Whether the gate refused a read ahead, as what was thrown or as the cause it carries. */
function refusedAhead(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  if (cause instanceof PortError && cause.code === readAheadRefused) {
    return true;
  }
  return refusedAhead(cause.cause);
}

/** What came of one call, by its name: refused by the gate, gone through, or what it threw. */
function outcomeOf<T>(name: string, start: () => Promise<T>) {
  return Promise.resolve()
    .then(start)
    .then(
      () => `${name}: went`,
      (cause: unknown) =>
        refusedAhead(cause) ? `${name}: refused` : `${name}: ${String(cause)}`
    );
}

describe("a read done ahead, anywhere but its kind's own read", () => {
  const letter = {
    to: ["anna@a.example"],
    cc: [],
    bcc: [],
    subject: "Made up",
    body: "Made up.",
    idempotencyId: "made-up-send-1",
  };
  const dentist = {
    access,
    calendarId: "primary",
    event: {
      summary: "Dentist",
      start: "2026-11-27T17:00:00+05:30",
      end: "2026-11-27T18:00:00+05:30",
      attendees: [],
    },
    idempotencyId: "made-up-1",
  };

  it("is refused at the gate on a send, a calendar change, a thread read and the like, reaching and writing nothing", async () => {
    const { stack, vendor, ledger, sources, costs, decisions, composition } =
      composed({ speculation: true });
    const outcomes = await Promise.all(
      speculationKindNames.flatMap((kind) => {
        const asIf = ahead(person, kind);
        return [
          outcomeOf(`${kind} send`, () =>
            stack.mail.send({ access, mail: letter }, asIf)
          ),
          outcomeOf(`${kind} organize`, () =>
            stack.mail.organize(
              { access, messageIds: ["m1"], action: "archive" },
              asIf
            )
          ),
          outcomeOf(`${kind} readThread`, () =>
            stack.mail.readThread({ access, threadId: "t1" }, asIf)
          ),
          outcomeOf(`${kind} createEvent`, () =>
            stack.calendar.createEvent(dentist, asIf)
          ),
          outcomeOf(`${kind} deleteEvent`, () =>
            stack.calendar.deleteEvent(
              { access, calendarId: "primary", eventId: "event-1" },
              asIf
            )
          ),
          outcomeOf(`${kind} contacts`, () =>
            stack.contacts.search({ access, text: "anna", pageSize: 5 }, asIf)
          ),
          // A sign-in's renewal, which writes their grant, on Google's connection and another's.
          outcomeOf(`${kind} refresh`, () =>
            stack.connector.refresh({ refreshToken: "made-up-refresh" }, asIf)
          ),
          outcomeOf(`${kind} refresh elsewhere`, () =>
            stack
              .connectorFor("hubspot")
              .refresh({ refreshToken: "made-up-refresh" }, asIf)
          ),
        ];
      })
    );
    expect(outcomes).toEqual(
      speculationKindNames.flatMap((kind) =>
        [
          "send",
          "organize",
          "readThread",
          "createEvent",
          "deleteEvent",
          "contacts",
          "refresh",
          "refresh elsewhere",
        ].map((call) => `${kind} ${call}: refused`)
      )
    );
    await composition.flushObservability();
    expect([vendor.sends, vendor.writes, vendor.threadReads]).toEqual([
      0, 0, 0,
    ]);
    expect([ledger, sources, costs, decisions]).toEqual([[], [], [], []]);

    // A person's own calls go on as ever.
    await stack.mail.send({ access, mail: letter }, turn(person, "turn-1"));
    await stack.calendar.createEvent(dentist, turn(person, "turn-1", "call-2"));
    await stack.mail.readThread(
      { access, threadId: "t1" },
      turn(person, "turn-1", "call-3")
    );
    expect([vendor.sends, vendor.writes, vendor.threadReads]).toEqual([
      1, 1, 1,
    ]);
  });

  it("is refused at every other entry of the gate, before anything is decided, written or run", async () => {
    const { stack, ledger, decisions, composition } = composed({
      speculation: true,
    });
    const asIf = ahead(person, "calendar_day");
    let ran = 0;
    const outcomes = await Promise.all([
      outcomeOf("decide", () => stack.authorize({ port: "mail" }, asIf)),
      outcomeOf("available", () => stack.available("calendar", asIf)),
      outcomeOf("connectable", () => stack.connectable("google", asIf)),
      outcomeOf("throughOwnClient", () =>
        stack.throughOwnClient("search", "search-a", asIf, () => {
          ran += 1;
          return Promise.resolve();
        })
      ),
      outcomeOf("pinned", () =>
        stack.browser.debugEndpoint("browser-a~session-1", asIf)
      ),
      outcomeOf("release", () =>
        stack.connector.revoke({ token: "made-up" }, asIf)
      ),
      outcomeOf("releaseListed", () => stack.blob.delete("people/one", asIf)),
      outcomeOf("everyAdapter", () =>
        stack.channel.onEvent(() => Promise.resolve(), asIf)
      ),
      outcomeOf("seats", () => stack.onDemand("food", asIf)),
      outcomeOf("call", () => stack.blob.get("people/one", asIf)),
    ]);
    expect(outcomes).toEqual(
      [
        "decide",
        "available",
        "connectable",
        "throughOwnClient",
        "pinned",
        "release",
        "releaseListed",
        "everyAdapter",
        "seats",
        "call",
      ].map((entry) => `${entry}: refused`)
    );
    expect(ran).toBe(0);
    await composition.flushObservability();
    expect([ledger, decisions]).toEqual([[], []]);
  });
});

/** The held-read store on its own, with what it counts kept to look at. */
function counted() {
  let now = 1000;
  const points: {
    readonly name: string;
    readonly value: number;
    readonly labels: TelemetryFields;
  }[] = [];
  const research = createResearchShared(
    () => now,
    (name, value, labels) => {
      points.push({ name, value, labels });
    }
  );
  return {
    research,
    points,
    clock: () => now,
    later: (ms: number) => {
      now += ms;
    },
  };
}

describe("the counts", () => {
  const offered = { kind: "calendar_day", trigger: "offer", market: "us" };

  it("say how a person's read was served and what the read ahead it took saved them", async () => {
    const { research, points, clock, later } = counted();
    const base = { key: "base", ahead: "base", subject: person };
    await readThrough(
      research.calendar,
      base,
      clock,
      () => {
        later(20);
        return Promise.resolve([event("ahead")]);
      },
      { ahead: offered }
    );
    expect(points).toEqual([]);
    const taken = await readThrough(
      research.calendar,
      { ...base, key: "turn-1 base" },
      clock,
      () => Promise.reject(new Error("The kept read answers this.")),
      {}
    );
    countThrough(research, "calendar", "us", taken);
    expect(taken.value[0]?.summary).toBe("ahead");
    expect(points).toEqual([
      {
        name: "read.cache",
        value: 1,
        labels: { market: "us", kind: "calendar", outcome: "hit" },
      },
      {
        name: "speculation.outcome",
        value: 1,
        labels: { ...offered, outcome: "used_reuse" },
      },
      {
        name: "speculation.saved_ms",
        value: 20,
        labels: { market: "us", kind: "calendar_day", trigger: "offer" },
      },
    ]);
    // A read ahead of one kept already reads nothing, and says so.
    points.length = 0;
    const skipped = await readThrough(
      research.calendar,
      { ...base, key: "turn-1 base", ahead: "turn-1 base" },
      clock,
      () => Promise.reject(new Error("Nothing to read.")),
      { ahead: offered }
    );
    countSkipped(research, offered, skipped);
    expect(points).toEqual([
      {
        name: "speculation.outcome",
        value: 1,
        labels: { ...offered, outcome: "skipped" },
      },
    ]);
  });

  it("say what came of a read ahead nobody took and what a push dropped, and count no forget", async () => {
    const { research, points, clock, later } = counted();
    await readThrough(
      research.calendar,
      { key: "one", ahead: "one", subject: person },
      clock,
      () => Promise.resolve([event("one")]),
      { ahead: offered }
    );
    later(speculation.ttlMs.calendar);
    // The next read to be kept sweeps it, past its time.
    await readThrough(
      research.calendar,
      { key: "two", ahead: "two", subject: person },
      clock,
      () => Promise.resolve([event("two")]),
      { ahead: offered }
    );
    expect(points).toEqual([
      {
        name: "speculation.outcome",
        value: 1,
        labels: { ...offered, outcome: "expired" },
      },
    ]);
    points.length = 0;
    const noMail: MailSearchResult = Object.assign([], { more: false });
    await readThrough(
      research.mail,
      { key: "mail", ahead: "mail", subject: person },
      clock,
      () => Promise.resolve(noMail),
      {}
    );
    forgetHeldReads(research, person, "ping", ["mail"]);
    expect(points).toEqual([
      {
        name: "read.cache",
        value: 1,
        labels: { kind: "mail", outcome: "dropped", reason: "ping" },
      },
    ]);
    points.length = 0;
    // A forget is their own request, like a rights request: what it drops goes, and is no count.
    expect(research.calendar.cache.size).toBe(1);
    forgetHeldReads(research, person, "forget");
    expect(research.calendar.cache.size).toBe(0);
    expect(points).toEqual([]);
  });

  it("tell of a read ahead a write drops, and of none an erasure drops", async () => {
    const { research, points, clock } = counted();
    const readAheadOf = (key: string) =>
      readThrough(
        research.calendar,
        { key, ahead: key, subject: person, account: "acct-1" },
        clock,
        () => Promise.resolve([event(key)]),
        { ahead: offered }
      );
    await readAheadOf("one");
    // What a write through that account does to what is kept of it.
    research.calendar.cache.forgetAccount("acct-1");
    expect(points).toEqual([
      {
        name: "speculation.outcome",
        value: 1,
        labels: { ...offered, outcome: "dropped" },
      },
    ]);
    points.length = 0;
    await readAheadOf("two");
    forgetHeldReads(research, person, "erasure");
    expect(research.calendar.cache.size).toBe(0);
    expect(points).toEqual([]);
  });
});
