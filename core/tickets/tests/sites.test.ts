/**
 * Every ticket seller's recipe on its made-up replica (round 2b, builder TX): found, held and
 * bought as far as the press that pays, with the seats, every fee, the total and what the seller
 * allows afterwards shown before the yes; then, on the replica only, the press through a fake gate
 * and the order proved from the confirmation page. Each fault a real site has stops before any
 * press. Made-up shows, made-up sites, nothing leaves the process.
 */
import { describe, expect, it } from "vitest";
import type { ActOutcome } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { proofOfCancelPage } from "@core/bookings/proof";
import { readSeatRule } from "@core/tickets/seats";
import { browserMay, sellerById, ticketSellers } from "@core/tickets/sellers";
import { ticketSiteProfiles } from "@core/tickets/sites/profiles";
import type { TicketSiteProfile } from "@core/tickets/sites/profile";
import { buyHeld, cancelOrder, holdTickets } from "@core/tickets/sites/hold";
import type {
  TicketAsk,
  TicketPress,
  TicketRun,
} from "@core/tickets/sites/hold";
import type { HoldOutcome } from "@core/tickets/sites/hold";
import { proofOfTicketPage } from "@core/tickets/follow-ups";
import { commits } from "@core/browser/commit";
import { ticketReplica } from "@tests/helpers/ticket-replica";
import type { ReplicaFault, ReplicaShow } from "@tests/helpers/ticket-replica";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

const generalAdmission = new Set([
  "eventbrite",
  "moshtix",
  "oztix",
  "ticketek",
]);

function showFor(profile: TicketSiteProfile): ReplicaShow {
  const inr = profile.currency === "INR";
  return {
    title: generalAdmission.has(profile.id)
      ? "Sample Comedy Night"
      : "Sample Film",
    venue: "Sample Hall",
    at: "2026-12-05T19:30",
    rowPrices: inr
      ? [25000, 35000, 45000, 45000, 45000, 60000]
      : [1250, 1550, 1750, 1750, 1750, 2200],
    rows: 8,
    seatsPerRow: 12,
    sold: ["F6", "F7", "E6", "E7"],
    feeEach: inr ? 3500 : 219,
    general: generalAdmission.has(profile.id),
  };
}

function askFor(profile: TicketSiteProfile, show: ReplicaShow): TicketAsk {
  const words =
    profile.currency === "INR"
      ? "two together, middle, under ₹500"
      : "two together, middle, under $20";
  return {
    title: show.title,
    venueName: show.venue,
    at: show.at,
    count: 2,
    rule: show.general ? undefined : readSeatRule(words, profile.currency),
  };
}

function runOn(
  profile: TicketSiteProfile,
  faults: readonly ReplicaFault[] = []
) {
  const show = showFor(profile);
  const replica = ticketReplica(profile, show, faults);
  const run: TicketRun = {
    port: replica.port,
    sessionId: "t1",
    ctl,
    profile,
    start: replica.eventPage,
    ask: askFor(profile, show),
    details: { email: "sam@example.com", phone: "+15555550123" },
    mayShare: () => true,
    mayGo: (address) => Promise.resolve(address.startsWith(replica.origin)),
  };
  return { replica, run, show };
}

/** The gate's press on the replica: one click on what the yes was bound to. */
const gateOn =
  (replica: ReturnType<typeof ticketReplica>) =>
  async (press: TicketPress): Promise<ActOutcome> =>
    replica.port.act("t1", press.action, ctl);

function isKind<K extends HoldOutcome["kind"]>(
  outcome: HoldOutcome,
  kind: K
): outcome is Extract<HoldOutcome, { kind: K }> {
  return outcome.kind === kind;
}

/** The outcome as the kind expected, or the test fails naming what came instead. */
function as<K extends HoldOutcome["kind"]>(outcome: HoldOutcome, kind: K) {
  if (!isKind(outcome, kind))
    throw new Error(`expected ${kind}, got ${outcome.kind}`);
  return outcome;
}

const profileOf = (id: string) => {
  const found = ticketSiteProfiles().find((one) => one.id === id);
  if (!found) throw new Error(id);
  return found;
};

/**
 * Whether the floor reads the press after the seats as a commit, as Eventbrite's "Check out" is:
 * then the yes is asked on the order summary there, and the checkout's own total is checked again
 * before the later press.
 */
const yesOnSummary = (profile: TicketSiteProfile) => {
  const step = profile.flows.checkout.steps[0];
  return (
    step !== undefined &&
    "at" in step &&
    commits({ role: step.at.role, name: step.at.name ?? "" })
  );
};

const profiles = ticketSiteProfiles().map(
  (profile) => [profile.id, profile] as const
);
const seated = profiles.filter(([, profile]) => !showFor(profile).general);
const general = profiles.filter(([, profile]) => showFor(profile).general);
const atCheckout = profiles.filter(([, profile]) => !yesOnSummary(profile));
const onSummary = profiles.filter(([, profile]) => yesOnSummary(profile));
const cancellable = profiles.filter(
  ([, profile]) => profile.flows.cancel !== undefined
);

describe.each(profiles)("%s on its replica", (_id, profile) => {
  it("finds the show, holds by the rule, and stops at the press that pays with every fee and the after-sale terms shown", async () => {
    const { replica, run } = runOn(profile);
    const held = as(await holdTickets(run), "ready");
    // Nothing that pays was pressed.
    expect(replica.commits).toEqual([]);
    const seller = sellerById(profile.seller);
    expect(held.lines.join(" ")).toContain(
      seller?.afterSale.words ?? "missing"
    );
    expect(held.lines[0]).toContain("2 tickets, ");
    expect(held.lines.join(" ")).toMatch(/booking fee/iu);
    expect(held.charges.addsUp).toBe(true);
    expect(held.lines.at(-1)).toMatch(/^Buy them on .+ for .+\?$/u);
  });

  it("after a yes, presses through the gate and proves the order from the confirmation page", async () => {
    const { replica, run, show } = runOn(profile);
    const held = as(await holdTickets(run), "ready");
    let recorded = 0;
    const bought = await buyHeld(run, held, gateOn(replica), () => {
      recorded += 1;
      return Promise.resolve();
    });
    expect(bought).toMatchObject({ kind: "pressed", presses: recorded });
    expect(replica.commits).toHaveLength(recorded);
    const page = bought.kind === "pressed" ? bought.page : undefined;
    expect(
      proofOfTicketPage(
        { title: show.title, at: show.at, count: 2 },
        page?.lines ?? "",
        profile.proof
      )
    ).toEqual({ kind: "proved", code: "TKT4202X7" });
  });

  it("hands back the times still on when the asked showtime is gone, pressing nothing", async () => {
    const { replica, run } = runOn(profile, ["showtime_gone"]);
    expect(as(await holdTickets(run), "showtime_gone").alternatives).toEqual([
      "13:00",
      "22:15",
    ]);
    expect(replica.commits).toEqual([]);
  });

  it("stops as stale when a redesign changed a label, so the model explores", async () => {
    const { replica, run } = runOn(profile, ["label_changed"]);
    expect(await holdTickets(run)).toMatchObject({
      kind: "stale",
      flow: "pick",
    });
    expect(replica.commits).toEqual([]);
  });

  it("never presses past a bot check", async () => {
    const { replica, run } = runOn(profile, ["captcha"]);
    expect(await holdTickets(run)).toMatchObject({
      kind: "handover",
      reason: "captcha",
    });
    expect(replica.commits).toEqual([]);
  });
});

describe.each(seated)("%s's seat map", (_id, profile) => {
  it("picks two side by side, none sold, each under the rule, and names them before the yes", async () => {
    const { run, show } = runOn(profile);
    const held = as(await holdTickets(run), "ready");
    expect(held.seats).toHaveLength(2);
    const [first, second] = held.seats;
    expect(first?.row).toBe(second?.row);
    expect(Math.abs((first?.number ?? 0) - (second?.number ?? 0))).toBe(1);
    expect(held.seats.filter((seat) => show.sold.includes(seat.label))).toEqual(
      []
    );
    expect(held.lines[1]).toMatch(/^Seats [A-Z]\d+ and [A-Z]\d+, together\.$/u);
  });
});

describe.each(general)("%s's general admission", (_id, profile) => {
  it("says there are no assigned seats", async () => {
    const held = as(await holdTickets(runOn(profile).run), "ready");
    expect(held.seats).toEqual([]);
    expect(held.lines[1]).toBe("General admission, no assigned seats.");
  });
});

describe.each(atCheckout)(
  "%s, its yes asked at the checkout",
  (_id, profile) => {
    it("says the seats went when they are taken before the checkout", async () => {
      const { replica, run } = runOn(profile, ["seats_taken_at_checkout"]);
      expect((await holdTickets(run)).kind).toBe("seats_gone");
      expect(replica.commits).toEqual([]);
    });

    it("refuses a total whose parts do not make it", async () => {
      const { replica, run } = runOn(profile, ["total_off"]);
      expect((await holdTickets(run)).kind).toBe("charges_unread");
      expect(replica.commits).toEqual([]);
    });

    it("never presses again when the press's answer is lost", async () => {
      const { replica, run } = runOn(profile, ["press_lost"]);
      const held = as(await holdTickets(run), "ready");
      expect(
        await buyHeld(run, held, gateOn(replica), () => Promise.resolve())
      ).toEqual({
        kind: "press_lost",
        presses: 1,
      });
      expect(replica.commits).toHaveLength(1);
    });
  }
);

describe.each(onSummary)(
  "%s, its yes asked on the order summary",
  (_id, profile) => {
    it("checks the checkout's own total again, and stops before the later press when it grew", async () => {
      const { replica, run } = runOn(profile, ["total_off"]);
      const held = as(await holdTickets(run), "ready");
      expect(held.rest.length).toBeGreaterThan(0);
      expect(
        (await buyHeld(run, held, gateOn(replica), () => Promise.resolve()))
          .kind
      ).toBe("total_changed");
      expect(replica.commits).toHaveLength(1);
    });

    it("never presses again when the later press's answer is lost", async () => {
      const { replica, run } = runOn(profile, ["press_lost"]);
      const held = as(await holdTickets(run), "ready");
      expect(
        await buyHeld(run, held, gateOn(replica), () => Promise.resolve())
      ).toEqual({
        kind: "press_lost",
        presses: 2,
      });
    });
  }
);

describe.each(cancellable)("%s's own cancel", (_id, profile) => {
  it("cancels on the order page, each press through the gate, and proves it", async () => {
    const { replica, run } = runOn(profile);
    const cancelled = await cancelOrder(
      run,
      replica.orderPage,
      gateOn(replica),
      () => Promise.resolve()
    );
    expect(cancelled.kind).toBe("pressed");
    const page = cancelled.kind === "pressed" ? cancelled.page.text : "";
    expect(replica.commits).toHaveLength(
      cancelled.kind === "pressed" ? cancelled.presses : -1
    );
    expect(proofOfCancelPage("TKT4202X7", page)).toMatchObject({
      kind: "proved",
    });
  });
});

describe("a seat rule", () => {
  it("holds out for the price: nothing is picked over it, and the closest is offered", async () => {
    const { replica, run } = runOn(profileOf("pvr-inox"));
    const held = await holdTickets({
      ...run,
      ask: { ...run.ask, rule: readSeatRule("two together under ₹200", "INR") },
    });
    expect(as(held, "no_seats").pick.why).toBe("over_price");
    expect(replica.commits).toEqual([]);
  });

  it("takes the seats the person named, and says which are sold", async () => {
    const { run } = runOn(profileOf("fandango"));
    const named = as(
      await holdTickets({ ...run, ask: { ...run.ask, named: "D3 and D4" } }),
      "ready"
    );
    expect(named.seats.map((seat) => seat.label)).toEqual(["D3", "D4"]);
    const sold = await holdTickets({
      ...runOn(profileOf("fandango")).run,
      ask: { ...run.ask, named: "F6 and F8" },
    });
    expect(sold).toEqual({ kind: "named_seats", missing: [], taken: ["F6"] });
  });
});

describe("where the browser goes", () => {
  it("drives only the recipe sellers, each with a recipe, and hands the rest over with why", () => {
    const recipes = new Set(ticketSiteProfiles().map((one) => one.seller));
    const driven = ticketSellers
      .filter((seller) => browserMay(seller).may)
      .map((seller) => seller.id);
    expect(driven.every((id) => recipes.has(id))).toBe(true);
    const handed = ticketSellers
      .filter((seller) => seller.route !== "recipe")
      .map((seller) => browserMay(seller));
    expect(handed.every((may) => !may.may && may.why.length > 20)).toBe(true);
  });

  it("hands BookMyShow over and says why, and never buys event tickets on the ticket-law sellers", () => {
    const bookMyShow = sellerById("bookmyshow");
    expect(bookMyShow ? browserMay(bookMyShow) : undefined).toEqual({
      may: false,
      why: "BookMyShow blocks automated browsers, so I can't book there for you. Here's the page to finish it in one tap.",
    });
    expect(
      ["ticketmaster", "seatgeek", "stubhub", "axs"].map(
        (id) => sellerById(id)?.route
      )
    ).toEqual(["link_only", "link_only", "link_only", "link_only"]);
  });
});
