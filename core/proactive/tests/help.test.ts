import { worthItQuestion } from "@core/proactive/worth-it";
import { seedPrompts } from "@tests/helpers/prompts";
import { describe, expect, it } from "vitest";
import type { CalendarEvent } from "../../ports/calendar";
import type { MailMessageSummary } from "../../ports/mail";
import {
  billComesDueAt,
  candidatesToAsk,
  DeclinedHelp,
  declinedForMs,
  dueDayIn,
  findBills,
  findClashes,
  findPrep,
  helpCopySchema,
  helpText,
  quotedTitle,
  readsWorthIt,
  worthItFrom,
  worthItQuestionId,
  worthItState,
} from "../help";

const copy = helpCopySchema.parse({});

function one<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("none found");
  return value;
}

const answer = (probability: number) => [
  { id: worthItQuestionId, value: probability >= 0.5, probability },
];
const zone = "America/New_York";
// 09:00 in New York on a Thursday.
const now = Date.parse("2026-11-05T14:00:00Z");

function event(
  id: string,
  start: string,
  end: string,
  change: Partial<CalendarEvent> = {}
): CalendarEvent {
  return {
    id,
    summary: `Event ${id}`,
    start,
    end,
    location: undefined,
    description: undefined,
    attendees: ["me@example.com", "dana@client.example"],
    organizer: "me@example.com",
    status: "confirmed",
    ...change,
  };
}

function mail(
  id: string,
  subject: string,
  snippet: string,
  change: Partial<MailMessageSummary> = {}
): MailMessageSummary {
  return {
    id,
    threadId: id,
    from: '"City Power" <billing@citypower.example>',
    to: "me@example.com",
    subject,
    date: undefined,
    messageId: undefined,
    snippet,
    labels: ["INBOX", "UNREAD"],
    ...change,
  };
}

describe("a calendar clash", () => {
  it("finds two events of theirs that overlap ahead of them, and says when", () => {
    const [clash, ...rest] = findClashes({
      events: [
        event("a", "2026-11-05T15:00:00-05:00", "2026-11-05T16:00:00-05:00", {
          summary: "Dentist",
        }),
        event("b", "2026-11-05T15:30:00-05:00", "2026-11-05T16:30:00-05:00", {
          summary: "Call with Dana",
        }),
      ],
      now,
      zone,
      copy,
    });
    expect(rest).toEqual([]);
    expect(clash?.kind).toBe("clash");
    expect(clash?.evidence.overlap_minutes).toBe(30);
    expect(helpText(one(clash), copy, false)).toBe(
      'Heads up: "Dentist" and "Call with Dana" overlap today at 3:30 pm. Want me to help move one?'
    );
  });

  it("gives the same pair the same key, whichever order they came in", () => {
    const pair = [
      event("a", "2026-11-05T15:00:00-05:00", "2026-11-05T16:00:00-05:00"),
      event("b", "2026-11-05T15:30:00-05:00", "2026-11-05T16:30:00-05:00"),
    ];
    const key = findClashes({ events: pair, now, zone, copy })[0]?.key;
    const other = findClashes({
      events: pair.toReversed(),
      now,
      zone,
      copy,
    })[0]?.key;
    expect(key).toBeDefined();
    expect(key).toBe(other);
    expect(key).not.toContain("Event");
  });

  it("is not back to back, an all-day event, a cancelled one, one past, or a copy of itself", () => {
    const found = findClashes({
      events: [
        event("a", "2026-11-05T10:00:00-05:00", "2026-11-05T11:00:00-05:00"),
        event("b", "2026-11-05T11:00:00-05:00", "2026-11-05T12:00:00-05:00"),
        event("c", "2026-11-05", "2026-11-06"),
        event("d", "2026-11-05T12:30:00-05:00", "2026-11-05T13:00:00-05:00", {
          status: "cancelled",
        }),
        event("e", "2026-11-05T12:30:00-05:00", "2026-11-05T13:30:00-05:00"),
        event("f", "2026-11-05T07:00:00-05:00", "2026-11-05T08:00:00-05:00"),
        event("g", "2026-11-05T07:30:00-05:00", "2026-11-05T08:30:00-05:00"),
        event("h", "2026-11-05T17:00:00-05:00", "2026-11-05T18:00:00-05:00", {
          summary: "Same",
        }),
        event("i", "2026-11-05T17:00:00-05:00", "2026-11-05T18:00:00-05:00", {
          summary: "Same",
        }),
      ],
      now,
      zone,
      copy,
    });
    expect(found).toEqual([]);
  });

  it("looks no further than a day and a half ahead", () => {
    expect(
      findClashes({
        events: [
          event("a", "2026-11-08T10:00:00-05:00", "2026-11-08T11:00:00-05:00"),
          event("b", "2026-11-08T10:30:00-05:00", "2026-11-08T11:30:00-05:00"),
        ],
        now,
        zone,
        copy,
      })
    ).toEqual([]);
  });

  it("says tomorrow for one tomorrow", () => {
    const [clash] = findClashes({
      events: [
        event("a", "2026-11-06T10:00:00-05:00", "2026-11-06T11:00:00-05:00"),
        event("b", "2026-11-06T10:30:00-05:00", "2026-11-06T11:30:00-05:00"),
      ],
      now,
      zone,
      copy,
    });
    expect(clash?.fill.when).toBe("tomorrow at 10:30 am");
  });
});

describe("what goes out carries no link a stranger put in a title", () => {
  it("strips links and quotes, and cuts it short", () => {
    expect(
      quotedTitle('Sync "now" https://evil.example/x and www.bad.io')
    ).toBe('"Sync now and"');
    expect(quotedTitle("a".repeat(80))).toHaveLength(62);
    expect(quotedTitle(undefined)).toBe("");
  });
});

describe("a meeting to get ready for", () => {
  // About half an hour before (decision WT12, W-21), in a window as wide as the sweep's quarter
  // hour, so it is said once: it was 20 to 90 minutes, which a 45-minute-ahead meeting met.
  it("finds one with other people that starts in the next 20 to 35 minutes", () => {
    const found = findPrep({
      events: [
        event("soon", "2026-11-05T09:10:00-05:00", "2026-11-05T09:30:00-05:00"),
        event(
          "too far",
          "2026-11-05T09:45:00-05:00",
          "2026-11-05T10:30:00-05:00",
          { attendees: ["me@example.com", "kim@client.example"] }
        ),
        event(
          "right",
          "2026-11-05T09:30:00-05:00",
          "2026-11-05T10:30:00-05:00",
          {
            summary: "Quarterly review",
            attendees: [
              "me@example.com",
              "dana.lee@client.example",
              "sam@client.example",
            ],
          }
        ),
        event(
          "alone",
          "2026-11-05T10:00:00-05:00",
          "2026-11-05T10:30:00-05:00",
          {
            attendees: [],
          }
        ),
        event("late", "2026-11-05T13:00:00-05:00", "2026-11-05T14:00:00-05:00"),
      ],
      now,
      copy,
    });
    expect(found.map(({ key }) => key.split(":")[0])).toEqual(["prep"]);
    expect(helpText(one(found[0]), copy, false)).toBe(
      '"Quarterly review" starts in 30 minutes, with Dana Lee and 1 more. Want me to pull up your last emails with them first?'
    );
  });
});

describe("a bill or a deadline in their mail", () => {
  const found = (messages: readonly MailMessageSummary[]) =>
    findBills({ mail: messages, now, zone, copy });

  it("finds one due within a week, with its amount and day", () => {
    const [bill] = found([
      mail(
        "1",
        "Your November bill",
        "Amount due $84.20. Pay by Nov 9 to avoid a late fee."
      ),
    ]);
    expect(bill?.kind).toBe("bill");
    expect(bill?.evidence.due_in_days).toBe(4);
    expect(helpText(one(bill), copy, false)).toBe(
      "City Power sent a bill for $84.20, due on Nov 9. Want a reminder the day before?"
    );
  });

  it("says when it is due tomorrow, and when it is overdue", () => {
    expect(
      found([mail("2", "Invoice 1043", "Payment due tomorrow.")])[0]?.fill.when
    ).toBe("tomorrow");
    expect(
      found([mail("3", "Final notice", "Your account is past due.")])[0]?.fill
        .when
    ).toBe("already, and it reads as overdue");
  });

  it("leaves out what is paid, on autopay, selling, promoted, far off or undated", () => {
    expect(
      found([
        mail("p", "Payment received", "Thank you for your payment of $84.20."),
        mail(
          "a",
          "Your bill is ready",
          "Autopay is on: $40 will be charged on Nov 8."
        ),
        mail(
          "s",
          "Invoice software sale",
          "50% off, due to popular demand, until Nov 7."
        ),
        mail("t", "Your statement", "Balance due Nov 8.", {
          labels: ["CATEGORY_PROMOTIONS"],
        }),
        mail("f", "Invoice 77", "Payment due Dec 20."),
        mail("u", "Invoice 78", "Thanks for your business."),
      ])
    ).toEqual([]);
  });

  it("reads month names either way round, ISO dates, and no slashed dates", () => {
    expect(dueDayIn("pay by 9 November", now, zone)).toBe(
      dueDayIn("due Nov 9", now, zone)
    );
    expect(dueDayIn("due date: 2026-11-09", now, zone)).toBe(
      dueDayIn("due Nov 9", now, zone)
    );
    expect(dueDayIn("due 11/09", now, zone)).toBeUndefined();
  });
});

// Round 7's cold check: a pushed mailbox's help reads its own mail only when owed one, so a bill
// that lands due 8 to 10 days out, past the week, must owe that read for the day it comes inside it.
describe("a bill due past the week, for the day it comes inside it", () => {
  const dayMs = 24 * 60 * 60_000;
  const comes = (messages: readonly MailMessageSummary[]) =>
    billComesDueAt({ mail: messages, now, zone });

  it("is the start of the day, where they are, it is first a week from due", () => {
    const later = mail(
      "9",
      "Your bill is ready",
      "Amount due $42.10, due on 14 November."
    );
    // Nine days out: the bill finder leaves it for another day.
    expect(raisedNow(later)).toEqual([]);
    // Due on the 14th: inside the week from the 7th, midnight in New York (5 hours behind then).
    expect(comes([later])).toBe(Date.parse("2026-11-07T05:00:00Z"));
    // The soonest of two.
    expect(comes([later, mail("8", "Invoice 81", "Payment due Nov 13.")])).toBe(
      Date.parse("2026-11-06T05:00:00Z")
    );
  });

  it("is none for one due within the week, paid, promoted, undated, or past what help's search reads back to", () => {
    expect(comes([mail("1", "Your bill", "Pay by Nov 9.")])).toBeUndefined();
    expect(
      comes([
        mail(
          "p",
          "Payment received",
          "Thank you for your payment, due Nov 14."
        ),
      ])
    ).toBeUndefined();
    expect(
      comes([
        mail("t", "Your statement", "Balance due Nov 14.", {
          labels: ["CATEGORY_PROMOTIONS"],
        }),
      ])
    ).toBeUndefined();
    expect(
      comes([mail("u", "Invoice 78", "Thanks for your business.")])
    ).toBeUndefined();
    // Read from each read's own day, "in 9 days" never comes inside the week: no read is owed.
    expect(
      comes([mail("r", "Your bill is ready", "Payment due in 9 days.")])
    ).toBeUndefined();
    // Due Dec 20: inside the week only on Dec 13, long after a three-day search reads back to it.
    expect(
      comes([mail("f", "Invoice 77", "Payment due Dec 20.")])
    ).toBeUndefined();
    // Landed two days ago: by the 7th, help's search no longer reads back to it.
    expect(
      comes([
        mail(
          "o",
          "Your bill is ready",
          "Amount due $42.10, due on 14 November.",
          {
            receivedAt: now - 2 * dayMs,
          }
        ),
      ])
    ).toBeUndefined();
  });

  /** What the bill finder raises of one mail now. */
  function raisedNow(message: MailMessageSummary) {
    return findBills({ mail: [message], now, zone, copy });
  }
});

describe("what is put to the quick question", () => {
  it("is one yes or no over facts and their local time, and a yes needs to be clear", () => {
    const question = worthItQuestion(seedPrompts);
    expect(question).toMatchObject({
      id: worthItQuestionId,
      kind: "predicate",
    });
    const [bill] = findBills({
      mail: [mail("1", "Your bill", "Amount due $10. Due tomorrow.")],
      now,
      zone,
      copy,
    });
    const state = worthItState(one(bill), now, zone, copy);
    expect(state.their_local_time).toBe("Thursday 9 am");
    expect(state.note_we_would_send).toContain("due tomorrow");
    expect(readsWorthIt(answer(worthItFrom))).toBe(true);
    expect(readsWorthIt(answer(worthItFrom - 0.01))).toBe(false);
    expect(readsWorthIt([])).toBe(false);
    expect(
      readsWorthIt([{ id: worthItQuestionId, value: true, refused: true }])
    ).toBe(false);
  });

  it("asks about one of each kind, soonest first, and nothing said already", () => {
    const pair = [
      event("a", "2026-11-05T15:00:00-05:00", "2026-11-05T16:00:00-05:00"),
      event("b", "2026-11-05T15:30:00-05:00", "2026-11-05T16:30:00-05:00"),
      event("c", "2026-11-05T15:45:00-05:00", "2026-11-05T16:15:00-05:00"),
    ];
    const clashes = findClashes({ events: pair, now, zone, copy });
    expect(clashes.length).toBe(3);
    const asked = candidatesToAsk(clashes, {
      saidToday: new Set(),
      saidEver: new Set(),
    });
    expect(asked).toHaveLength(1);
    expect(
      candidatesToAsk(clashes, {
        saidToday: new Set(["clash"]),
        saidEver: new Set(),
      })
    ).toEqual([]);
    const first = one(asked[0]);
    expect(
      candidatesToAsk(clashes, {
        saidToday: new Set(),
        saidEver: new Set([first.key]),
      })[0]?.key
    ).not.toBe(first.key);
  });

  it("tells them how to stop with the first one they ever get", () => {
    const [bill] = findBills({
      mail: [mail("1", "Your bill", "Amount due $10. Due tomorrow.")],
      now,
      zone,
      copy,
    });
    expect(helpText(one(bill), copy, true)).toContain(
      `Say "don't message me first"`
    );
    expect(helpText(one(bill), copy, false)).not.toContain("message me first");
  });
});

// Fix round 1, builder C (KC1 to KC3) ------------------------------------------------------------

describe("a meeting they declined (KC2, F80)", () => {
  it("is no clash and gets no prep line", () => {
    const declined = event(
      "declined",
      "2026-11-05T09:30:00-05:00",
      "2026-11-05T10:30:00-05:00",
      { selfResponse: "declined", summary: "Vendor pitch" }
    );
    const other = event(
      "other",
      "2026-11-05T10:00:00-05:00",
      "2026-11-05T11:00:00-05:00"
    );
    expect(findClashes({ events: [declined, other], now, zone, copy })).toEqual(
      []
    );
    expect(findPrep({ events: [declined], now, copy })).toEqual([]);
    // The same meeting accepted is both.
    const accepted = { ...declined, selfResponse: "accepted" as const };
    expect(
      findClashes({ events: [accepted, other], now, zone, copy })
    ).toHaveLength(1);
    expect(findPrep({ events: [accepted], now, copy })).toHaveLength(1);
  });
});

describe("a no from the question is remembered for a while (KC3, F08)", () => {
  it("is not asked about again until it lapses, per person", () => {
    const [bill] = findBills({
      mail: [mail("1", "Your bill", "Amount due $10. Due tomorrow.")],
      now,
      zone,
      copy,
    });
    const memory = new DeclinedHelp();
    memory.remember("u1", one(bill).key, now);
    const ask = (userId: string, at: number) =>
      candidatesToAsk([one(bill)], {
        saidToday: new Set(),
        saidEver: new Set(),
        declined: memory.heldFor(userId, at),
      });
    expect(ask("u1", now + 15 * 60_000)).toEqual([]);
    expect(ask("u2", now + 15 * 60_000)).toHaveLength(1);
    expect(ask("u1", now + declinedForMs)).toHaveLength(1);
  });

  it("keeps at most its limit, dropping the oldest", () => {
    const memory = new DeclinedHelp(declinedForMs, 2);
    memory.remember("u", "a", now);
    memory.remember("u", "b", now);
    memory.remember("u", "c", now);
    expect([...memory.heldFor("u", now)].toSorted()).toEqual(["b", "c"]);
  });
});
