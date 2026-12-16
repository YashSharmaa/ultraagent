/**
 * The case card and the rider, pure (er-r4, EC1 to EC3): one row per party, drawn from the watch's
 * sends and log alone, so two draws of one row are the same card; a mail that claims a party's
 * name without proof is a note, never a party's row; the rider names what the notify gate kept
 * quiet, once, at most three and a count.
 */
import { describe, expect, it } from "vitest";
import type { MailSeen } from "../check";
import { drawErrandCard, errandCardShows, errandRider } from "../case-card";
import {
  claimedParty,
  errandLineHit,
  errandStanding,
  mergeErrandLook,
  namedParties,
  readingOf,
} from "../errand";
import type { ErrandWatchTarget, KindedReply } from "../errand";
import { monitorCopySchema } from "../model";
import type { MonitorState } from "../model";
import { alertText } from "../words";

const copy = monitorCopySchema.parse({});
const zone = "Australia/Sydney";
const sentAt = Date.parse("2026-11-24T01:00:00Z");
const hour = 3_600_000;
const ours = "<CAcard@mail.gmail.com>";
const indigo = "customer.relations@goindigo.in";
const booking = "support@booking.com";

const target: ErrandWatchTarget = {
  kind: "reply",
  from: indigo,
  threadId: "thread-ours",
  mailbox: "google",
  errand: {
    ours: [ours],
    parties: [
      { address: indigo, role: "to" },
      { address: booking, role: "cc" },
    ],
    subject: "Connection at Delhi",
    sentAt,
  },
};

function mail(input: Partial<MailSeen> & { readonly id: string }): MailSeen {
  return {
    threadId: "thread-other",
    from: undefined,
    subject: undefined,
    date: undefined,
    snippet: "",
    messageId: `<${input.id}@x.example>`,
    labels: ["INBOX"],
    receivedAt: sentAt + hour,
    ...input,
  };
}

const automatic = {
  autoSubmitted: "auto-replied",
  autoReply: undefined,
  precedence: undefined,
  inReplyTo: ours,
  references: ours,
  authenticationResults: undefined,
  failedRecipients: undefined,
  cc: undefined,
  listUnsubscribe: undefined,
  listId: undefined,
};

function kinded(
  message: MailSeen,
  kind: KindedReply["kind"],
  more: Partial<KindedReply> = {}
): KindedReply {
  const own = message.from?.includes("booking.com") ?? false;
  return {
    message,
    party: { address: own ? booking : indigo, role: own ? "cc" : "to" },
    proof: "references",
    kind,
    sure: true,
    ...more,
  };
}

function logged(
  replies: readonly KindedReply[],
  gists: Readonly<Record<string, string>> = {}
): MonitorState {
  return mergeErrandLook(
    { reply: { since: sentAt, seen: [] } },
    {
      readings: Object.fromEntries(
        replies.map((reply) => [
          reply.message.id,
          readingOf({
            reply,
            ours: [ours],
            gist: gists[reply.message.id],
            now: sentAt + 2 * hour,
          }),
        ])
      ),
      now: sentAt + 2 * hour,
    },
    target
  );
}

const indigoAck = mail({
  id: "indigo-ack",
  from: '"IndiGo" <noreply@goindigo.in>',
  subject: "[#4821] We have received your request",
  replyHeaders: automatic,
});
const bookingAck = mail({
  id: "booking-ack",
  from: '"Booking.com" <no-reply@booking.com>',
  receivedAt: sentAt + 60_000,
  replyHeaders: automatic,
});

describe("the case card (EC1)", () => {
  it("draws one row per party at its furthest step, the same every time", () => {
    const state = logged([
      kinded(bookingAck, "acknowledged"),
      kinded(indigoAck, "acknowledged", {
        ref: "4821",
        promisedBy: sentAt + 50 * hour,
      }),
    ]);
    const draw = () =>
      drawErrandCard({ target, state, copy, zone, now: sentAt, ended: false });
    const card = draw();
    expect(card.text).toBe(draw().text);
    expect(card.text).toContain('Your email: "Connection at Delhi"');
    expect(card.text).toContain("IndiGo (to): got it (ref 4821), answer due");
    expect(card.text).toContain("Booking.com (cc): got it");
    expect(card.settled).toBe(false);
    // The CC desk's is the one the notify gate kept quiet: the card shows it.
    expect(card.shows).toEqual(["booking-ack"]);
  });

  it("ticks an answered party, never undone by a later acknowledgement, and settles when the watch ends", () => {
    const answer = mail({
      id: "answer",
      from: '"Priya S" <priya.s@goindigo.in>',
      receivedAt: sentAt + 30 * hour,
      replyHeaders: { ...automatic, autoSubmitted: undefined },
    });
    const later = mail({
      id: "later-ack",
      from: '"IndiGo" <noreply@goindigo.in>',
      receivedAt: sentAt + 31 * hour,
      replyHeaders: automatic,
    });
    const state = logged(
      [
        kinded(indigoAck, "acknowledged"),
        kinded(answer, "answer"),
        kinded(later, "acknowledged"),
      ],
      { answer: "Bags go through." }
    );
    const card = drawErrandCard({
      target,
      state,
      copy,
      zone,
      now: sentAt,
      ended: true,
    });
    expect(card.text).toContain('✓ IndiGo (to): answered: "Bags go through."');
    // No reply of Booking.com's yet: its row is named by its domain's word.
    expect(card.text).toContain("Booking (cc): sent, waiting");
    expect(card.text).toContain("I've stopped watching this one.");
    expect(card.settled).toBe(true);
  });
});

describe("a mail claiming a party's name (EC3)", () => {
  const spoof = mail({
    id: "spoof",
    from: '"IndiGo Refunds" <indigo.refunds@gmail.com>',
    subject: "Refund pending",
  });

  it("is a claim on IndiGo from another domain, by its domain's own word", () => {
    const named = namedParties(target, { reply: { since: sentAt, seen: [] } });
    expect(named[0]?.names).toEqual(["goindigo", "indigo"]);
    expect(
      claimedParty({ parties: named, message: spoof })?.party.address
    ).toBe(indigo);
  });

  it("is never a claim from the party's own domain, a list's mail, a delivery system or a name that only contains it", () => {
    const named = namedParties(target, { reply: { since: sentAt, seen: [] } });
    for (const message of [
      { ...spoof, from: '"IndiGo Offers" <offers@goindigo.in>' },
      {
        ...spoof,
        replyHeaders: { ...automatic, listUnsubscribe: "<mailto:u@x.example>" },
      },
      { ...spoof, from: '"IndiGo" <mailer-daemon@gmail.com>' },
      { ...spoof, from: '"Indigoworks Studio" <hello@indigoworks.example>' },
    ]) {
      expect(claimedParty({ parties: named, message })).toBeUndefined();
    }
  });

  it("is nobody's on the card, a note under its heading", () => {
    const state = logged([
      kinded(indigoAck, "acknowledged"),
      {
        message: spoof,
        party: undefined,
        proof: "claimed",
        claimedAs: "IndiGo",
        kind: "needs_you",
        sure: true,
      },
    ]);
    const standing = errandStanding(target, state);
    expect(
      standing.parties.every(({ answeredAt }) => answeredAt === undefined)
    ).toBe(true);
    expect(standing.owed.map(({ key }) => key)).toContain("spoof");
    const card = drawErrandCard({
      target,
      state,
      copy,
      zone,
      now: sentAt,
      ended: false,
    });
    expect(card.text).toContain(
      "A mail claiming to be IndiGo, from a gmail.com address: not treated as theirs."
    );
    // Never a gist of its words, whatever was read.
    expect(state.reply?.errand?.readings?.spoof?.gist).toBeUndefined();
  });
});

describe("what the card shows is what it displays (er-fix, I2)", () => {
  /** Someone at the airport acknowledging on the thread: someone else's, quiet. */
  function other(index: number, name: string) {
    return {
      ...kinded(
        mail({
          id: `other-${String(index)}`,
          from: `"${name}" <person${String(index)}@delhiairport.example>`,
          receivedAt: sentAt + (index + 1) * hour,
          replyHeaders: { ...automatic, autoSubmitted: undefined },
        }),
        "acknowledged"
      ),
      party: undefined,
    };
  }
  const names = ["Ravi M", "Meera J", "Arjun P", "Sana K", "Tara V"];

  it("marks shown only the notes it has room for: the fifth stays unshown", () => {
    const state = logged(names.map((name, index) => other(index, name)));
    const card = drawErrandCard({
      target,
      state,
      copy,
      zone,
      now: sentAt,
      ended: false,
    });
    expect(card.text).toContain("Sana K also replied on the thread.");
    expect(card.text).not.toContain("Tara V");
    const standing = errandStanding(target, state);
    const quiet = standing.quiet.map(({ key }) => key);
    expect(quiet).toHaveLength(5);
    expect(card.shows).toEqual(quiet.slice(0, 4));
    expect([...errandCardShows(target, state)]).toEqual(card.shows);
  });

  it("gives the provisional reading its note first, so two of five are left for a line", () => {
    const base = logged(names.map((name, index) => other(index, name)));
    const state: MonitorState = {
      ...base,
      reply: {
        since: sentAt,
        seen: [],
        ...base.reply,
        errand: {
          ...base.reply?.errand,
          provisional: {
            text: "Bags checked through are not collected",
            site: "newdelhiairport.in",
            url: "https://www.newdelhiairport.in/transfer",
            at: sentAt,
          },
        },
      },
    };
    const card = drawErrandCard({
      target,
      state,
      copy,
      zone,
      now: sentAt,
      ended: false,
    });
    expect(card.text).toContain("For now, not yet confirmed");
    expect(card.text).not.toContain("Sana K");
    expect(card.shows).toHaveLength(3);
  });

  it("a row marks shown only the steps whose content it displays: an away notice never shows an earlier reference (er-esc, EG7)", () => {
    const refAck = kinded(bookingAck, "acknowledged", { ref: "55120" });
    const away = kinded(
      mail({
        id: "booking-away",
        from: '"Anna K" <anna.k@booking.com>',
        receivedAt: sentAt + 2 * hour,
        replyHeaders: { ...automatic, autoSubmitted: undefined },
      }),
      "away"
    );
    const state = logged([refAck, away]);
    const card = drawErrandCard({
      target,
      state,
      copy,
      zone,
      now: sentAt,
      ended: false,
    });
    expect(card.text).not.toContain("55120");
    expect(card.shows).toEqual(["booking-away"]);
    // The acknowledgement and its reference stay owed, for the next line's rider.
    const standing = errandStanding(target, state);
    expect(standing.unshown.map(({ key }) => key)).toContain("booking-ack");
    expect(
      errandRider(
        standing.unshown.filter(({ key }) => !card.shows.includes(key)),
        standing,
        copy
      )
    ).toContain("55120");
    // A later acknowledgement giving the same reference displays the earlier one; another does not.
    const again = (ref: string) =>
      kinded(
        mail({
          id: "booking-again",
          from: '"Anna K" <anna.k@booking.com>',
          receivedAt: sentAt + 3 * hour,
          replyHeaders: { ...automatic, autoSubmitted: undefined },
        }),
        "acknowledged",
        { ref }
      );
    const same = drawErrandCard({
      target,
      state: logged([refAck, again("55120")]),
      copy,
      zone,
      now: sentAt,
      ended: false,
    });
    expect(same.shows).toEqual(["booking-ack", "booking-again"]);
    const changed = drawErrandCard({
      target,
      state: logged([refAck, again("77031")]),
      copy,
      zone,
      now: sentAt,
      ended: false,
    });
    expect(changed.shows).toEqual(["booking-again"]);
  });

  it("a repeat of a note's reading is on that note, and shown with it", () => {
    const state = logged([other(0, "Ravi M"), other(1, "Ravi M")]);
    const card = drawErrandCard({
      target,
      state,
      copy,
      zone,
      now: sentAt,
      ended: false,
    });
    expect(card.shows).toHaveLength(2);
  });
});

describe("the rider (EC2)", () => {
  it("names the quiet replies, three at most and a count, as one line", () => {
    const acks = ["a", "b", "c", "d", "e"].map((id, at) =>
      kinded(
        mail({
          id,
          from: '"Anna K" <anna.k@booking.com>',
          receivedAt: sentAt + (at + 1) * hour,
          replyHeaders: { ...automatic, autoSubmitted: undefined },
        }),
        "acknowledged"
      )
    );
    const standing = errandStanding(target, logged(acks));
    expect(standing.unshown).toHaveLength(5);
    expect(errandRider(standing.unshown, standing, copy)).toBe(
      "Also: Anna K got it; Anna K got it; Anna K got it; 2 more."
    );
    expect(errandRider([], standing, copy)).toBeUndefined();
  });
});

describe("a moved promise (er-last, EJ2; the cold check's P2; er-del, EL1)", () => {
  const priya = (id: string, at: number) =>
    mail({
      id,
      from: '"Priya S" <priya.s@goindigo.in>',
      receivedAt: at,
      replyHeaders: { ...automatic, autoSubmitted: undefined },
    });
  const first = sentAt + 50 * hour;
  const moved = sentAt + 80 * hour;

  it("a To party's acknowledgement that moves the promise notifies, and its line says the new date", () => {
    const state = logged([
      kinded(indigoAck, "acknowledged", { ref: "4821", promisedBy: first }),
      kinded(priya("priya-ack", sentAt + 3 * hour), "acknowledged", {
        promisedBy: moved,
      }),
    ]);
    const standing = errandStanding(target, state);
    expect(standing.owed.map(({ key }) => key)).toEqual([
      "indigo-ack",
      "priya-ack",
    ]);
    const line = standing.owed.find(({ key }) => key === "priya-ack");
    if (line === undefined) throw new Error("expected Priya's line owed");
    expect(errandLineHit(line, standing).errand?.dueAt).toBe(moved);
    expect(standing.parties[0]?.promisedBy).toBe(moved);
  });

  it("one that repeats the promise already told stays quiet, and the card shows it in place", () => {
    const state = logged([
      kinded(indigoAck, "acknowledged", { ref: "4821", promisedBy: first }),
      kinded(priya("priya-ack", sentAt + 3 * hour), "acknowledged", {
        promisedBy: first,
      }),
    ]);
    const standing = errandStanding(target, state);
    expect(standing.owed.map(({ key }) => key)).toEqual(["indigo-ack"]);
    expect(standing.quiet.map(({ key }) => key)).toEqual(["priya-ack"]);
    expect(errandCardShows(target, state).has("priya-ack")).toBe(true);
  });

  it("moves on each new promise and only then: a first, a moved one and one moved back notify, a repeat does not", () => {
    const later = sentAt + 100 * hour;
    const state = logged([
      kinded(indigoAck, "acknowledged", { ref: "4821", promisedBy: first }),
      kinded(priya("priya-1", sentAt + 3 * hour), "acknowledged", {
        promisedBy: moved,
      }),
      kinded(priya("priya-2", sentAt + 4 * hour), "acknowledged", {
        promisedBy: moved,
      }),
      kinded(priya("priya-3", sentAt + 5 * hour), "acknowledged"),
      kinded(priya("priya-4", sentAt + 6 * hour), "acknowledged", {
        promisedBy: later,
      }),
      kinded(priya("priya-5", sentAt + 7 * hour), "acknowledged", {
        promisedBy: moved,
      }),
    ]);
    const standing = errandStanding(target, state);
    expect(standing.owed.map(({ key }) => key)).toEqual([
      "indigo-ack",
      "priya-1",
      "priya-4",
      "priya-5",
    ]);
    expect(standing.quiet.map(({ key }) => key)).toEqual([
      "priya-2",
      "priya-3",
    ]);
    // Each notifying line says the date it moved to.
    expect(
      standing.owed.map((told) => errandLineHit(told, standing).errand?.dueAt)
    ).toEqual([first, moved, later, moved]);
  });

  // Was "where a To party's acknowledgement rides a line, the rider says its date" (EJ3, deleted
  // by er-del, EL1): since EJ2 an acknowledgement with another promise has its own line, so a quiet
  // one only repeats a told date, and a date in the rider could only repeat or contradict it.
  it("no rider ever states a date: a quiet repeat of the first promise riding the moved one's line names no date (the cold check's probe, EL1)", () => {
    const state = logged([
      kinded(indigoAck, "acknowledged", { ref: "4821", promisedBy: first }),
    ]);
    const told = mergeErrandLook(
      state,
      { told: { "indigo-ack": sentAt + 2 * hour }, now: sentAt + 2 * hour },
      target
    );
    // In one look: a repeat of P1 (quiet) and then P2 (its own line), so P1's repeat rides P2's.
    const both = mergeErrandLook(
      told,
      {
        readings: Object.fromEntries(
          [
            kinded(priya("priya-repeat", sentAt + 3 * hour), "acknowledged", {
              promisedBy: first,
            }),
            kinded(priya("priya-moved", sentAt + 4 * hour), "acknowledged", {
              promisedBy: moved,
            }),
          ].map((reply) => [
            reply.message.id,
            readingOf({ reply, ours: [ours], now: sentAt + 4 * hour }),
          ])
        ),
        now: sentAt + 4 * hour,
      },
      target
    );
    const standing = errandStanding(target, both);
    expect(standing.owed.map(({ key }) => key)).toEqual(["priya-moved"]);
    expect(standing.unshown.map(({ key }) => key)).toEqual(["priya-repeat"]);
    const rider = errandRider(standing.unshown, standing, copy) ?? "";
    expect(rider).toBe("Also: Priya S got it (ref 4821).");
    expect(rider).not.toMatch(/due|answer by|\d{1,2} (Nov|Dec)/u);
    // A CC desk's acknowledgement with a promise names no date either.
    const cc = logged([
      kinded(indigoAck, "acknowledged"),
      kinded(bookingAck, "acknowledged", { promisedBy: moved }),
    ]);
    const ccStanding = errandStanding(target, cc);
    expect(errandRider(ccStanding.unshown, ccStanding, copy)).toBe(
      "Also: Booking.com got it."
    );
  });
});

// Replaces EL2's five "the acknowledgement line's follow-up clause names the real chase time"
// tests, as tests of removed behaviour (er-nofu, EM1): the clause is gone, so no acknowledgement
// or away line promises a follow-up; each still says the promise.
describe("no acknowledgement or away line ever promises a follow-up (er-nofu, EM1)", () => {
  const first = sentAt + 50 * hour;
  const later = sentAt + 80 * hour;
  const chase = { at: sentAt + 24 * hour, to: indigo, sentAt };
  const lineOf = (
    watch: ErrandWatchTarget,
    replies: readonly KindedReply[],
    key: string,
    state: MonitorState = logged(replies)
  ) => {
    const standing = errandStanding(watch, state);
    const told = standing.owed.find((each) => each.key === key);
    if (told === undefined) throw new Error(`expected ${key} owed`);
    return alertText({
      hit: errandLineHit(told, standing),
      target: watch,
      copy,
      zone,
      now: sentAt,
      offer: "none",
      ends: false,
    });
  };
  const promise = /They say an answer by .+ your time\./u;
  const followUp = /follow-up|by then/iu;
  const promised = kinded(indigoAck, "acknowledged", {
    ref: "4821",
    promisedBy: first,
  });
  const byHand = { ...automatic, autoSubmitted: undefined };

  it("has no follow-up words in the acknowledgement lines' copy", () => {
    const acks = Object.entries(copy).filter(([key]) =>
      key.startsWith("errandAck")
    );
    expect(acks.map(([key]) => key).toSorted()).toEqual([
      "errandAck",
      "errandAckNoDue",
    ]);
    for (const [, words] of acks) expect(words).not.toMatch(followUp);
  });

  it("says the promise and no follow-up where the chase waits for that very promise", () => {
    const text = lineOf({ ...target, chase }, [promised], "indigo-ack");
    expect(text).toMatch(promise);
    expect(text).not.toMatch(followUp);
  });

  it("says the promise and no follow-up where they named a chase time of their own", () => {
    const named = { ...target, chase: { ...chase, namedAt: sentAt + hour } };
    const text = lineOf(named, [promised], "indigo-ack");
    expect(text).toMatch(promise);
    expect(text).not.toMatch(followUp);
  });

  it("says the promise and no follow-up where there is no chaser at all", () => {
    const text = lineOf(target, [promised], "indigo-ack");
    expect(text).toMatch(promise);
    expect(text).not.toMatch(followUp);
  });

  it("says each of two To parties' promises and no follow-up on either line", () => {
    const two: ErrandWatchTarget = {
      ...target,
      chase,
      errand: {
        ...target.errand,
        parties: [
          { address: indigo, role: "to" },
          { address: booking, role: "to" },
        ],
      },
    };
    const replies = [
      promised,
      kinded(bookingAck, "acknowledged", { promisedBy: later }),
    ];
    for (const key of ["indigo-ack", "booking-ack"]) {
      const text = lineOf(two, replies, key);
      expect(text).toMatch(promise);
      expect(text).not.toMatch(followUp);
    }
  });

  it("says an away notice's promise and no follow-up", () => {
    const away = kinded(
      mail({
        id: "indigo-away",
        from: '"Priya S" <priya.s@goindigo.in>',
        replyHeaders: byHand,
      }),
      "away",
      { promisedBy: first }
    );
    const text = lineOf({ ...target, chase }, [away], "indigo-away");
    expect(text).toMatch(promise);
    expect(text).not.toMatch(followUp);
  });

  it("says a promise moved back to a time already chased, and no follow-up (the EL edge)", () => {
    const ack = (id: string, minutes: number, promisedBy: number) =>
      kinded(
        mail({
          id,
          from: '"Priya S" <priya.s@goindigo.in>',
          receivedAt: sentAt + hour + minutes * 60_000,
          replyHeaders: byHand,
        }),
        "acknowledged",
        { promisedBy }
      );
    // P1, its chaser told, then P2, then P1 again: the last line's time is one already chased.
    const replies = [
      ack("p1", 0, first),
      ack("p2", 10, later),
      ack("p1-again", 20, first),
    ];
    const state = logged(replies);
    const chased: MonitorState = {
      ...state,
      reply: {
        since: sentAt,
        seen: [],
        ...state.reply,
        chase: { ...state.reply?.chase, toldFor: first },
      },
    };
    const watch = { ...target, chase };
    expect(errandStanding(watch, chased).chaseAt).toBe(first);
    const text = lineOf(watch, replies, "p1-again", chased);
    expect(text).toMatch(promise);
    expect(text).not.toMatch(followUp);
  });
});
