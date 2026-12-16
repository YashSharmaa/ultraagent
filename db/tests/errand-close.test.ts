/**
 * An errand closed on their word, and its escalation's and close-out's one send, on real SQL with
 * the real migrations (er-r56, plan rounds 5 and 6). After the close no watch of the errand's
 * thread is still running: the one tapped and its sibling end `done` in one step, their logs and
 * their question purged, their unsent lines dropped, and a watch in another thread untouched. A
 * second [Send it] on an escalation or a close-out finds the first holding it and sends nothing; an
 * escalation's [Send it] claims only the draft whose digest it names, where the proof holds on the
 * locked row, and its step joins `sent` only once its mail went, once per digest (esc, EX2, EX5).
 * A portal step lodged on their word joins `sent` once, and a second tap, under a digest of its
 * own, is kept out by the place check [I've lodged it] makes on the locked row (esc-windows, ESW6,
 * ESW21). An errand's answer filed on a trip keeps its three newest, and a trip look's copy of the
 * state never writes over one filed meanwhile. Made-up people and mailboxes.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EscalationBook } from "@core/control-plane/escalation";
import { lodgeablePlace } from "@core/monitors/resolution";
import { tripStateOf } from "@core/trips/model";
import { user } from "@db/schema/auth";
import { conversationMessages, conversations } from "@db/schema/messaging";
import { monitors } from "@db/schema/monitors";
import { trips } from "@db/schema/trips";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { ensureConversation } from "@db/services/messaging";
import {
  claimErrandCloseOut,
  claimErrandEscalation,
  closeErrandWatches,
  createMonitor,
  monitorById,
  lodgeErrandEscalation,
  setErrandEscalationDraft,
  settleErrandEscalation,
  showErrandCloseOut,
} from "@db/services/monitors";
import type { Monitor, NewMonitor } from "@db/services/monitors";
import { createTrip, fileTripAnswer, releaseTrip } from "@db/services/trips";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-25T03:00:00Z");
const scope = { userId: "someone", workspaceId: "w1" };
let conversationId = "";

function errandWatch(threadId: string, question?: string): NewMonitor {
  return {
    scope,
    market: "au",
    conversationChannel: "telegram",
    conversationId,
    label: "Replies: Connection at Delhi",
    target: {
      kind: "reply",
      from: "customer.relations@goindigo.in",
      threadId,
      mailbox: "google",
      chase: {
        at: now + 3 * 86_400_000,
        to: "customer.relations@goindigo.in",
        sentAt: now,
      },
      errand: {
        ours: [`<${threadId}@mail.gmail.com>`],
        parties: [
          { address: "customer.relations@goindigo.in", role: "to" },
          { address: "support@booking.com", role: "cc" },
        ],
        subject: "Connection at Delhi",
        sentAt: now,
        question,
      },
    },
    state: {
      reply: {
        since: now,
        seen: [],
        errand: {
          readings: {
            reading1: {
              at: now + 3_600_000,
              from: "customer.relations@goindigo.in",
              who: "IndiGo",
              proof: "thread",
              kind: "answer",
              sure: true,
              automatic: false,
              gist: "Bags go through to Sydney.",
              claim: "yes",
            },
          },
        },
      },
    },
    host: undefined,
    everyMinutes: 15,
    fasterAgreed: true,
    afterHit: "keep",
    offer: "none",
    id: randomUUID(),
    nextCheckAt: now,
    expiresAt: now + 30 * 86_400_000,
    now,
  };
}

async function made(input: NewMonitor) {
  const result = await createMonitor(database, input);
  if (result.outcome !== "created") throw new Error("expected a watch");
  return result.monitor;
}

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(trips);
  await database.delete(conversationMessages);
  await database.delete(monitors);
  await database.delete(conversations);
  await database.delete(workspaceMemberships);
  await database.delete(workspaces);
  await database.delete(user);
  await database
    .insert(user)
    .values({ id: "someone", name: "n", email: "someone@channel.invalid" });
  await database.insert(workspaces).values({ id: scope.workspaceId });
  await database.insert(workspaceMemberships).values({
    workspaceId: scope.workspaceId,
    userId: "someone",
    role: "owner",
  });
  conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: "8100",
    userId: "someone",
    market: "au",
  });
});

afterAll(async () => {
  await client.close();
});

describe("closing an errand on their word", () => {
  it("leaves no watch of its thread running: the one tapped and its sibling done, purged, and another thread's untouched", async () => {
    const tapped = await made(
      errandWatch("thread-a", "Do bags go through at Delhi?")
    );
    const sibling = await made(errandWatch("thread-a"));
    const elsewhere = await made(errandWatch("thread-b"));
    // An unsent line of the sibling's, which the close must drop.
    await database.insert(conversationMessages).values({
      conversationId,
      channel: "telegram",
      direction: "out",
      status: "deferred",
      body: "x",
      idempotencyKey: `proactive:errand-chase:${sibling.id}:1`,
    });
    // The close-out is worked out from the row as the close's own lock read it (er-esc, EG5).
    const seen: { readonly id: string; readonly status: string }[] = [];
    const closed = await closeErrandWatches(database, {
      scope,
      id: tapped.id,
      now: now + 7_200_000,
      closeOutOf: (locked) => {
        seen.push({ id: locked.id, status: locked.status });
        return {
          to: ["support@booking.com"],
          subject: "Re: Connection at Delhi",
          words: "Hello, this is now sorted.",
        };
      },
    });
    expect(seen).toEqual([{ id: tapped.id, status: "active" }]);
    expect(closed?.locked.id).toBe(tapped.id);
    expect(closed?.locked.status).toBe("active");
    expect(closed?.closed.id).toBe(tapped.id);
    expect(closed?.siblings.map(({ id }) => id)).toEqual([sibling.id]);
    const live = await database
      .select({ id: monitors.id })
      .from(monitors)
      .where(
        and(
          inArray(monitors.status, ["active", "paused", "waiting"]),
          inArray(monitors.id, [tapped.id, sibling.id])
        )
      );
    expect(live).toEqual([]);
    const after = await monitorById(database, tapped.id);
    expect(after?.status).toBe("done");
    expect(after?.state.reply?.errand).toBeUndefined();
    if (after?.target.kind !== "reply")
      throw new Error("expected a reply watch");
    expect(after.target.errand?.question).toBeUndefined();
    expect(after.target.closeOut?.to).toEqual(["support@booking.com"]);
    expect((await monitorById(database, elsewhere.id))?.status).toBe("active");
    const [line] = await database
      .select({ status: conversationMessages.status })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, conversationId));
    expect(line?.status).toBe("suppressed");
    // A second close finds nothing live.
    expect(
      await closeErrandWatches(database, {
        scope,
        id: tapped.id,
        now: now + 7_300_000,
      })
    ).toBeUndefined();
  });

  // Replaced (er-ship, EI2): this claimed the close-out with no text shown first. A [Send it] is now
  // bound to the text [Tell them it's sorted] showed, so the claim names it; the once-only claim and
  // the sent mark are asserted as before.
  it("sends its close-out once: a second [Send it] finds the first holding it", async () => {
    const tapped = await made(errandWatch("thread-a"));
    await closeErrandWatches(database, {
      scope,
      id: tapped.id,
      now,
      closeOutOf: () => ({
        to: ["support@booking.com"],
        subject: "Re: x",
        words: "Sorted.",
      }),
    });
    const shownAt = now + 500;
    await showErrandCloseOut(database, {
      scope,
      id: tapped.id,
      now: shownAt,
      claimMs: 90_000,
      body: "Sorted.",
    });
    const first = await claimErrandCloseOut(database, {
      scope,
      id: tapped.id,
      now: now + 1000,
      claimMs: 90_000,
      shownAt,
    });
    expect(first).toBeDefined();
    expect(
      await claimErrandCloseOut(database, {
        scope,
        id: tapped.id,
        now: now + 2000,
        claimMs: 90_000,
        shownAt,
      })
    ).toBeUndefined();
    await claimErrandCloseOut(database, {
      scope,
      id: tapped.id,
      now: now + 3000,
      claimMs: 90_000,
      shownAt,
      settle: { claimedAt: now + 1000, sent: true },
    });
    // Sent: never again, however long after, and never shown again.
    expect(
      await claimErrandCloseOut(database, {
        scope,
        id: tapped.id,
        now: now + 999_999,
        claimMs: 90_000,
        shownAt,
      })
    ).toBeUndefined();
    expect(
      await showErrandCloseOut(database, {
        scope,
        id: tapped.id,
        now: now + 999_999,
        claimMs: 90_000,
        body: "Sorted.",
      })
    ).toBeUndefined();
  });

  it("claims only the text it was shown under, and never replaces a text a [Send it] holds (er-ship, EI2)", async () => {
    const tapped = await made(errandWatch("thread-a"));
    await closeErrandWatches(database, {
      scope,
      id: tapped.id,
      now,
      closeOutOf: () => ({
        to: ["support@booking.com"],
        subject: "Re: x",
        words: "Sorted.",
      }),
    });
    // Nothing shown yet: no [Send it] can claim it.
    expect(
      await claimErrandCloseOut(database, {
        scope,
        id: tapped.id,
        now: now + 100,
        claimMs: 90_000,
        shownAt: now,
      })
    ).toBeUndefined();
    const shown = await showErrandCloseOut(database, {
      scope,
      id: tapped.id,
      now: now + 500,
      claimMs: 90_000,
      body: "Introduction.\n\nSorted.",
    });
    if (shown?.target.kind !== "reply")
      throw new Error("expected a reply watch");
    expect(shown.target.closeOut?.shown).toEqual({
      body: "Introduction.\n\nSorted.",
      at: now + 500,
    });
    // A [Send it] from an earlier showing names another time: refused.
    expect(
      await claimErrandCloseOut(database, {
        scope,
        id: tapped.id,
        now: now + 1000,
        claimMs: 90_000,
        shownAt: now + 400,
      })
    ).toBeUndefined();
    expect(
      await claimErrandCloseOut(database, {
        scope,
        id: tapped.id,
        now: now + 1000,
        claimMs: 90_000,
        shownAt: now + 500,
      })
    ).toBeDefined();
    // While that [Send it] holds it, showing again replaces nothing.
    expect(
      await showErrandCloseOut(database, {
        scope,
        id: tapped.id,
        now: now + 2000,
        claimMs: 90_000,
        body: "Other.",
      })
    ).toBeUndefined();
    const after = await monitorById(database, tapped.id);
    if (after?.target.kind !== "reply")
      throw new Error("expected a reply watch");
    expect(after.target.closeOut?.shown?.body).toBe("Introduction.\n\nSorted.");
  });
});

// Replaced (esc, EX2, EX5): these held `climbed`, written at the draft with no send time, and a
// claim by `draftedAt`. A watch's place on the ladder is now the steps whose mail went, appended by
// the settle of a send that went, once per digest, and a [Send it] claims only the draft whose
// digest it names and only where the proof, read on the locked row, still holds for it.
/** A mail step of IndiGo's ladder, drafted for the window anchored at `anchor`. */
function step(digest: string, anchor = now) {
  return {
    rung: "nodal_officer",
    anchor,
    to: "nodalofficer@goindigo.in",
    subject: "Re: Connection at Delhi",
    words: "Hello, I'm raising this with you as the next step.",
    body: "Hello, this is an AI assistant writing on behalf of Dhruv.\n\nHello, I'm raising this with you as the next step.",
    threadId: "thread-a",
    inReplyTo: "<thread-a@mail.gmail.com>",
    digest,
  };
}

const earned = () => true;

/** The escalation record a watch holds now, as stored. */
async function escalationOf(id: string) {
  const row = await monitorById(database, id);
  if (row?.target.kind !== "reply") throw new Error("expected a reply watch");
  return row.target.escalation;
}

describe("a portal step lodged on their word (esc-windows, ESW6)", () => {
  it("joins `sent` with when, once per digest, only where the errand still stands at that step", async () => {
    const watch = await made(errandWatch("thread-a"));
    const lodged = {
      rung: "national_consumer_helpline",
      at: now + 1000,
      digest: "cccccccccccccccc",
    };
    // The place has moved under the lock: nothing kept.
    expect(
      await lodgeErrandEscalation(database, {
        scope,
        id: watch.id,
        now: now + 1000,
        lodged,
        holds: () => false,
      })
    ).toBeUndefined();
    expect(await escalationOf(watch.id)).toBeUndefined();
    await lodgeErrandEscalation(database, {
      scope,
      id: watch.id,
      now: now + 1000,
      lodged,
      holds: earned,
    });
    expect((await escalationOf(watch.id))?.sent).toEqual([lodged]);
    // The same tap again climbs nothing.
    expect(
      await lodgeErrandEscalation(database, {
        scope,
        id: watch.id,
        now: now + 2000,
        lodged,
        holds: earned,
      })
    ).toBeUndefined();
    expect((await escalationOf(watch.id))?.sent).toEqual([lodged]);
    // Someone else's watch, or one that is over, takes nothing.
    expect(
      await lodgeErrandEscalation(database, {
        scope: { userId: "someone-else", workspaceId: "w2" },
        id: watch.id,
        now: now + 3000,
        lodged: { ...lodged, digest: "dddddddddddddddd" },
        holds: earned,
      })
    ).toBeUndefined();
  });

  // The cold check of esc-windows (ESW21): the test above replays one digest, which the digest check
  // alone stops. A second tap on the same card is a lodging of its own, at its own time and so under
  // a digest of its own, and only the place check on the locked row keeps it out: the one
  // [I've lodged it] makes (`lodgeablePlace`), on Booking.com's ladder in India as config holds it.
  it("keeps a second tap, under a digest of its own, out by the place check on the locked row", async () => {
    const watch = await made(helplineWatch("thread-b"));
    const first = {
      rung: "national_consumer_helpline",
      at: now + 1000,
      digest: "1111111111111111",
    };
    const second = { ...first, at: now + 60_000, digest: "2222222222222222" };
    const helpline = standsAt(0, "national_consumer_helpline");
    expect(
      await lodgeErrandEscalation(database, {
        scope,
        id: watch.id,
        now: first.at,
        lodged: first,
        holds: helpline,
      })
    ).toBeDefined();
    // The errand now stands at e-Jagriti, the person's own choice: the second tap keeps nothing.
    expect(
      await lodgeErrandEscalation(database, {
        scope,
        id: watch.id,
        now: second.at,
        lodged: second,
        holds: helpline,
      })
    ).toBeUndefined();
    expect((await escalationOf(watch.id))?.sent).toEqual([first]);
    // Nor does a tap naming the step after it, which is no portal step to lodge.
    expect(
      await lodgeErrandEscalation(database, {
        scope,
        id: watch.id,
        now: second.at,
        lodged: { ...second, rung: "e_jagriti" },
        holds: standsAt(1, "e_jagriti"),
      })
    ).toBeUndefined();
    // The digest is not what stops it: with no place check, the same two taps would both climb.
    const other = await made(helplineWatch("thread-c"));
    await lodgeErrandEscalation(database, {
      scope,
      id: other.id,
      now: first.at,
      lodged: first,
      holds: earned,
    });
    await lodgeErrandEscalation(database, {
      scope,
      id: other.id,
      now: second.at,
      lodged: second,
      holds: earned,
    });
    expect((await escalationOf(other.id))?.sent).toEqual([first, second]);
  });
});

/** An Indian Booking.com errand, whose first step is the Helpline's portal (ESW5, ESW6). */
function helplineWatch(threadId: string): NewMonitor {
  const watch = errandWatch(threadId);
  if (watch.target.kind !== "reply" || watch.target.errand === undefined) {
    throw new Error("expected an errand watch");
  }
  return {
    ...watch,
    market: "in",
    target: {
      ...watch.target,
      from: "support@booking.com",
      errand: {
        ...watch.target.errand,
        parties: [{ address: "support@booking.com", role: "to" }],
      },
    },
  };
}

/**
 * Booking.com's ladder in India as config holds it (`config/trips.ts`, which the db layer does not
 * import): the Helpline's portal, then e-Jagriti on the person's own choice (ESW5, ESW7).
 */
const helplineBook: EscalationBook = {
  organisations: [
    {
      id: "booking_com",
      name: "Booking.com",
      sector: "booking_site",
      market: "in",
      domains: ["booking.com"],
      contactsPage: "https://www.booking.com/customer-service.html",
    },
  ],
  ladders: [
    {
      sector: "booking_site",
      market: "in",
      rungs: [
        {
          id: "national_consumer_helpline",
          kind: "portal",
          who: "the National Consumer Helpline (1915)",
          url: "https://consumerhelpline.gov.in/",
          source: "https://consumerhelpline.gov.in/",
          after: {
            days: 7,
            count: "calendar",
            basis: "pacing",
            decision: "ESW3",
            source: "https://consumerhelpline.gov.in/public/about",
          },
        },
        {
          id: "e_jagriti",
          kind: "portal",
          who: "e-Jagriti, the consumer commissions' filing portal",
          url: "https://e-jagriti.gov.in/",
          source: "https://www.pib.gov.in/PressReleasePage.aspx?PRID=2269994",
          choice: true,
        },
      ],
    },
  ],
  governs: [],
  workingDays: { holidays: [], regions: [] },
};

/** The place check [I've lodged it] makes on the locked row: the errand still stands at that step. */
function standsAt(place: number, rung: string) {
  return (locked: Monitor) =>
    locked.target.kind === "reply" &&
    locked.target.errand !== undefined &&
    lodgeablePlace(
      {
        status: locked.status,
        target: { ...locked.target, errand: locked.target.errand },
        market: locked.market,
      },
      helplineBook,
      place
    )?.rung.id === rung;
}

describe("an escalation's one send (er-r56; esc, EX2, EX5)", () => {
  it("claims only the draft whose digest it names, once: a second [Send it] finds the first holding it", async () => {
    const watch = await made(errandWatch("thread-a"));
    const drafted = await setErrandEscalationDraft(database, {
      scope,
      id: watch.id,
      now: now + 1000,
      draft: step("aaaaaaaaaaaaaaaa"),
      holds: earned,
    });
    if (drafted?.target.kind !== "reply")
      throw new Error("expected a reply watch");
    // Drafted is not sent: the ladder's place is untouched.
    expect(drafted.target.escalation?.sent).toEqual([]);
    expect(drafted.target.escalation?.draft?.digest).toBe("aaaaaaaaaaaaaaaa");
    // A [Send it] naming another digest claims nothing.
    expect(
      await claimErrandEscalation(database, {
        scope,
        id: watch.id,
        digest: "bbbbbbbbbbbbbbbb",
        now: now + 2000,
        claimMs: 90_000,
        holds: earned,
      })
    ).toBeUndefined();
    const first = await claimErrandEscalation(database, {
      scope,
      id: watch.id,
      digest: "aaaaaaaaaaaaaaaa",
      now: now + 2000,
      claimMs: 90_000,
      holds: earned,
    });
    expect(first).toBeDefined();
    expect(
      await claimErrandEscalation(database, {
        scope,
        id: watch.id,
        digest: "aaaaaaaaaaaaaaaa",
        now: now + 3000,
        claimMs: 90_000,
        holds: earned,
      })
    ).toBeUndefined();
  });

  it("claims nothing and keeps no draft where the proof, read on the locked row, no longer holds", async () => {
    const watch = await made(errandWatch("thread-a"));
    const seen: string[] = [];
    const notNow = (locked: { readonly id: string }) => {
      seen.push(locked.id);
      return false;
    };
    expect(
      await setErrandEscalationDraft(database, {
        scope,
        id: watch.id,
        now: now + 1000,
        draft: step("aaaaaaaaaaaaaaaa"),
        holds: notNow,
      })
    ).toBeUndefined();
    expect(await escalationOf(watch.id)).toBeUndefined();
    await setErrandEscalationDraft(database, {
      scope,
      id: watch.id,
      now: now + 1000,
      draft: step("aaaaaaaaaaaaaaaa"),
      holds: earned,
    });
    expect(
      await claimErrandEscalation(database, {
        scope,
        id: watch.id,
        digest: "aaaaaaaaaaaaaaaa",
        now: now + 2000,
        claimMs: 90_000,
        holds: notNow,
      })
    ).toBeUndefined();
    expect((await escalationOf(watch.id))?.draft?.claimAt).toBeUndefined();
    // The proof is asked of the row as each write locked it.
    expect(seen).toEqual([watch.id, watch.id]);
  });

  it("joins `sent` only on the settle of a mail that went, once per digest, and a newer draft makes an older [Send it] out of date", async () => {
    const watch = await made(errandWatch("thread-a"));
    await setErrandEscalationDraft(database, {
      scope,
      id: watch.id,
      now: now + 1000,
      draft: step("aaaaaaaaaaaaaaaa"),
      holds: earned,
    });
    await claimErrandEscalation(database, {
      scope,
      id: watch.id,
      digest: "aaaaaaaaaaaaaaaa",
      now: now + 2000,
      claimMs: 90_000,
      holds: earned,
    });
    // Taken back: the hold is let go, the draft stays to tap again, and nothing joins `sent`.
    await settleErrandEscalation(database, {
      id: watch.id,
      digest: "aaaaaaaaaaaaaaaa",
      claimedAt: now + 2000,
      now: now + 2500,
    });
    const taken = await escalationOf(watch.id);
    expect(taken?.sent).toEqual([]);
    expect(taken?.draft?.claimAt).toBeUndefined();
    // A newer draft replaces it: the older digest claims nothing.
    await setErrandEscalationDraft(database, {
      scope,
      id: watch.id,
      now: now + 3000,
      draft: step("cccccccccccccccc"),
      holds: earned,
    });
    expect(
      await claimErrandEscalation(database, {
        scope,
        id: watch.id,
        digest: "aaaaaaaaaaaaaaaa",
        now: now + 4000,
        claimMs: 90_000,
        holds: earned,
      })
    ).toBeUndefined();
    expect((await escalationOf(watch.id))?.draft?.claimAt).toBeUndefined();
    await claimErrandEscalation(database, {
      scope,
      id: watch.id,
      digest: "cccccccccccccccc",
      now: now + 4000,
      claimMs: 90_000,
      holds: earned,
    });
    // It went: the step joins `sent` with when it went, and a settle tried again adds nothing.
    for (const attempt of [now + 5000, now + 5001]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The one settle, then its retry.
      await settleErrandEscalation(database, {
        id: watch.id,
        digest: "cccccccccccccccc",
        claimedAt: now + 4000,
        sent: { rung: "nodal_officer", at: now + 5000 },
        now: attempt,
      });
    }
    const went = await escalationOf(watch.id);
    expect(went?.sent).toEqual([
      { rung: "nodal_officer", at: now + 5000, digest: "cccccccccccccccc" },
    ]);
    expect(went?.draft).toBeUndefined();
    // Its [Send it] tapped again claims nothing: that mail went.
    expect(
      await claimErrandEscalation(database, {
        scope,
        id: watch.id,
        digest: "cccccccccccccccc",
        now: now + 200_000,
        claimMs: 90_000,
        holds: earned,
      })
    ).toBeUndefined();
  });

  it("drafts nothing once the watch is over (EH5), and an earlier build's record reads as unreadable, never as a place on the ladder", async () => {
    const watch = await made(errandWatch("thread-a"));
    await closeErrandWatches(database, {
      scope,
      id: watch.id,
      now: now + 3000,
    });
    expect(
      await setErrandEscalationDraft(database, {
        scope,
        id: watch.id,
        now: now + 4000,
        draft: step("aaaaaaaaaaaaaaaa"),
        holds: earned,
      })
    ).toBeUndefined();
    // A record in the old shape (`climbed` written at the draft), stored by hand as no build of
    // this does: it reads, and nothing more is drafted on it.
    const old = await made(errandWatch("thread-b"));
    await database
      .update(monitors)
      .set({
        target: sql`jsonb_set(${monitors.target}, '{escalation}', ${JSON.stringify(
          {
            climbed: ["nodal_officer"],
            rung: "nodal_officer",
            to: "nodalofficer@goindigo.in",
            page: "https://www.goindigo.in/contact-us/feedback.html",
            subject: "Re: Connection at Delhi",
            words: "Hello",
            draftedAt: now,
          }
        )}::jsonb)`,
      })
      .where(eq(monitors.id, old.id));
    expect(await escalationOf(old.id)).toEqual({
      sent: [],
      unreadable: true,
    });
    expect(
      await setErrandEscalationDraft(database, {
        scope,
        id: old.id,
        now: now + 4000,
        draft: step("aaaaaaaaaaaaaaaa"),
        holds: earned,
      })
    ).toBeUndefined();
  });
});

describe("an errand's answer filed on its trip (er-r56)", () => {
  async function aTrip() {
    const { trip } = await createTrip(database, {
      conversationId,
      userId: "someone",
      market: "au",
      channel: "telegram",
      subjectHash: "subject-1",
      status: "active",
      source: "forward",
      sourceKey: "legs:6E1001",
      title: "Sydney",
      legs: [],
      zone: "Asia/Kolkata",
      startsAt: now + 7 * 86_400_000,
      endsAt: now + 8 * 86_400_000,
      state: tripStateOf({}),
      nextCheckAt: now,
      now,
    });
    return trip;
  }

  async function answersOf(id: string) {
    const [row] = await database
      .select({ state: trips.state })
      .from(trips)
      .where(eq(trips.id, id));
    return tripStateOf(row?.state).answers.map(({ said }) => said);
  }

  it("keeps its three newest, newest last", async () => {
    const trip = await aTrip();
    /* oxlint-disable eslint/no-await-in-loop -- In order, one after another. */
    for (const [index, said] of ["one", "two", "three", "four"].entries()) {
      expect(
        await fileTripAnswer(database, { id: trip.id, said, at: now + index })
      ).toBe(true);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(await answersOf(trip.id)).toEqual(["two", "three", "four"]);
  });

  it("is never written over by a trip look's copy of the state taken before it was filed", async () => {
    const trip = await aTrip();
    const copy = tripStateOf(trip.state);
    await fileTripAnswer(database, { id: trip.id, said: "filed", at: now });
    await releaseTrip(database, {
      id: trip.id,
      state: copy,
      nextCheckAt: now + 3_600_000,
      now: now + 1000,
    });
    expect(await answersOf(trip.id)).toEqual(["filed"]);
  });
});
