/**
 * Every market site's recipe on its own made-up replica (decision RSV5): book, change and cancel,
 * each ending in the page's own proof, and the faults real sites throw (the slot is gone, a
 * deposit is asked, the form changed, a one-time code or a login is needed), none of which
 * presses anything. The reminder and the receipt come from the booking lifecycle's own functions.
 */
import { describe, expect, it } from "vitest";
import type { Ctl } from "../../../ports/common";
import type { Money } from "../../../ports/booking/offers";
import { proofOfCancelPage, proofOfPage } from "../../proof";
import { planReminders } from "../../reminders";
import { receiptFor } from "../../receipts";
import { flowsOf } from "../profile";
import type { SiteFlowName, SiteProfile } from "../profile";
import type { SiteOutcome } from "../driver";
import { siteProfiles } from "../profiles";
import {
  marketProfileForSite,
  marketSiteLabels,
  marketSiteProfiles,
} from "../market-profiles";
import type { MarketSiteId } from "../market-profiles";
import { runSiteFlow } from "../driver";
import { bookingReplica } from "@tests/helpers/booking-replica";
import type { Replica, ReplicaFault } from "@tests/helpers/booking-replica";
import { recordOf, testNow } from "@tests/helpers/market-booking";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

const sites: Readonly<
  Record<
    MarketSiteId,
    {
      readonly codeWords: string;
      readonly codePrefix: string;
      readonly money: string;
      readonly currency: string;
      readonly zone: string;
    }
  >
> = {
  yelp: {
    codeWords: "Confirmation number",
    codePrefix: "YLP",
    money: "$",
    currency: "USD",
    zone: "America/New_York",
  },
  "toast-local": {
    codeWords: "Confirmation number",
    codePrefix: "TST",
    money: "$",
    currency: "USD",
    zone: "America/Chicago",
  },
  doordash: {
    codeWords: "Reservation number",
    codePrefix: "DD",
    money: "$",
    currency: "USD",
    zone: "America/Los_Angeles",
  },
  district: {
    codeWords: "Booking ID",
    codePrefix: "DST",
    money: "₹",
    currency: "INR",
    zone: "Asia/Kolkata",
  },
  magicpin: {
    codeWords: "Booking ID",
    codePrefix: "MP",
    money: "₹",
    currency: "INR",
    zone: "Asia/Kolkata",
  },
  nowbookit: {
    codeWords: "Booking reference",
    codePrefix: "NBI",
    money: "A$",
    currency: "AUD",
    zone: "Australia/Sydney",
  },
  resdiary: {
    codeWords: "Booking reference",
    codePrefix: "RD",
    money: "A$",
    currency: "AUD",
    zone: "Australia/Melbourne",
  },
};

const venue = "Sample Bistro";

function profileOf(id: MarketSiteId): SiteProfile {
  const profile = marketSiteProfiles().find((one) => one.id === id);
  if (!profile) throw new Error(`no profile ${id}`);
  return profile;
}

function replicaOf(id: MarketSiteId, faults: readonly ReplicaFault[] = []) {
  const profile = profileOf(id);
  const replica = bookingReplica({
    profile,
    labels: marketSiteLabels[id],
    venue,
    codeWords: sites[id].codeWords,
    codePrefix: sites[id].codePrefix,
    money: sites[id].money,
  });
  replica.faults = new Set(faults);
  return { profile, replica };
}

async function run(
  id: MarketSiteId,
  replica: Replica,
  flow: SiteFlowName,
  start: string,
  at: string,
  options: {
    readonly deposit?: Money;
    readonly noShowFee?: Money;
    readonly mayShare?: boolean;
  } = {}
): Promise<SiteOutcome> {
  const profile = profileOf(id);
  return runSiteFlow(
    {
      port: replica.port,
      sessionId: "session-1",
      ctl,
      profile,
      flow,
      start,
      values: {
        party_size: profile.partyLabel(2),
        day: profile.dayValue(at),
        time: profile.slotLabel(at),
        choice: profile.slotLabel(at),
        first_name: "Sam",
        last_name: "Sample",
        email: "sam@example.invalid",
        phone: "+15550100000",
      },
      binding: {
        action: flow,
        venueName: venue,
        at,
        partySize: 2,
        deposit: options.deposit,
        noShowFee: options.noShowFee,
        approvalId: `approval-${flow}`,
      },
      mayShare: () => options.mayShare ?? true,
      mayGo: (address) => Promise.resolve(address.startsWith(replica.origin)),
      beforePress: () => Promise.resolve(),
      // Stands in for the commit gate after the person's yes, bound to this booking.
      press: (press) => replica.port.act("session-1", press.action, ctl),
    },
    sites[id].currency
  );
}

const ids: readonly MarketSiteId[] = [
  "yelp",
  "toast-local",
  "doordash",
  "district",
  "magicpin",
  "nowbookit",
  "resdiary",
];
const at = "2026-12-04T20:00";
const later = "2026-12-04T21:00";

describe.each(ids)("the %s recipe on its replica", (id) => {
  it("books, and the confirmation page proves the code, day, time, party and place", async () => {
    const { profile, replica } = replicaOf(id);
    const outcome = await run(id, replica, "book", replica.start, at);
    expect(outcome.kind).toBe("pressed");
    if (outcome.kind !== "pressed") return;
    expect(outcome.presses).toBe(1);
    const proof = proofOfPage(
      { at, partySize: 2, venueName: venue },
      outcome.page.text,
      profile.proof
    );
    expect(proof).toEqual({
      kind: "proved",
      code: `${sites[id].codePrefix}4101`,
    });
  });

  it("changes on the manage page, and the updated page proves the new time", async () => {
    const { profile, replica } = replicaOf(id);
    await run(id, replica, "book", replica.start, at);
    const code = `${sites[id].codePrefix}4101`;
    const outcome = await run(
      id,
      replica,
      "change",
      replica.manage(code),
      later
    );
    expect(outcome.kind).toBe("pressed");
    if (outcome.kind !== "pressed") return;
    expect(
      proofOfPage(
        { at: later, partySize: 2, venueName: venue },
        outcome.page.text,
        profile.proof
      )
    ).toEqual({
      kind: "proved",
      code,
    });
    expect(replica.bookings.get(code)?.at).toBe(later);
  });

  it("cancels on the manage page, and the page says cancelled beside the code", async () => {
    const { replica } = replicaOf(id);
    await run(id, replica, "book", replica.start, at);
    const code = `${sites[id].codePrefix}4101`;
    const outcome = await run(id, replica, "cancel", replica.manage(code), at);
    expect(outcome.kind).toBe("pressed");
    if (outcome.kind !== "pressed") return;
    expect(proofOfCancelPage(code, outcome.page.text)).toEqual({
      kind: "proved",
      code,
    });
    expect(replica.bookings.get(code)?.cancelled).toBe(true);
  });

  it("offers the other times when the slot is gone, and presses nothing", async () => {
    const { profile, replica } = replicaOf(id, ["slot_gone"]);
    const outcome = await run(id, replica, "book", replica.start, at);
    expect(outcome.kind).toBe("slot_gone");
    const alternatives =
      outcome.kind === "slot_gone" ? outcome.alternatives : [];
    expect(alternatives).toContain("19:30");
    expect(alternatives).not.toContain("20:00");
    expect(replica.presses).toEqual([]);
    expect(flowsOf(profile.labels).book.steps.at(-1)).toMatchObject({
      commit: true,
    });
  });

  it("stops at a deposit they did not agree to, for the whole table, and books with one they did", async () => {
    const { replica } = replicaOf(id, ["deposit"]);
    const asked = await run(id, replica, "book", replica.start, at);
    expect(asked).toMatchObject({
      kind: "deposit_asked",
      deposit: { amountMinor: 5000, currency: sites[id].currency },
    });
    expect(replica.presses).toEqual([]);
    const agreed = await run(id, replica, "book", replica.start, at, {
      deposit: { amountMinor: 5000, currency: sites[id].currency },
    });
    expect(agreed.kind).toBe("pressed");
  });

  it("stops at a card guarantee's no-show fee they did not agree to, and books with one they did (C3F5)", async () => {
    const { replica } = replicaOf(id, ["no_show_fee"]);
    const asked = await run(id, replica, "book", replica.start, at);
    expect(asked).toMatchObject({
      kind: "deposit_asked",
      noShowFee: { amountMinor: 2500, currency: sites[id].currency },
    });
    expect(replica.presses).toEqual([]);
    const agreed = await run(id, replica, "book", replica.start, at, {
      noShowFee: { amountMinor: 2500, currency: sites[id].currency },
    });
    expect(agreed.kind).toBe("pressed");
  });

  it("stops before any press when the form has changed, so the model explores", async () => {
    const { replica } = replicaOf(id, ["form_changed"]);
    const outcome = await run(id, replica, "book", replica.start, at);
    expect(outcome).toMatchObject({ kind: "stale", pressesBefore: 0 });
    expect(replica.presses).toEqual([]);
  });

  it.each([
    ["otp", "two_factor"],
    ["login", "login"],
  ] as const)(
    "hands a %s page to the person and presses nothing",
    async (fault, reason) => {
      const { replica } = replicaOf(id, [fault]);
      const outcome = await run(id, replica, "book", replica.start, at);
      expect(outcome).toEqual({ kind: "handover", reason });
      expect(replica.presses).toEqual([]);
    }
  );

  it("puts in none of their details until they said yes to sharing them with the site", async () => {
    const { replica } = replicaOf(id);
    const outcome = await run(id, replica, "book", replica.start, at, {
      mayShare: false,
    });
    expect(outcome.kind).toBe("share_first");
    expect(replica.presses).toEqual([]);
  });

  it("plans the reminder and writes the receipt from the page-proved booking", () => {
    const record = recordOf({
      via: id,
      route: "site",
      venueName: venue,
      timeZone: sites[id].zone,
      at,
      partySize: 2,
      code: `${sites[id].codePrefix}4101`,
      changeInPlace: true,
    });
    expect(planReminders(record, testNow).map((one) => one.kind)).toEqual([
      "before",
    ]);
    expect(receiptFor("booked", record, testNow).code).toBe(
      `${sites[id].codePrefix}4101`
    );
  });
});

describe("the market site profiles", () => {
  it("each names the words for a no-show fee, so a card guarantee's is never booked unnamed (C3F5)", () => {
    const tables = [...siteProfiles, ...marketSiteProfiles()];
    expect(
      tables
        .filter((profile) => profile.noShowFee === undefined)
        .map(({ id }) => id)
    ).toEqual([]);
    for (const profile of tables) {
      expect(profile.noShowFee?.test("a $25.00 no-show fee")).toBe(true);
      expect(
        profile.noShowFee?.test("Free cancellation until 24 hours before")
      ).toBe(false);
    }
  });

  it("are every site the labels name, each tried above", () => {
    expect(Object.keys(marketSiteLabels).toSorted()).toEqual(
      [...ids].toSorted()
    );
  });

  it("are each found by their own site, and none takes a site BK's profiles already answer for", () => {
    for (const profile of marketSiteProfiles()) {
      for (const site of profile.sites) {
        expect(marketProfileForSite(`www.${site}`)?.id).toBe(profile.id);
        expect(siteProfiles.some((theirs) => theirs.sites.includes(site))).toBe(
          false
        );
      }
      expect(siteProfiles.some((theirs) => theirs.id === profile.id)).toBe(
        false
      );
    }
  });

  it("ends each flow at a press that commits, and nowhere else", () => {
    for (const profile of marketSiteProfiles()) {
      for (const flow of ["book", "change"] as const) {
        const steps = flowsOf(profile.labels)[flow].steps;
        expect(
          steps.filter((step) => "commit" in step && step.commit)
        ).toHaveLength(1);
        expect(steps.at(-1)).toMatchObject({ commit: true });
      }
    }
  });
});
