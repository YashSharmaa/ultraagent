/**
 * The cold check of ONP9 to ONP11 (an outside review, 2026-12-08, part C findings 3 and 5): a
 * restaurant partner's booking interface behind the reservations port, which the booking desk
 * drives itself, made, moved and called off a table outside the marks, so an answer cut off after
 * the server acted escaped the desk as a raw error and read as "not done yet, try again" (LAH3);
 * and a refusal after a request that went, such as a delete whose answer was lost and whose retry
 * found nothing (a 404), said nothing was done (LAH5). Each through the real adapter, made as the
 * composition makes it (`notedFetch` for its way out, `actingMarked` around it), the real booking
 * desk and `failureKindOf`; and a WhatsApp message whose answer was lost after it left (LAH1).
 * Made-up places, people and ids; nothing leaves the process.
 */
import { describe, expect, it } from "vitest";
import { createReserveWithGooglePort } from "@adapters/reservations/reserve-with-google/port";
import { fakeBookingServer } from "@adapters/reservations/reserve-with-google/tests/fake";
import {
  ctl as euCtl,
  germanId,
  portOn,
  threadWith,
} from "@adapters/channel/whatsapp-cloud/tests/harness";
import { googleTasksDefinition } from "@adapters/tasks/google-tasks/definition";
import { mailGoogleDefinition } from "@adapters/mail/google-mail/definition";
import { outlookMailDefinition } from "@adapters/mail/outlook-mail/definition";
import { actingMarked, notedFetch } from "@compose/acting-calls";
import { vendorCalls } from "@config/settings";
import { BookingDesk } from "@core/bookings/desk";
import type { BookingYes } from "@core/bookings/desk";
import { MemoryBookingLedger } from "@core/bookings/ledger";
import type { BookingAsk } from "@core/bookings/model";
import { routesFor } from "@core/bookings/routes";
import type { Ctl } from "@core/ports/common";
import { failureKindOf } from "@agent/lib/registry/failure-kinds";

const ctl = (): Ctl => ({ market: "us", signal: new AbortController().signal });
const now = Date.parse("2026-11-14T10:00:00Z");
const guest = {
  givenName: "Standin",
  familyName: "Placeholder",
  email: "stand-in@example.com",
};

/** Every half hour from 17:00 to 22:30 in New York on 2026-11-20 (UTC-5), in epoch seconds, by UTC day. */
const openStarts = (day: string) =>
  day === "2026-11-20" || day === "2026-11-21"
    ? Array.from(
        { length: 12 },
        (_, index) =>
          Date.UTC(
            2026,
            10,
            20,
            22 + Math.floor(index / 2),
            index % 2 === 0 ? 0 : 30
          ) / 1000
      )
    : [];

/** How the server's answer to the next request of a kind is lost, after it acted on it. */
type Cut = "mid-body" | "503" | "timeout";

/**
 * The made-up booking server, with the answer to each request whose path is in `cuts` lost after
 * the server acted on it: cut off mid-body at 200, a 503, or never answered.
 */
function harness(faults: readonly string[] = []) {
  const server = fakeBookingServer({ openStarts, faults: new Set(faults) });
  /** By path, the losses still to come, one for each next request. */
  const cuts = new Map<string, Cut[]>();
  const way: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    const answer = await server.fetch(request);
    const cut = cuts.get(path)?.shift();
    if (cut === undefined) return answer;
    if (cut === "503") return new Response(null, { status: 503 });
    if (cut === "timeout") throw new DOMException("timed out", "TimeoutError");
    const text = await answer.text();
    return new Response(text.slice(0, Math.floor(text.length / 2)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const made = actingMarked(
    "reservations",
    createReserveWithGooglePort({
      env: {
        BOOKING_SERVER_URL: "https://booking.provider.example",
        BOOKING_SERVER_USER: "fake-user",
        BOOKING_SERVER_PASSWORD: "fake-password",
      },
      fetch: notedFetch(way),
      routeFor: () => ({ model: "none" }),
      now: () => now,
    })
  );
  const { partner } = made;
  if (partner === undefined) throw new Error("No partner.");
  let serial = 0;
  const desk = new BookingDesk({
    ledger: new MemoryBookingLedger(),
    now: () => now,
    newId: () => `bk${String((serial += 1))}`,
    reminders: () => Promise.resolve(),
    partners: [partner],
    agentName: "Agent",
    currency: "USD",
  });
  const ask: BookingAsk = {
    vertical: "table",
    venue: {
      name: "Lupa Osteria",
      partnerVenueId: "merchant-1/dining",
      timeZone: "America/New_York",
    },
    at: "2026-11-20T19:30",
    partySize: 2,
  };
  const routes = routesFor(ask.venue, {
    partners: [{ port: partner, venueId: "merchant-1/dining" }],
    profile: undefined,
    siteAllowed: false,
    callsOn: false,
    onlineBooking: true,
    country: "US",
  });
  let yeses = 0;
  const yes = (over: Partial<BookingYes> = {}): BookingYes => ({
    action: "book",
    venueName: ask.venue.name,
    at: ask.at,
    partySize: 2,
    approvalId: `y${String((yeses += 1))}`,
    ...over,
  });
  const book = () =>
    desk.book({ ownerRef: "p1", ask, yes: yes(), guest, routes, ctl: ctl() });
  return { server, cuts, partner, desk, book, yes };
}

const cuts: readonly Cut[] = ["mid-body", "503", "timeout"];

describe("a table booked, moved or called off whose answer was lost (LAH3)", () => {
  for (const cut of cuts) {
    it(`a booking whose answer was ${cut} is found by the desk's one retry under its token`, async () => {
      const run = harness();
      run.cuts.set("/v3/CreateBooking/", [cut]);
      const result = await run.book();
      expect(result.kind).toBe("booked");
      expect(run.server.bookings).toHaveLength(1);
    });

    it(`a booking whose answer was ${cut} on both tries is unclear on the ledger, booked once`, async () => {
      const run = harness();
      run.cuts.set("/v3/CreateBooking/", [cut, cut]);
      const result = await run.book();
      expect(result.kind).toBe("unclear");
      expect(run.server.bookings).toHaveLength(1);
    });

    it(`a move whose answer was ${cut} is unclear, never 'try again'`, async () => {
      const run = harness();
      const booked = await run.book();
      if (booked.kind !== "booked") throw new Error(JSON.stringify(booked));
      run.cuts.set("/v3/UpdateBooking/", [cut]);
      const moved = await run.desk.change({
        record: booked.record,
        to: { at: "2026-11-20T20:00", partySize: 2 },
        yes: run.yes({
          action: "change",
          bookingId: booked.record.id,
          at: "2026-11-20T20:00",
        }),
        guest,
        ctl: ctl(),
      });
      expect(moved.kind).toBe("unclear");
      // The server moved it once; nothing asked it again.
      expect(run.server.bookings).toHaveLength(1);
    });

    it(`a cancel whose answer was ${cut} is read back from the server's own record`, async () => {
      const run = harness();
      const booked = await run.book();
      if (booked.kind !== "booked") throw new Error(JSON.stringify(booked));
      run.cuts.set("/v3/UpdateBooking/", [cut]);
      const cancelled = await run.desk.cancel({
        record: booked.record,
        yes: run.yes({
          action: "cancel",
          bookingId: booked.record.id,
          at: booked.record.at,
        }),
        guest,
        ctl: ctl(),
      });
      expect(cancelled.kind).toBe("cancelled");
      expect(run.server.bookings[0]?.status).toBe("CANCELED");
    });

    it(`the partner's own move whose answer was ${cut} reads as may-have-gone to the model`, async () => {
      const run = harness();
      const booked = await run.book();
      if (booked.kind !== "booked") throw new Error(JSON.stringify(booked));
      run.cuts.set("/v3/UpdateBooking/", [cut]);
      const failed = await run.partner
        .change(
          {
            booking: {
              bookingId: booked.record.externalId ?? "",
              confirmationCode: booked.record.externalId ?? "",
              venueId: "merchant-1/dining",
              at: booked.record.at,
              partySize: 2,
              status: "confirmed",
              policy: {},
            },
            to: {
              venueId: "merchant-1/dining",
              at: "2026-11-20T20:00",
              partySize: 2,
              timeZone: "America/New_York",
              policy: {},
            },
            idempotencyKey: "lah3-move",
          },
          ctl()
        )
        .catch((cause: unknown) => cause);
      expect(failureKindOf(failed)).toBe("maybe_done");
    });
  }

  it("a partner's refusal in a 200 answer keeps its meaning: no table, and never asked again", async () => {
    // The slot is taken between the look and the booking: the server says so at 200.
    const run = harness(["taken_after_lock"]);
    const result = await run.book();
    expect(result.kind).toBe("not_done");
    expect(run.server.bookings).toHaveLength(0);
  });
});

const access = { accessToken: "ya29.fake" };

/** The real Google Tasks adapter, made as the composition makes it, its answers in turn. */
function tasks(answers: readonly (() => Promise<Response>)[]) {
  let at = 0;
  const way: typeof fetch = () => {
    const next = answers[Math.min(at, answers.length - 1)];
    at += 1;
    return next ? next() : Promise.reject(new TypeError("none"));
  };
  return actingMarked(
    "tasks",
    googleTasksDefinition.create({
      env: {},
      now: () => Date.now(),
      routeFor: () => ({ model: "none" }),
      fetch: notedFetch(way),
      // Two tries, at once: the retry `safe` makes after a lost answer.
      vendorCalls: {
        ...vendorCalls,
        attempts: 2,
        firstWaitMs: 1,
        longestWaitMs: 1,
      },
    })
  );
}

const notThere = () =>
  Promise.resolve(
    Response.json(
      { error: { code: 404, status: "NOT_FOUND" } },
      { status: 404 }
    )
  );

describe("a refusal after a request that went never says nothing was done (LAH5)", () => {
  it.each([
    ["rejected", () => Promise.reject(new TypeError("fetch failed"))],
    [
      "answered 503",
      () => Promise.resolve(new Response(null, { status: 503 })),
    ],
  ])(
    "a delete that went, was %s and was tried again into a 404 may have gone",
    async (_how, lost) => {
      const failed = await tasks([lost, notThere])
        .remove({ access, listId: undefined, taskId: "t1" }, ctl())
        .catch((cause: unknown) => cause);
      expect(failureKindOf(failed)).toBe("maybe_done");
    }
  );

  it("a delete refused at once keeps its meaning: it is not there", async () => {
    const failed = await tasks([notThere])
      .remove({ access, listId: undefined, taskId: "t1" }, ctl())
      .catch((cause: unknown) => cause);
    expect(failureKindOf(failed)).toBe("not_found");
  });
});

describe("a message sent on WhatsApp whose answer was lost (LAH1)", () => {
  it.each([
    [
      "broke after it left",
      () => Promise.reject(new TypeError("fetch failed")),
    ],
    [
      "was cut off mid-body",
      () =>
        Promise.resolve(
          new Response('{"messages":[{"id":"wam', {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        ),
    ],
  ])("one that %s may have reached them, to the model", async (_how, lost) => {
    const port = portOn(() => lost());
    const thread = threadWith(germanId, { lastInboundId: "wamid.LAST" });
    const failed = await port
      .say(thread, [{ text: "hi" }], { idempotencyKey: "k" }, euCtl)
      .catch((cause: unknown) => cause);
    expect(failureKindOf(failed)).toBe("maybe_done");
  });
});

/** The real mail adapter, made as the composition makes it, each message's request answered by id. */
function mailOn(
  definition: typeof mailGoogleDefinition,
  answerFor: (id: string) => Promise<Response>
) {
  const seen: string[] = [];
  const way: typeof fetch = (input, init) => {
    const url = new Request(input, init).url;
    const id = /\/messages\/([^/?]+)/u.exec(url)?.[1] ?? "";
    seen.push(id);
    return answerFor(id);
  };
  const port = actingMarked(
    "mail",
    definition.create({
      env: {},
      now: () => Date.now(),
      routeFor: () => ({ model: "none" }),
      fetch: notedFetch(way),
      vendorCalls: { ...vendorCalls, attempts: 1 },
    })
  );
  return { port, seen };
}

const done = () => Promise.resolve(Response.json({ id: "m" }, { status: 200 }));
const gone = () =>
  Promise.resolve(
    Response.json(
      { error: { code: 404, status: "NOT_FOUND", message: "Not Found" } },
      { status: 404 }
    )
  );

// LAH7: a batch that acts one message a request, part of which went before one was refused, is
// done in part, never "nothing was done"; where none went, the refusal keeps its meaning.
describe("a mail batch that went in part (LAH7)", () => {
  it.each([
    ["Gmail's trash", mailGoogleDefinition, "trash"],
    ["Outlook's archive", outlookMailDefinition, "archive"],
  ] as const)(
    "%s that moved one message and was refused the next was done in part",
    async (_how, definition, action) => {
      const { port, seen } = mailOn(definition, (id) =>
        id === "m2" ? gone() : done()
      );
      const failed = await port
        .organize({ access, messageIds: ["m1", "m2"], action }, ctl())
        .catch((cause: unknown) => cause);
      expect(seen).toContain("m1");
      expect(failureKindOf(failed)).toBe("maybe_done");
    }
  );

  it.each([
    ["Gmail's trash", mailGoogleDefinition, "trash"],
    ["Outlook's archive", outlookMailDefinition, "archive"],
  ] as const)(
    "%s refused for every message keeps its meaning: it is not there",
    async (_how, definition, action) => {
      const { port } = mailOn(definition, () => gone());
      const failed = await port
        .organize({ access, messageIds: ["m1", "m2"], action }, ctl())
        .catch((cause: unknown) => cause);
      expect(failureKindOf(failed)).toBe("not_found");
    }
  );
});
