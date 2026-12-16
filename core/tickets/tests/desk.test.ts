/**
 * The ticket desk on the sellers' made-up replicas (field round 2, C2; TAT1, TAT2, TAT4, TAT5): a
 * hold stops at the press that pays with the seats, every fee and the total in the question; the
 * buy holds again, presses through a gate bound to that yes, and calls it bought only on the
 * confirmation page's proof, with the tickets in the chat and a reminder planned. Nothing is
 * pressed without the yes it was asked with: other seats, a fee that appeared, the same yes twice,
 * a press whose answer was lost. Made-up shows, made-up sites, nothing leaves the process.
 */
import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import { MemoryBookingLedger } from "@core/bookings/ledger";
import type { PlannedReminder } from "@core/bookings/reminders";
import { sellerById } from "@core/tickets/sellers";
import { ticketSiteProfiles } from "@core/tickets/sites/profiles";
import {
  TicketDesk,
  pressMatchesYes,
  ticketQuestion,
} from "@core/tickets/desk";
import type { BuyResult, HoldResult, TicketHands } from "@core/tickets/desk";
import type { TicketPress } from "@core/tickets/sites/hold";
import { replicaHands } from "@tests/helpers/ticket-hands";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const now = Date.parse("2026-12-01T12:00:00Z");

const profileOf = (id: string) => {
  const found = ticketSiteProfiles().find((one) => one.id === id);
  if (!found) throw new Error(id);
  return found;
};

function deskWith(hands: TicketHands | undefined) {
  const ledger = new MemoryBookingLedger();
  const reminders: PlannedReminder[][] = [];
  const desk = new TicketDesk({
    ledger,
    now: () => now,
    newId: () => "booking-1",
    reminders: (change) => {
      reminders.push([...change.add]);
      return Promise.resolve();
    },
    hands,
    details: { email: "sam@example.com", phone: "+15555550123" },
  });
  return { desk, ledger, reminders };
}

function held(result: HoldResult) {
  if (result.kind !== "held")
    throw new Error(`expected held, got ${result.kind}`);
  return result;
}

function isKind<K extends BuyResult["kind"]>(
  result: BuyResult,
  kind: K
): result is Extract<BuyResult, { kind: K }> {
  return result.kind === kind;
}

function as<K extends BuyResult["kind"]>(result: BuyResult, kind: K) {
  if (!isKind(result, kind))
    throw new Error(`expected ${kind}, got ${result.kind}`);
  return result;
}

const sellers = ["fandango", "pvr-inox", "ticketek", "eventbrite"] as const;

describe.each(sellers)("%s through the ticket desk", (id) => {
  it("holds with every fee shown, buys only on the yes to that question, proves it and plans a reminder", async () => {
    const profile = profileOf(id);
    const { hands, commits, show } = replicaHands(profile);
    const { desk, ledger, reminders } = deskWith(hands);

    const hold = held(await desk.hold(show, ctl));
    expect(commits()).toEqual([]);
    // The question built from the call alone says what the checkout page said, fees and all.
    const seller = sellerById(profile.seller);
    if (!seller) throw new Error("no seller");
    const question = ticketQuestion({ show, seller, yes: hold.yes });
    expect(question.filter((_line, index) => index !== 1)).toEqual(
      hold.lines.filter((_line, index) => index !== 1)
    );
    for (const label of hold.yes.seats) expect(question[1]).toContain(label);
    expect(hold.lines.join(" ")).toMatch(/booking fee/iu);
    expect(hold.lines.at(-1)).toMatch(/^Buy them on .+ for .+\?$/u);

    const bought = as(
      await desk.buy(
        {
          ownerRef: "user-1",
          show,
          yes: { ...hold.yes, approvalId: "call-1" },
        },
        ctl
      ),
      "bought"
    );
    expect(bought.record).toMatchObject({
      vertical: "event",
      status: "confirmed",
      confirmationCode: "TKT4202X7",
      partySize: 2,
    });
    expect(bought.lines.join(" ")).toContain("order TKT4202X7");
    expect(commits().length).toBeGreaterThan(0);
    expect(await ledger.record("booking-1")).toMatchObject({
      status: "confirmed",
    });
    // A reminder before the show, planned through the schedules' path.
    expect(bought.reminders).toBeGreaterThan(0);
    expect(reminders[0]?.[0]?.lines[0]).toMatch(/^Reminder: /u);
    expect(bought.calendar?.attendees).toEqual([]);

    // The same yes again is read back and never pressed again.
    const pressed = commits().length;
    expect(
      await desk.buy(
        {
          ownerRef: "user-1",
          show,
          yes: { ...hold.yes, approvalId: "call-1" },
        },
        ctl
      )
    ).toEqual({ kind: "already", recordId: "booking-1" });
    expect(commits()).toHaveLength(pressed);
  });

  it("presses nothing when the checkout no longer shows what the yes was to", async () => {
    const profile = profileOf(id);
    const { hands, state, commits, show } = replicaHands(profile);
    const { desk } = deskWith(hands);
    const hold = held(await desk.hold(show, ctl));

    // A total the person never saw.
    const cheaper = {
      ...hold.yes,
      total: {
        ...hold.yes.total,
        amountMinor: hold.yes.total.amountMinor - 100,
      },
      approvalId: "call-2",
    };
    as(
      await desk.buy({ ownerRef: "user-1", show, yes: cheaper }, ctl),
      "ask_again"
    );

    // A fee that appeared between the hold and the buy.
    state.faults.push("surprise_fee");
    const again = as(
      await desk.buy(
        {
          ownerRef: "user-1",
          show,
          yes: { ...hold.yes, approvalId: "call-3" },
        },
        ctl
      ),
      "ask_again"
    );
    expect(again.lines.join(" ")).toMatch(/facility charge/iu);
    // The press that pays was never made.
    const pay = profile.flows.checkout.steps.at(-1);
    const payLabel = pay !== undefined && "at" in pay ? pay.at.name : undefined;
    expect(commits().filter((name) => name === payLabel)).toEqual([]);
  });
});

describe("the ticket desk's gate", () => {
  it("never presses a second time when the press's answer was lost", async () => {
    const profile = profileOf("fandango");
    const { hands, state, commits, show } = replicaHands(profile);
    const { desk } = deskWith(hands);
    const hold = held(await desk.hold(show, ctl));
    state.faults.push("press_lost");
    const yes = { ...hold.yes, approvalId: "call-4" };
    expect(await desk.buy({ ownerRef: "user-1", show, yes }, ctl)).toEqual({
      kind: "unclear",
      reason: "press_lost",
    });
    expect(await desk.buy({ ownerRef: "user-1", show, yes }, ctl)).toEqual({
      kind: "unclear",
      reason: "pressed_before",
    });
    expect(commits()).toHaveLength(1);
  });

  it("refuses a press on a page whose total is not the yes's", () => {
    const profile = profileOf("fandango");
    const text = "Seats F8, F9\nTotal $40.38";
    const press: TicketPress = {
      action: { type: "click", ref: "e1" },
      target: {
        role: "button",
        name: "Pay now",
        origin: "https://fandango.tickets.example",
        enabled: true,
        pageText: text,
      },
      page: {
        url: "https://fandango.tickets.example/checkout",
        title: "Checkout",
        text,
        lines: text,
        elements: [],
        signals: {
          captcha: false,
          twoFactor: false,
          login: false,
          blocked: false,
          legalNotice: false,
          canvas: false,
        },
        fingerprint: "f1",
      },
    };
    const yes = {
      approvalId: "call-5",
      seats: ["F8", "F9"],
      fees: [],
      total: { amountMinor: 4038, currency: "USD" },
    };
    expect(
      pressMatchesYes(press, { action: "buy", seller: "fandango", yes }, "USD")
    ).toBe(true);
    expect(
      pressMatchesYes(
        press,
        {
          action: "buy",
          seller: "fandango",
          yes: { ...yes, total: { amountMinor: 3900, currency: "USD" } },
        },
        "USD"
      )
    ).toBe(false);
    expect(
      pressMatchesYes(
        press,
        {
          action: "buy",
          seller: "fandango",
          yes: { ...yes, seats: ["F8", "G1"] },
        },
        "USD"
      )
    ).toBe(false);
    expect(profile.currency).toBe("USD");
  });

  it("hands BookMyShow and a walled cinema over with their link and why, and every seller with no browser here", async () => {
    const { desk } = deskWith(undefined);
    const base = {
      page: "https://in.bookmyshow.example/event",
      title: "Sample Film",
      venueName: "Sample Hall",
      at: "2026-12-05T19:30",
      count: 2,
      timeZone: "Asia/Kolkata",
    };
    const bookMyShow = await desk.hold({ ...base, seller: "bookmyshow" }, ctl);
    expect(bookMyShow).toMatchObject({ kind: "link", link: base.page });
    expect(bookMyShow.kind === "link" ? bookMyShow.why : "").toContain(
      "BookMyShow blocks automated browsers"
    );
    expect(await desk.hold({ ...base, seller: "amc" }, ctl)).toMatchObject({
      kind: "link",
    });
    const noBrowser = await desk.hold({ ...base, seller: "fandango" }, ctl);
    expect(noBrowser.kind === "link" ? noBrowser.why : "").toContain(
      "from here yet"
    );
  });
});

async function boughtOn(id: string) {
  const profile = profileOf(id);
  const on = replicaHands(profile);
  const { desk, ledger, reminders } = deskWith(on.hands);
  const hold = held(await desk.hold(on.show, ctl));
  const bought = as(
    await desk.buy(
      {
        ownerRef: "user-1",
        show: on.show,
        yes: { ...hold.yes, approvalId: "call-6" },
      },
      ctl
    ),
    "bought"
  );
  // The replica's order page, where its tickets and its cancel are.
  const record = {
    ...bought.record,
    howToChange: {
      ...bought.record.howToChange,
      link: `https://${profile.id}.tickets.example/order`,
    },
  };
  return { ...on, desk, ledger, reminders, record };
}

describe("a ticket cancel", () => {
  it("cancels on the seller's order page after its own yes, proved by the page", async () => {
    const { desk, ledger, commits, record } = await boughtOn("fandango");
    const pressed = commits().length;
    const result = await desk.cancel({ record, approvalId: "call-7" }, ctl);
    expect(result).toMatchObject({
      kind: "cancelled",
      lines: ["Cancelled: Sample Film at Sample Hall, order TKT4202X7."],
    });
    expect(commits().length).toBeGreaterThan(pressed);
    expect(await ledger.record("booking-1")).toMatchObject({
      status: "cancelled",
    });
  });

  it("says how where the seller does not let a person cancel, pressing nothing", async () => {
    const { desk, commits, record } = await boughtOn("ticketek");
    const pressed = commits().length;
    const result = await desk.cancel({ record, approvalId: "call-8" }, ctl);
    expect(result).toMatchObject({
      kind: "after_sale",
      answer: { can: false },
    });
    expect(commits()).toHaveLength(pressed);
  });
});

/** Eight runs of one call at once, as a replayed step or a doubled delivery would start them. */
const eight = <T>(run: () => Promise<T>) =>
  Promise.all(Array.from({ length: 8 }, run));

describe("one ticket yes run eight times at once presses once (F2Y7d, CRT1)", () => {
  it("buys once: the presses of one buy, and the seven others press nothing", async () => {
    const once = replicaHands(profileOf("fandango"));
    const alone = deskWith(once.hands);
    const hold = held(await alone.desk.hold(once.show, ctl));
    const yes = { ...hold.yes, approvalId: "call-1" };
    as(
      await alone.desk.buy({ ownerRef: "user-1", show: once.show, yes }, ctl),
      "bought"
    );
    const onePress = once.commits().length;

    const many = replicaHands(profileOf("fandango"));
    const { desk } = deskWith(many.hands);
    const results = await eight(() =>
      desk.buy({ ownerRef: "user-1", show: many.show, yes }, ctl)
    );
    // The replica serves one page to every run, so the winner's proof may read another run's
    // page; what counts is that the seven others pressed nothing.
    expect(
      results.filter(
        (one) => one.kind === "unclear" && one.reason === "pressed_before"
      )
    ).toHaveLength(7);
    expect(many.commits()).toHaveLength(onePress);
  });

  it("cancels once", async () => {
    const { desk, commits, record } = await boughtOn("fandango");
    const pressed = commits().length;
    const results = await eight(() =>
      desk.cancel({ record, approvalId: "call-7" }, ctl)
    );
    expect(results.filter((one) => one.kind === "cancelled")).toHaveLength(1);
    const alone = await boughtOn("fandango");
    const before = alone.commits().length;
    await alone.desk.cancel(
      { record: alone.record, approvalId: "call-7" },
      ctl
    );
    expect(commits().length - pressed).toBe(alone.commits().length - before);
  });
});
