import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import {
  auditEndsAt,
  floorInForce,
  heldUntil,
  retentionSchedule,
  tracesKeptDays,
} from "@core/rights/retention";

const dayMs = 24 * 60 * 60 * 1000;
const market = (id: string) => {
  const entry = Object.entries(controlPlane.markets).find(
    ([name]) => name === id
  )?.[1];
  if (!entry) throw new Error(`No market ${id}`);
  return entry;
};
const before = Date.parse("2027-05-12T12:00:00Z");
const after = Date.parse("2027-05-13T12:00:00Z");

describe("the defaults in section 14", () => {
  it("are what an ordinary market runs on", () => {
    const { retention } = market("us");
    expect(retention.messagesDays).toBe(90);
    expect(retention.tracesDays).toBe(35);
    expect(retention.infrastructureLogsDays).toBe(180);
    expect(retention.auditMonths).toEqual([13, 24, 60]);
    expect(retention.attachmentHours).toBe(24);
    expect(retention.screenshotDays).toBe(7);
  });

  it("list every class, with who enforces it and why", () => {
    const rows = retentionSchedule(market("us"));
    expect(rows.map((row) => row.class)).toEqual([
      "messages",
      "session_runs",
      "memory",
      "reminders",
      "account",
      "group_context",
      "group_errands",
      "filed_mail",
      "attachments",
      "code_files",
      "screenshots",
      "traces",
      "infrastructure_logs",
      "audit",
      "consent",
      "cost",
      "usage_counts",
      "policy_decisions",
      "rights_requests",
      "backups",
      // The stores it used to leave out, each from the value its code reads (PT8, PT13).
      "form_details",
      "made_files",
      "work_desk",
      "live_location",
      "kept_sign_ins",
      "vault",
      "export_links",
      "receipts",
      // Each assistant address ever given out, kept for good as a keyed check (AMH8).
      "retired_mail_addresses",
    ]);
    expect(rows.filter((row) => !row.basis || !row.kept)).toEqual([]);
  });

  it("says files kept for code are kept their own days, longer than an attachment's hours (HX14, HX61)", () => {
    const row = retentionSchedule(market("us")).find(
      (each) => each.class === "code_files"
    );
    expect(row?.kept).toContain("Only where code jobs are on.");
    expect(row?.kept).toContain("for 7 days after it arrived");
    expect(row?.kept).toContain("for 7 days after its last use");
    expect(row?.onErasure).toBe("purged_at_once");
  });

  it("says a reply's words are kept only until they reach the chat, two days at most (C3A3, R2; PP)", () => {
    const row = retentionSchedule(market("us")).find(
      (each) => each.class === "filed_mail"
    );
    // The same words the agent's mail address uses on the record (`ports.agent-mail.sees`), read
    // against `markFiledNotified` and the sweep's 2-day `stripUntoldReplyWords`.
    expect(row?.kept).toContain(
      "From a reply to mail it sent for you, who replied and the subject are kept for 90 days, and what they wrote only until it has been passed on to you in the chat, at most two days."
    );
    expect(row?.kept).not.toMatch(/wrote back to mail it sent for you, for/u);
  });
});

describe("India's rule, where the seed sets it", () => {
  const { retention } = market("in");

  it("binds nothing before the day it starts", () => {
    expect(floorInForce(retention, "messages", before)).toBeUndefined();
    expect(floorInForce(retention, "traces", before)).toBeUndefined();
    expect(tracesKeptDays(retention, before)).toBe(retention.tracesDays);
  });

  it("binds messages, traces, logs and the ledger from that day", () => {
    expect(
      (["messages", "traces", "infrastructure_logs", "audit"] as const).map(
        (held) => floorInForce(retention, held, after)?.days
      )
    ).toEqual([365, 365, 365, 365]);
    expect(tracesKeptDays(retention, after)).toBe(365);
  });

  it("runs from when something was processed, not from when anyone asks", () => {
    const floor = floorInForce(retention, "messages", after);
    if (!floor) throw new Error("No floor.");
    const processed = after - 300 * dayMs;
    expect(heldUntil(floor, processed)).toBe(processed + 365 * dayMs);
  });

  it("keeps live messages to 90 days with what must stay in a separate store", () => {
    expect(retention.messagesDays).toBe(90);
    const [messages] = retentionSchedule(market("in"));
    expect(messages?.onErasure).toBe("held_to_floor");
  });

  it("gives every floor its source and its basis", () => {
    for (const floor of retention.floors) {
      expect(floor.obligation).toMatch(/^in-/u);
      expect(floor.basis.length).toBeGreaterThan(0);
    }
  });
});

describe("Brazil's six months", () => {
  const { retention } = market("br");

  it("holds logs past a count of 180 days, because 6 calendar months can exceed it", () => {
    expect(retention.infrastructureLogsDays).toBeGreaterThanOrEqual(184);
    expect(floorInForce(retention, "infrastructure_logs", after)?.days).toBe(
      184
    );
  });

  it("holds traces just as long, and says which rule asks for it", () => {
    expect(tracesKeptDays(retention, after)).toBe(184);
    expect(floorInForce(retention, "traces", after)?.obligation).toMatch(
      /^br-/u
    );
  });

  it("does not touch messages or a deletion's reach over them", () => {
    expect(floorInForce(retention, "messages", after)).toBeUndefined();
    const [messages] = retentionSchedule(market("br"));
    expect(messages?.onErasure).toBe("purged_at_once");
  });
});

describe("how long a ledger row stays", () => {
  const tierEnd = after + 1825 * dayMs;

  it("is its tier, where no floor speaks to it", () => {
    expect(auditEndsAt(market("us").retention, after, tierEnd)).toBe(tierEnd);
    expect(auditEndsAt(undefined, after, tierEnd)).toBe(tierEnd);
  });

  it("is capped by a floor that research reads as a ceiling too, once it is in force", () => {
    const { retention } = market("in");
    expect(auditEndsAt(retention, before, tierEnd)).toBe(tierEnd);
    expect(new Date(auditEndsAt(retention, after, tierEnd)).toISOString()).toBe(
      "2028-05-13T12:00:00.000Z"
    );
  });

  it("does not lengthen a shorter tier", () => {
    const { retention } = market("in");
    const shortEnd = after + 30 * dayMs;
    expect(auditEndsAt(retention, after, shortEnd)).toBe(shortEnd);
  });
});

describe("New York's age floor", () => {
  it("is five years, and only for the age record", () => {
    const { retention } = market("us-ny");
    expect(floorInForce(retention, "age", after)?.days).toBe(1826);
    expect(floorInForce(retention, "messages", after)).toBeUndefined();
  });
});

describe("a reply a process died sending, past the schedule (DL-1)", () => {
  it("is kept while it reads sending, and taken by the sweep once it is settled failed", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const { eq } = await import("drizzle-orm");
    const { applyTreeSchema } = await import("../helpers/living-world");
    const { conversationMessages } = await import("@db/schema/messaging");
    const messaging = await import("@db/services/messaging");
    const { purgeMessagesBatch } = await import("@db/services/retention");
    const client = new PGlite();
    const database = drizzle(client);
    try {
      await applyTreeSchema(client, database);
      const { identity } = await messaging.provisionChannelIdentity(database, {
        channel: "telegram",
        externalId: "61001",
        market: "us",
        method: "channel_sender",
        syntheticEmail: "kept-61001@channel.invalid",
      });
      const conversationId = await messaging.ensureConversation(database, {
        channel: "telegram",
        providerConversationId: "61001",
        userId: identity.userId,
        market: "us",
      });
      const id =
        (await messaging.reserveOutboundMessage(database, {
          conversationId,
          channel: "telegram",
          idempotencyKey: "old-turn:reply:run_4.0",
          turnKey: "old-turn",
          body: "words that never left",
        })) ?? 0n;
      const old = new Date(Date.now() - 120 * dayMs);
      await database
        .update(conversationMessages)
        .set({ createdAt: old })
        .where(eq(conversationMessages.id, id));
      const purge = () =>
        purgeMessagesBatch(database, {
          market: "us",
          before: new Date(Date.now() - 90 * dayMs),
          floor: undefined,
          keyring: undefined,
          heldUsers: [],
          now: new Date(),
          limit: 10,
        });
      expect((await purge()).taken).toBe(0);
      expect(
        await messaging.settleStuckReply(database, {
          id,
          reservedBefore: new Date(Date.now() - 2 * 60_000),
        })
      ).toBe(true);
      expect((await purge()).taken).toBe(1);
      expect(
        await database
          .select()
          .from(conversationMessages)
          .where(eq(conversationMessages.id, id))
      ).toEqual([]);
    } finally {
      await client.close();
    }
    // Its own database, built in the test: about 2 s alone, and past 5 s under a whole test run
    // (the beta two gate's third check), as every test here that builds one allows for.
  }, 60_000);
});
