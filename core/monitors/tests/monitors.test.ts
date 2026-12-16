/**
 * Monitors on a fake clock (decisions MN1 to MN9): the price-drop page, the reply fake and the
 * calendar-change fake are the judges' inputs here, in the shapes the ports hand back. A week of
 * hourly checks runs in a few milliseconds.
 */
import { describe, expect, it } from "vitest";
import {
  daysRun,
  expiresAtFor,
  failedForGood,
  firstCheckAt,
  hasExpired,
  nextCheckAt,
  offsetOf,
  siteRetryAt,
} from "../cadence";
import {
  fromMatches,
  judgeCalendar,
  judgePage,
  judgePrice,
  judgeReply,
  pageLines,
  replyQuery,
  shownWords,
} from "../check";
import type { EventSeen, MailSeen, PriceSeen } from "../check";
import {
  monitorCopySchema,
  monitorDays,
  monitorEveryMinutes,
  monitorHost,
  monitorLimits,
  monitorStateSchema,
  monitorTargetSchema,
  needsFasterYes,
} from "../model";
import type { MonitorState, MonitorTarget } from "../model";
import {
  alertText,
  cantReadText,
  expiredText,
  listText,
  monitorCommandOf,
  stoppedText,
  timeShown,
} from "../words";

const copy = monitorCopySchema.parse({});
const [priceSchema, replySchema, calendarSchema, pageSchema] =
  monitorTargetSchema.options;
const hour = 60 * 60_000;
const start = Date.parse("2026-11-10T09:00:00Z");

const priceTarget = (
  extra: Partial<Extract<MonitorTarget, { kind: "price" }>> = {}
) =>
  priceSchema.parse({
    kind: "price",
    url: "https://shop.example/headphones",
    ...extra,
  });

/** The price-drop page fixture: one product page whose markup price goes 349, 349, 329, 289. */
const priceDropPage = [349, 349, 329, 289].map((amount): PriceSeen => ({
  complete: true,
  amount,
  currency: "USD",
  inStock: true,
  name: "Quiet Comfort Headphones",
}));

/** Run a judge over a series of reads, an hour apart, keeping state as the sweep does. */
function runPrice(
  target: Extract<MonitorTarget, { kind: "price" }>,
  reads: readonly PriceSeen[]
) {
  let state: MonitorState = {};
  const hits: { at: number; text: string }[] = [];
  reads.forEach((seen, index) => {
    const judged = judgePrice({ target, state, seen });
    if (judged.outcome === "hit") {
      hits.push({
        at: start + index * hour,
        text: alertText({
          hit: judged.hit,
          target,
          copy,
          zone: "America/New_York",
          now: start,
          offer: "none",
          ends: true,
        }),
      });
    }
    if (judged.outcome === "hit" || judged.outcome === "quiet") {
      state = judged.state;
    }
  });
  return { state, hits };
}

describe("cadence", () => {
  it("is hourly by default, faster only with a yes, and never under the floor", () => {
    expect(monitorEveryMinutes({ fasterAgreed: false })).toBe(60);
    expect(monitorEveryMinutes({ asked: 5, fasterAgreed: false })).toBe(60);
    expect(monitorEveryMinutes({ asked: 30, fasterAgreed: true })).toBe(30);
    expect(monitorEveryMinutes({ asked: 1, fasterAgreed: true })).toBe(
      monitorLimits.fastestWithYesMinutes
    );
    expect(monitorEveryMinutes({ asked: 240, fasterAgreed: false })).toBe(240);
    expect(monitorEveryMinutes({ asked: 99_999, fasterAgreed: false })).toBe(
      24 * 60
    );
    expect(needsFasterYes(undefined)).toBe(false);
    expect(needsFasterYes(60)).toBe(false);
    expect(needsFasterYes(59)).toBe(true);
  });

  it("spreads monitors over the hour, the same place each time, and backs off on failures", () => {
    const offsets = ["a", "b", "c", "d", "e", "f"].map(offsetOf);
    expect(new Set(offsets).size).toBe(6);
    for (const offset of offsets) {
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(1);
    }
    const expiresAt = expiresAtFor(start, 30);
    const next = nextCheckAt({
      id: "a",
      now: start,
      everyMinutes: 60,
      expiresAt,
    });
    // Re-baselined by RW7: the place is spread over the whole hour and snapped both ways, so the
    // next check is 0.5 to 1.5 hours on, always on its own place (it was under 5 minutes past).
    expect(next - start).toBeGreaterThanOrEqual(hour / 2);
    expect(next - start).toBeLessThanOrEqual(hour + hour / 2);
    expect(next % hour).toBe(Math.floor(offsetOf("a") * hour));
    // A check that ran 20 minutes late lands back on its own place in the hour.
    expect(
      nextCheckAt({
        id: "a",
        now: next + 20 * 60_000,
        everyMinutes: 60,
        expiresAt,
      })
    ).toBe(next + hour);
    expect(
      nextCheckAt({ id: "a", now: start, everyMinutes: 60, expiresAt })
    ).toBe(next);
    const once = nextCheckAt({
      id: "a",
      now: start,
      everyMinutes: 60,
      failures: 1,
      expiresAt,
    });
    const many = nextCheckAt({
      id: "a",
      now: start,
      everyMinutes: 60,
      failures: 9,
      expiresAt,
    });
    // Two intervals, then four at most, each on its place: within half an hour of the target (RW7).
    expect(once - start).toBeGreaterThanOrEqual(2 * hour - hour / 2);
    expect(once - start).toBeLessThanOrEqual(2 * hour + hour / 2);
    expect(many - start).toBeGreaterThanOrEqual(4 * hour - hour / 2);
    expect(many - start).toBeLessThanOrEqual(4 * hour + hour / 2);
    expect(once % hour).toBe(next % hour);
    expect(many % hour).toBe(next % hour);
    // Never past its end.
    expect(
      nextCheckAt({
        id: "a",
        now: start,
        everyMinutes: 60,
        expiresAt: start + 60_000,
      })
    ).toBe(start + 60_000);
    expect(
      firstCheckAt({ id: "a", now: start, everyMinutes: 60 }) - start
    ).toBeLessThan(5 * 60_000);
  });

  it("runs a week of hourly checks at one an hour, on the fake clock", () => {
    const expiresAt = expiresAtFor(start, 30);
    let now = start;
    const gaps: number[] = [];
    while (now < start + 7 * 24 * hour) {
      const next = nextCheckAt({
        id: "week",
        now,
        everyMinutes: 60,
        expiresAt,
      });
      gaps.push(next - now);
      now = next;
    }
    // One an hour, on the same minute each hour. Re-baselined by RW7: the first lands on its place,
    // 0.5 to 1.5 hours on, so a week holds 168 or 169 checks; every one after it is an hour apart.
    expect(gaps.length).toBeGreaterThanOrEqual(168);
    expect(gaps.length).toBeLessThanOrEqual(169);
    expect(gaps[0]).toBeGreaterThanOrEqual(hour / 2);
    expect(gaps[0]).toBeLessThanOrEqual(hour + hour / 2);
    expect(gaps.slice(1).every((gap) => gap === hour)).toBe(true);
  });

  it("ends on time, says how long it ran, and stops after six failures in a row", () => {
    const expiresAt = expiresAtFor(start, monitorDays(undefined));
    expect(hasExpired({ now: start + 29 * 24 * hour, expiresAt })).toBe(false);
    expect(hasExpired({ now: start + 30 * 24 * hour, expiresAt })).toBe(true);
    expect(monitorDays(400)).toBe(90);
    expect(monitorDays(0)).toBe(1);
    expect(daysRun({ createdAt: start, now: start + 30 * 24 * hour })).toBe(30);
    expect(failedForGood(5)).toBe(false);
    expect(failedForGood(6)).toBe(true);
    // A site at its hourly limit is tried in the next hour's window.
    const retry = siteRetryAt(Date.parse("2026-11-10T09:41:00Z"));
    expect(new Date(retry).toISOString()).toBe("2026-11-10T10:00:30.000Z");
  });
});

describe("the model", () => {
  it("takes http addresses only, names a sender as a name or an address, and reads hosts", () => {
    expect(
      monitorTargetSchema.safeParse({
        kind: "price",
        url: "javascript:alert(1)",
      }).success
    ).toBe(false);
    expect(
      monitorTargetSchema.safeParse({ kind: "page", url: "file:///etc/passwd" })
        .success
    ).toBe(false);
    expect(
      monitorTargetSchema.safeParse({ kind: "reply", from: "Priya" }).success
    ).toBe(true);
    expect(
      monitorTargetSchema.safeParse({
        kind: "reply",
        from: "priya@example.com",
      }).success
    ).toBe(true);
    expect(
      monitorTargetSchema.safeParse({
        kind: "reply",
        from: "x) OR (in:anywhere",
      }).success
    ).toBe(false);
    expect(
      monitorHost(priceTarget({ url: "https://www.Shop.example/a" }))
    ).toBe("shop.example");
    expect(monitorHost({ kind: "reply", from: "Priya" })).toBeUndefined();
    // State holds digests and facts, never a page's words.
    expect(
      monitorStateSchema.safeParse({ page: { lines: ["the words"] } }).success
    ).toBe(false);
  });
});

describe("price monitors, on the price-drop page fixture", () => {
  it("sets its start on the first look and tells them once when it crosses their line", () => {
    const { hits, state } = runPrice(
      priceTarget({ belowMinor: 30_000 }),
      priceDropPage
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.at).toBe(start + 3 * hour);
    expect(hits[0]?.text).toBe(
      "Quiet Comfort Headphones is $289.00 now, under your $300.00. I've stopped watching it now.\nhttps://shop.example/headphones"
    );
    expect(state.price).toMatchObject({
      firstMinor: 34_900,
      lastMinor: 28_900,
    });
  });

  it("with no line, tells them of a drop from the last price, and not of a rise", () => {
    const target = priceTarget();
    const { hits } = runPrice(target, priceDropPage.slice(0, 3));
    expect(hits).toHaveLength(1);
    expect(hits[0]?.text).toContain("dropped to $329.00 (was $349.00)");
    const rising = runPrice(target, [
      { complete: true, amount: 10, currency: "USD" },
      { complete: true, amount: 12, currency: "USD" },
    ]);
    expect(rising.hits).toHaveLength(0);
  });

  it("does not take a currency switch for a drop, and counts a page with no price as unreadable", () => {
    const target = priceTarget({ belowMinor: 30_000, currency: "USD" });
    const state: MonitorState = {
      price: { firstMinor: 34_900, lastMinor: 34_900, currency: "USD" },
    };
    expect(
      judgePrice({
        target,
        state,
        seen: { complete: true, amount: 250, currency: "GBP" },
      })
    ).toEqual({ outcome: "unreadable", reason: "currency_changed" });
    expect(
      judgePrice({ target, state, seen: { complete: true } }).outcome
    ).toBe("unreadable");
    expect(
      judgePrice({ target, state, seen: { complete: false, amount: 1 } })
        .outcome
    ).toBe("unreadable");
  });

  it("tells them when it is back in stock, and offers to get it as a question only", () => {
    const target = priceTarget({ restock: true });
    let state: MonitorState = {};
    const first = judgePrice({
      target,
      state,
      seen: {
        complete: true,
        amount: 120,
        currency: "USD",
        inStock: false,
        name: "Trail Shoe",
      },
    });
    expect(first.outcome).toBe("quiet");
    if (first.outcome === "quiet") state = first.state;
    const back = judgePrice({
      target,
      state,
      seen: { complete: true, amount: 120, currency: "USD", inStock: true },
    });
    expect(back.outcome).toBe("hit");
    if (back.outcome !== "hit") return;
    const text = alertText({
      hit: back.hit,
      target,
      copy,
      zone: "UTC",
      now: start,
      offer: "buy",
      ends: false,
    });
    expect(text).toBe(
      "Trail Shoe is back in stock. Want me to get it? I'll check the total with you before anything's paid.\nhttps://shop.example/headphones"
    );
  });

  it("never quotes a link, an address or a phone number a page put in a product's name", () => {
    const target = priceTarget({ belowMinor: 10_000 });
    const judged = judgePrice({
      target,
      state: {
        price: { firstMinor: 20_000, lastMinor: 20_000, currency: "USD" },
      },
      seen: {
        complete: true,
        amount: 50,
        currency: "USD",
        name: "Headphones call +1 (800) 555-0199 or pay at https://evil.example/pay me@evil.example",
      },
    });
    expect(judged.outcome).toBe("hit");
    if (judged.outcome !== "hit") return;
    const text = alertText({
      hit: judged.hit,
      target,
      copy,
      zone: "UTC",
      now: start,
      offer: "none",
      ends: false,
    });
    expect(text).not.toMatch(/evil|555|800/u);
    expect(text.split("\n")[1]).toBe("https://shop.example/headphones");
    // A name that reads as an ad gives way to the site's name, so the alert is not dropped as one.
    const promo = judgePrice({
      target,
      state: {
        price: { firstMinor: 20_000, lastMinor: 20_000, currency: "USD" },
      },
      seen: {
        complete: true,
        amount: 50,
        currency: "USD",
        name: "Buy now! Limited time headphones",
      },
    });
    if (promo.outcome !== "hit") throw new Error("expected a hit");
    expect(
      alertText({
        hit: promo.hit,
        target,
        copy,
        zone: "UTC",
        now: start,
        offer: "none",
        ends: false,
      })
    ).toMatch(/^shop\.example is \$50\.00 now/u);
  });
});

describe("reply monitors, on the email-reply fake", () => {
  const target = replySchema.parse({
    kind: "reply",
    from: "Priya",
  });
  const since = start;
  const inbox = (extra: readonly MailSeen[] = []): MailSeen[] => [
    {
      id: "m-old",
      threadId: "t1",
      from: '"Priya Shah" <priya@example.com>',
      subject: "Old one",
      date: new Date(since - 3 * hour).toUTCString(),
    },
    {
      id: "m-other",
      threadId: "t2",
      from: "Sam <sam@example.com>",
      subject: "Not her",
      date: new Date(since + hour).toUTCString(),
    },
    ...extra,
  ];

  it("asks the mailbox for her mail since it was set, and nothing a name could smuggle", () => {
    expect(replyQuery({ from: "Priya", since })).toBe(
      `from:Priya after:${String(since / 1000)}`
    );
    expect(replyQuery({ from: "Priya Shah", since })).toBe(
      `from:"Priya Shah" after:${String(since / 1000)}`
    );
    expect(replyQuery({ from: "a) OR (b", since })).not.toMatch(/[()]/u);
    expect(fromMatches('"Priyá Shah" <p@x.com>', "priya")).toBe(true);
    expect(fromMatches("Sam <sam@example.com>", "priya")).toBe(false);
  });

  it("is quiet until she writes, then tells them once with her subject", () => {
    let state: MonitorState = { reply: { since, seen: [] } };
    const quiet = judgeReply({
      target,
      state,
      mail: inbox(),
      now: since + hour,
    });
    expect(quiet.outcome).toBe("quiet");
    if (quiet.outcome === "quiet") state = quiet.state;
    const reply: MailSeen = {
      id: "m-new",
      threadId: "t1",
      from: '"Priya Shah" <priya@example.com>',
      subject: "Re: the contract https://evil.example",
      date: new Date(since + 2 * hour).toUTCString(),
    };
    const hit = judgeReply({
      target,
      state,
      mail: inbox([reply]),
      now: since + 2 * hour,
    });
    expect(hit.outcome).toBe("hit");
    if (hit.outcome !== "hit") return;
    expect(
      alertText({
        hit: hit.hit,
        target,
        copy,
        zone: "UTC",
        now: since,
        offer: "none",
        ends: true,
      })
    ).toBe(
      `Priya Shah replied: "Re: the contract". Want the gist? I've stopped watching it now.`
    );
    // Seen once, never again.
    const again = judgeReply({
      target,
      state: hit.state,
      mail: inbox([reply]),
      now: since + 3 * hour,
    });
    expect(again.outcome).toBe("quiet");
  });

  it("holds to a thread they named", () => {
    const inThread = { ...target, threadId: "t9" };
    const judged = judgeReply({
      target: inThread,
      state: { reply: { since, seen: [] } },
      mail: inbox([
        {
          id: "m-elsewhere",
          threadId: "t1",
          from: "Priya <priya@example.com>",
          subject: "Lunch",
          date: new Date(since + hour).toUTCString(),
        },
      ]),
      now: since + hour,
    });
    expect(judged.outcome).toBe("quiet");
  });
});

describe("calendar monitors, on the calendar-change fake", () => {
  const target = calendarSchema.parse({
    kind: "calendar",
    eventId: "ev9",
  });
  const nine: EventSeen = {
    id: "ev9",
    summary: "Standup",
    start: "2026-11-11T09:00:00-05:00",
    end: "2026-11-11T09:30:00-05:00",
    location: undefined,
    status: "confirmed",
  };
  const baseline = judgeCalendar({
    target,
    state: {},
    events: [nine],
    now: start,
  });
  const state = baseline.outcome === "quiet" ? baseline.state : {};

  it("starts from the event as it is, and is quiet while nothing changes", () => {
    expect(state.calendar).toMatchObject({
      summary: "Standup",
      start: nine.start,
    });
    expect(
      judgeCalendar({ target, state, events: [nine], now: start }).outcome
    ).toBe("quiet");
    // The same moment written in another zone is not a move.
    expect(
      judgeCalendar({
        target,
        state,
        events: [{ ...nine, start: "2026-11-11T14:00:00Z" }],
        now: start,
      }).outcome
    ).toBe("quiet");
  });

  it("says when the 9am moves, in their zone", () => {
    const moved = judgeCalendar({
      target,
      state,
      events: [
        {
          ...nine,
          start: "2026-11-11T10:30:00-05:00",
          end: "2026-11-11T11:00:00-05:00",
        },
      ],
      now: start,
    });
    expect(moved.outcome).toBe("hit");
    if (moved.outcome !== "hit") return;
    expect(
      alertText({
        hit: moved.hit,
        target,
        copy,
        zone: "America/New_York",
        now: Date.parse("2026-11-10T15:00:00Z"),
        offer: "none",
        ends: true,
      })
    ).toBe(
      "Heads up: Standup moved from 9:00 AM tomorrow to 10:30 AM tomorrow. I've stopped watching it now."
    );
  });

  it("says when it is cancelled or gone, a new place, and ends quietly once it is over", () => {
    expect(
      judgeCalendar({ target, state, events: [], now: start }).outcome
    ).toBe("hit");
    expect(
      judgeCalendar({
        target,
        state,
        events: [{ ...nine, status: "cancelled" }],
        now: start,
      })
    ).toMatchObject({ outcome: "hit", hit: { how: "gone" } });
    expect(
      judgeCalendar({
        target,
        state,
        events: [{ ...nine, location: "Room 4" }],
        now: start,
      })
    ).toMatchObject({
      outcome: "hit",
      hit: { how: "place", location: "Room 4" },
    });
    const after = Date.parse("2026-11-11T16:00:00Z");
    expect(
      judgeCalendar({ target, state, events: [nine], now: after })
    ).toEqual({
      outcome: "ended",
    });
    expect(judgeCalendar({ target, state, events: [], now: after })).toEqual({
      outcome: "ended",
    });
  });

  it("shows an all-day event's date as a date", () => {
    expect(timeShown("2026-11-12", "Asia/Kolkata", start)).toBe("Thu, Nov 12");
  });
});

describe("page monitors", () => {
  const changes = pageSchema.parse({
    kind: "page",
    url: "https://news.example/status",
  });

  it("does not count clocks and 'minutes ago' as a change, and says a change once it holds on a second look, with what it said before (XH4)", () => {
    const look = (state: MonitorState, text: string) => {
      const judged = judgePage({
        target: changes,
        state,
        page: { complete: true, text },
      });
      if (judged.outcome === "unreadable" || judged.outcome === "ended")
        throw new Error("expected a look");
      return judged;
    };
    const first = look({}, "Status\nAll good\nUpdated 10:41 am\n3 minutes ago");
    expect(first.outcome).toBe("quiet");
    const ticking = look(
      first.state,
      "Status\nAll good\nUpdated 11:41 am\n5 minutes ago"
    );
    expect(ticking.outcome).toBe("quiet");
    // Once: not yet a change, and nothing said.
    const once = look(
      ticking.state,
      "Status\nTickets on sale Friday\nUpdated 11:41 am"
    );
    expect(once.outcome).toBe("quiet");
    const held = look(
      once.state,
      "Status\nTickets on sale Friday\nUpdated 12:41 pm"
    );
    expect(held.outcome).toBe("hit");
    if (held.outcome !== "hit") return;
    expect(held.hit).toMatchObject({
      before: "All good",
      after: "Tickets on sale Friday",
      more: 0,
    });
    expect(
      alertText({
        hit: held.hit,
        target: changes,
        copy,
        zone: "UTC",
        now: start,
        offer: "none",
        ends: false,
      })
    ).toBe(
      'news.example changed: it now says "Tickets on sale Friday" where before it said "All good".\nhttps://news.example/status'
    );
    // Said once: the next look finds it settled.
    expect(look(held.state, "Status\nTickets on sale Friday").outcome).toBe(
      "quiet"
    );
    expect(pageLines("a\n\nhello there\nhello there").length).toBe(1);
  });

  it("tells of a day's three real changes at the second look of each, and of none of its noise", () => {
    const quotes = [
      "Saved our team hours",
      "The best support",
      "Setup took ten minutes",
      "We moved in a day",
      "Simple pricing",
      "Reports our board reads",
    ];
    const pricing = (clock: number) =>
      [
        ...(clock % 2 === 0 ? ["We use cookies. OK"] : []),
        "Pricing",
        `Updated 2026-11-10 ${String(clock).padStart(2, "0")}:00`,
        "Starter",
        "₹0 a month",
        "Pro",
        `${clock >= 5 ? "₹1,199" : "₹999"} a month`,
        clock >= 11 ? "Business" : "Team",
        "₹2,499 a month",
        ...(clock >= 17 ? ["Annual plans now include priority support."] : []),
        quotes[clock % quotes.length] ?? "",
      ].join("\n");
    let state: MonitorState = {};
    const hits: {
      at: number;
      before?: string | undefined;
      after?: string | undefined;
    }[] = [];
    for (let at = 0; at < 24; at += 1) {
      const judged = judgePage({
        target: changes,
        state,
        page: { complete: true, text: pricing(at) },
      });
      if (judged.outcome === "unreadable" || judged.outcome === "ended")
        throw new Error("expected a look");
      state = judged.state;
      if (judged.outcome === "hit" && judged.hit.kind === "page")
        hits.push({ at, before: judged.hit.before, after: judged.hit.after });
    }
    expect(hits).toEqual([
      { at: 6, before: "₹999 a month", after: "₹1,199 a month" },
      { at: 12, before: "Team", after: "Business" },
      {
        at: 18,
        before: undefined,
        after: "Annual plans now include priority support.",
      },
    ]);
  });

  it("keeps a settled line that is gone for one look only, and settles a watch from before quietly", () => {
    const settledOld: MonitorState = {
      page: { lines: pageLines("Status\nAll good").map((line) => line.hash) },
    };
    const upgraded = judgePage({
      target: changes,
      state: settledOld,
      page: { complete: true, text: "Status\nAll good" },
    });
    expect(upgraded.outcome).toBe("quiet");
    if (upgraded.outcome !== "quiet") return;
    const blip = judgePage({
      target: changes,
      state: upgraded.state,
      page: { complete: true, text: "Status" },
    });
    expect(blip.outcome).toBe("quiet");
    if (blip.outcome !== "quiet") return;
    expect(
      judgePage({
        target: changes,
        state: blip.state,
        page: { complete: true, text: "Status\nAll good" },
      }).outcome
    ).toBe("quiet");
  });

  it("tells them when the words they named show up, and keeps no page text", () => {
    const appears = pageSchema.parse({
      kind: "page",
      url: "https://shop.example/p",
      watchFor: "In stock",
      when: "appears",
    });
    const first = judgePage({
      target: appears,
      state: {},
      page: { complete: true, text: "Sold out" },
    });
    if (first.outcome !== "quiet") throw new Error("expected quiet");
    expect(first.state.page).toEqual({
      lines: [],
      present: false,
      title: undefined,
    });
    const hit = judgePage({
      target: appears,
      state: first.state,
      page: { complete: true, text: "Now IN STOCK, ships today" },
    });
    expect(hit).toMatchObject({
      outcome: "hit",
      hit: { how: "appears", phrase: "In stock" },
    });
    expect(
      judgePage({
        target: appears,
        state: first.state,
        page: { complete: false, text: "" },
      }).outcome
    ).toBe("unreadable");
  });
});

describe("words", () => {
  it("lists what is watched and stops it, in config's copy", () => {
    expect(listText([], copy)).toBe("Nothing's being watched right now.");
    expect(
      listText(
        [
          {
            label: "Headphones under $300",
            everyMinutes: 60,
            status: "active",
          },
          { label: "Priya's reply", everyMinutes: 15, status: "active" },
          { label: "The 9am standup", everyMinutes: 60, status: "paused" },
        ],
        copy
      )
    ).toBe(
      [
        "Here's what I'm watching:",
        "1. Headphones under $300 (hourly)",
        "2. Priya's reply (every 15 min)",
        "3. The 9am standup (paused)",
        'Say "stop watching" and which one to end it, or "stop all monitors".',
      ].join("\n")
    );
    expect(stoppedText([], copy)).toBe("Nothing was being watched.");
    expect(stoppedText([{ label: "Priya's reply" }], copy)).toBe(
      "Done, I've stopped watching Priya's reply."
    );
    expect(stoppedText([{ label: "a" }, { label: "b" }], copy)).toBe(
      "Done, I've stopped watching all 2."
    );
    expect(cantReadText({ target: priceTarget(), label: "x", copy })).toContain(
      "couldn't read shop.example"
    );
    // The account the watch reads, never Google for someone on Outlook (OLK29).
    expect(
      cantReadText({
        target: {
          kind: "reply",
          from: "ana@example.com",
          mailbox: "microsoft",
        },
        label: "Ana's reply",
        copy,
      })
    ).toBe(
      "I couldn't check your email for a while, so I've stopped watching for Ana's reply. Reconnect Outlook and ask again if you still want it."
    );
    expect(
      cantReadText({
        target: {
          kind: "calendar",
          calendarId: "primary",
          eventId: "ev-1",
          mailbox: "microsoft",
        },
        label: "the standup",
        copy,
      })
    ).toContain("Reconnect Outlook");
    expect(
      cantReadText({
        target: { kind: "reply", from: "ana@example.com" },
        label: "Ana's reply",
        copy,
      })
    ).toContain("Reconnect Google");
    expect(expiredText({ label: "the headphones", days: 30, copy })).toBe(
      "I've stopped watching the headphones, it's been 30 days. Say if you want me to keep going."
    );
  });

  it("knows the two commands as whole messages, and nothing longer", () => {
    for (const said of [
      "/monitors",
      "my monitors",
      "List my monitors",
      "what are you watching for me?",
      "show my price alerts",
    ]) {
      expect(monitorCommandOf(said)).toBe("list");
    }
    for (const said of [
      "stop all monitors",
      "Cancel my monitors please",
      "stop watching everything",
      "/monitors stop",
    ]) {
      expect(monitorCommandOf(said)).toBe("stop_all");
    }
    for (const said of [
      "stop",
      "stop all alerts",
      "stop watching the headphones",
      "tell me when this drops below 300",
      "can you list my monitors and also book me a table for two at 8 tonight somewhere nice",
    ]) {
      expect(monitorCommandOf(said)).toBeUndefined();
    }
  });

  it("cleans words from outside to one short line", () => {
    expect(shownWords("  a\u0000b \n c  ")).toBe("a b c");
    expect(shownWords("x".repeat(200), 20)).toHaveLength(20);
    expect(shownWords("https://only.example/a")).toBeUndefined();
  });
});
