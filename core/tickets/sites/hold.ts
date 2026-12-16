/**
 * Tickets on a seller's own site, through the browser port, by its recipes (decision TKX2): from
 * the event's page to the seat map, the seats chosen by the person or by their rule, and on to the
 * press that pays, which is a commit and is never made here. What the page then shows (the seats,
 * every fee, the total, and what the seller lets them do afterwards) is what the yes is asked about
 * (TKX4, TKX6). After a yes, the press goes through the caller's gate, bound to that total, and the
 * order is called bought only on the page's own proof: its code, the day, the time and the count.
 *
 * A fault anywhere stops before any press. A press whose answer was lost is never pressed again:
 * the caller reads the order back first (as BKR6 does for a table). Pure apart from the ports it
 * is given.
 */
import type { Money } from "../../ports/booking/offers";
import type {
  ActOutcome,
  ElementTarget,
  PageAction,
  PageSnapshot,
} from "../../ports/browser";
import type { Ctl } from "../../ports/common";
import { commits } from "../../browser/commit";
import { recipeSchema, recipeVersion } from "../../browser/recipes/recipe";
import type { Recipe, RecipeStep } from "../../browser/recipes/recipe";
import { addressWithoutQuery } from "../../browser/recipes/record";
import { replayRecipe } from "../../browser/recipes/replay";
import type { ReplayPort, ReplayResult } from "../../browser/recipes/replay";
import { handoverFor } from "../../browser/steps";
import type { PersonalKind } from "../../browser/steps";
import { saysNotBooked, timesIn } from "../../bookings/reading";
import { chargesOn } from "../charges";
import type { Charges } from "../charges";
import { pickSeats, seatsNamed } from "../seats";
import type { Seat, SeatPick, SeatRule } from "../seats";
import { sellerById } from "../sellers";
import type { TicketFlowName, TicketSiteProfile } from "./profile";
import { beforeYesLines } from "../words";

/** What the person asked for, the thing the page and the proof are held to. */
export interface TicketAsk {
  readonly title: string;
  readonly venueName: string;
  /** Local to the venue, YYYY-MM-DDTHH:MM. */
  readonly at: string;
  readonly count: number;
  /** Their rule, or the seats they named ("F7 and F8"). Neither: general admission. */
  readonly rule?: SeatRule | undefined;
  readonly named?: string | undefined;
}

export interface TicketRun {
  readonly port: ReplayPort;
  readonly sessionId: string;
  readonly ctl: Ctl;
  readonly profile: TicketSiteProfile;
  /** The event's or the film's own page on the seller's site. */
  readonly start: string;
  readonly ask: TicketAsk;
  /** Their details for a checkout that asks them, each going in only where `mayShare` says. */
  readonly details: Readonly<Partial<Record<"email" | "phone", string>>>;
  readonly mayShare: (kind: PersonalKind) => boolean;
  /** The run's one site, allowed in the market, by the domain table and the real-site rule. */
  readonly mayGo: (address: string) => Promise<boolean>;
}

/** The press the yes is asked about, as the gate needs it. */
export interface TicketPress {
  readonly action: PageAction;
  readonly target: ElementTarget;
  readonly page: PageSnapshot;
}

export type HoldOutcome =
  /** At the press that pays, with everything the yes is bound to. */
  | {
      readonly kind: "ready";
      readonly seats: readonly Seat[];
      readonly charges: Charges;
      readonly lines: readonly string[];
      readonly press: TicketPress;
      /**
       * The checkout steps after this press, where the floor reads an earlier press as a commit
       * (Eventbrite's "Check out" over an order summary). Run after the yes, each further commit
       * through the same gate, and only while the total is still the one they said yes to.
       */
      readonly rest: readonly RecipeStep[];
      readonly values: Readonly<Record<string, string>>;
    }
  | { readonly kind: "showtime_gone"; readonly alternatives: readonly string[] }
  | {
      readonly kind: "no_seats";
      readonly pick: Extract<SeatPick, { kind: "none" }>;
    }
  | {
      readonly kind: "named_seats";
      readonly missing: readonly string[];
      readonly taken: readonly string[];
    }
  /** Seats went between the map and the checkout. */
  | { readonly kind: "seats_gone" }
  /** The checkout's total could not be read, or its parts do not make it. */
  | { readonly kind: "charges_unread" }
  /** The checkout asks more than their rule allows. */
  | {
      readonly kind: "over_limit";
      readonly charges: Charges;
      readonly limit: Money;
    }
  | { readonly kind: "share_first"; readonly detail: PersonalKind | undefined }
  | {
      readonly kind: "stale";
      readonly flow: TicketFlowName;
      readonly step: number;
      readonly cause: string;
    }
  | { readonly kind: "handover"; readonly reason: string }
  | { readonly kind: "refused"; readonly reason: string };

function recipeOf(
  profile: TicketSiteProfile,
  flow: TicketFlowName,
  start: string
): Recipe {
  const steps = profile.flows[flow];
  if (!steps) throw new Error(`No ${flow} flow for ${profile.id}.`);
  return recipeSchema.parse({
    version: recipeVersion,
    site: profile.sites[0] ?? profile.id,
    flow: `${flow}_tickets`,
    start: addressWithoutQuery(start),
    steps: steps.steps,
    slots: steps.slots,
  });
}

async function replay(
  run: Pick<TicketRun, "port" | "sessionId" | "ctl" | "mayShare" | "mayGo">,
  recipe: Recipe,
  values: Readonly<Record<string, string>>
) {
  return replayRecipe({
    port: run.port,
    sessionId: run.sessionId,
    ctl: run.ctl,
    recipe,
    values,
    guard: {
      commits: (_action, target) =>
        commits({ role: target.role, name: target.name }),
      mayShare: (_target, kind) => run.mayShare(kind),
      mayGo: run.mayGo,
    },
  });
}

/** The seats on a map, read by the site's own labels. */
export function seatsOn(
  page: PageSnapshot,
  profile: TicketSiteProfile
): Seat[] {
  return page.elements.flatMap((element) => {
    if (element.role !== profile.seatRole) return [];
    const seat = profile.seatOf(element.name);
    if (!seat) return [];
    return [
      {
        ...seat,
        ref: element.ref,
        available:
          element.disabled !== true && !profile.takenWords.test(element.name),
      },
    ];
  });
}

function showtimesOn(page: PageSnapshot) {
  const times = new Set<string>();
  for (const element of page.elements) {
    if (element.disabled === true) continue;
    if (element.role !== "button" && element.role !== "link") continue;
    for (const time of timesIn(element.name)) times.add(time);
  }
  return [...times].toSorted();
}

type EarlyStop = Extract<
  HoldOutcome,
  { kind: "stale" | "handover" | "refused" | "share_first" }
>;

function failedEarly(
  result: ReplayResult,
  flow: TicketFlowName
): EarlyStop | undefined {
  const handover = handoverFor(result.page.signals);
  if (handover) return { kind: "handover", reason: handover.reason };
  if (result.outcome === "refused") {
    return result.why === "share_first"
      ? { kind: "share_first", detail: result.kind }
      : { kind: "refused", reason: result.why };
  }
  if (result.outcome === "failed") {
    return { kind: "stale", flow, step: result.step, cause: result.cause };
  }
  return undefined;
}

/** The limit their rule puts on the whole order, before fees, as tickets times each. */
function limitOf(rule: SeatRule | undefined, count: number): Money | undefined {
  if (rule?.maxTotal) return rule.maxTotal;
  if (rule?.maxEach) {
    return { ...rule.maxEach, amountMinor: rule.maxEach.amountMinor * count };
  }
  return undefined;
}

export async function holdTickets(run: TicketRun): Promise<HoldOutcome> {
  // Whether the browser goes to this seller at all is the caller's (`browserMay` in
  // `../sellers.ts`): a seller whose site walls the browser off keeps its recipe proved here.
  const seller = sellerById(run.profile.seller);
  if (!seller) return { kind: "refused", reason: "unknown_seller" };
  const values = {
    showtime: run.profile.showtimeLabel(run.ask.at),
    quantity: String(run.ask.count),
    ...run.details,
  };

  // 1. The event's page to its seat map.
  const picked = await replay(
    run,
    recipeOf(run.profile, "pick", run.start),
    values
  );
  const walled = handoverFor(picked.page.signals);
  if (walled) return { kind: "handover", reason: walled.reason };
  if (picked.outcome === "failed") {
    const step = run.profile.flows.pick.steps[picked.step];
    const choosing =
      step !== undefined && "at" in step && step.at.slot === "showtime";
    if (
      (choosing && picked.cause === "missing") ||
      saysNotBooked(picked.page.text)
    ) {
      return { kind: "showtime_gone", alternatives: showtimesOn(picked.page) };
    }
  }
  const early = failedEarly(picked, "pick");
  if (early) return early;
  if (picked.outcome === "at_commit") {
    return {
      kind: "stale",
      flow: "pick",
      step: picked.step,
      cause: "commit_before_seats",
    };
  }

  // 2. The seats, by their names or their rule, on the map as it is now.
  let map = await run.port.observe(run.sessionId, run.ctl);
  const seats = seatsOn(map, run.profile);
  let chosen: readonly Seat[] = [];
  if (run.ask.named !== undefined) {
    const named = seatsNamed(seats, run.ask.named);
    if (
      named.missing.length > 0 ||
      named.taken.length > 0 ||
      named.seats.length !== run.ask.count
    ) {
      return {
        kind: "named_seats",
        missing: named.missing,
        taken: named.taken.map((seat) => seat.label),
      };
    }
    chosen = named.seats;
  } else if (seats.length > 0) {
    const rule = run.ask.rule ?? {
      count: run.ask.count,
      together: run.ask.count > 1,
      position: "middle" as const,
    };
    const pick = pickSeats(seats, { ...rule, count: run.ask.count });
    if (pick.kind === "none") return { kind: "no_seats", pick };
    chosen = pick.seats;
  }
  /* oxlint-disable eslint/no-await-in-loop -- Each seat is pressed on the map the last left. */
  for (const seat of chosen) {
    const target = await run.port.target(
      run.sessionId,
      { ref: seat.ref },
      run.ctl
    );
    if (!target || !target.enabled) return { kind: "seats_gone" };
    // A seat is a choice, never a commit: a control that reads as one is not pressed here.
    if (commits({ role: target.role, name: target.name })) {
      return { kind: "refused", reason: "seat_commits" };
    }
    await run.port.act(
      run.sessionId,
      { type: "click", ref: seat.ref },
      run.ctl
    );
  }
  /* oxlint-enable eslint/no-await-in-loop */
  map = await run.port.observe(run.sessionId, run.ctl);
  if (saysNotBooked(map.text)) return { kind: "seats_gone" };

  // 3. The seats to the press that pays, stopped before it.
  const checkout = await replay(
    run,
    recipeOf(run.profile, "checkout", map.url),
    values
  );
  if (checkout.outcome === "failed" && saysNotBooked(checkout.page.text)) {
    return { kind: "seats_gone" };
  }
  const late = failedEarly(checkout, "checkout");
  if (late) return late;
  if (checkout.outcome !== "at_commit") {
    return {
      kind: "stale",
      flow: "checkout",
      step: run.profile.flows.checkout.steps.length,
      cause: "no_commit",
    };
  }
  const page = await run.port.observe(run.sessionId, run.ctl);
  if (saysNotBooked(page.text)) return { kind: "seats_gone" };
  const charges = chargesOn(page.lines ?? page.text, run.profile.currency);
  if (!charges || !charges.addsUp) return { kind: "charges_unread" };
  // The checkout must still hold the seats chosen on the map, each by its label.
  for (const seat of chosen) {
    if (
      !new RegExp(
        `\\b${seat.row}\\s?-?\\s?${String(seat.number)}\\b`,
        "u"
      ).test(page.text)
    ) {
      return { kind: "seats_gone" };
    }
  }
  const limit = limitOf(run.ask.rule, run.ask.count);
  if (
    limit !== undefined &&
    charges.tickets !== undefined &&
    (charges.tickets.currency !== limit.currency ||
      charges.tickets.amountMinor > limit.amountMinor)
  ) {
    return { kind: "over_limit", charges, limit };
  }
  return {
    kind: "ready",
    seats: chosen,
    charges,
    lines: beforeYesLines({ ask: run.ask, seller, seats: chosen, charges }),
    press: { action: checkout.action, target: checkout.target, page },
    rest: run.profile.flows.checkout.steps.slice(checkout.step + 1),
    values,
  };
}

/** A press that commits, through the gate the caller owns. Throws if the gate says no or it is lost. */
export type GatedPress = (press: TicketPress) => Promise<ActOutcome>;

export type BuyOutcome =
  | {
      readonly kind: "pressed";
      readonly page: PageSnapshot;
      readonly presses: number;
    }
  /** Sent and its answer lost. It may have bought: read the order back, never press again. */
  | { readonly kind: "press_lost"; readonly presses: number }
  /** Before a later press, the total was no longer the one they said yes to. Nothing more pressed. */
  | {
      readonly kind: "total_changed";
      readonly presses: number;
      readonly charges?: Charges | undefined;
    }
  | {
      readonly kind: "stale";
      readonly presses: number;
      readonly cause: string;
    };

/**
 * After the yes: the press, through the gate, then any rest of the checkout, each further commit
 * through the same gate and only on a page whose total is still the one said yes to.
 */
export async function buyHeld(
  run: Pick<
    TicketRun,
    "port" | "sessionId" | "ctl" | "profile" | "mayShare" | "mayGo"
  >,
  ready: Extract<HoldOutcome, { kind: "ready" }>,
  press: GatedPress,
  /** Called just before each press, so the attempt is on record before it can buy. */
  beforePress: () => Promise<void>
): Promise<BuyOutcome> {
  let next: TicketPress = ready.press;
  let steps = ready.rest;
  let presses = 0;
  /* oxlint-disable eslint/no-await-in-loop -- Each part starts where the press before it left the page. */
  for (let part = 0; part < 4; part += 1) {
    await beforePress();
    let outcome: ActOutcome;
    try {
      outcome = await press(next);
    } catch {
      return { kind: "press_lost", presses: presses + 1 };
    }
    presses += 1;
    const after = await run.port.observe(run.sessionId, run.ctl);
    if (steps.length === 0) return { kind: "pressed", page: after, presses };
    const recipe = recipeSchema.parse({
      ...recipeOf(run.profile, "checkout", outcome.url || after.url),
      steps,
    });
    const result = await replay(run, recipe, ready.values);
    if (result.outcome === "done")
      return { kind: "pressed", page: result.page, presses };
    if (result.outcome !== "at_commit") {
      return {
        kind: "stale",
        presses,
        cause: result.outcome === "failed" ? result.cause : result.why,
      };
    }
    const page = await run.port.observe(run.sessionId, run.ctl);
    const charges = chargesOn(page.lines ?? page.text, run.profile.currency);
    if (
      !charges ||
      charges.total.currency !== ready.charges.total.currency ||
      charges.total.amountMinor !== ready.charges.total.amountMinor
    ) {
      return { kind: "total_changed", presses, charges };
    }
    next = { action: result.action, target: result.target, page };
    steps = steps.slice(result.step + 1);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { kind: "stale", presses, cause: "too_many_parts" };
}

export type CancelOutcome =
  /** Every press of the cancel made. `page` is the page after the last: the proof reads it. */
  | {
      readonly kind: "pressed";
      readonly page: PageSnapshot;
      readonly presses: number;
    }
  | { readonly kind: "not_offered" }
  | { readonly kind: "press_lost"; readonly presses: number }
  | EarlyStop;

/**
 * Cancel an order on its own page, where the seller lets a person do it themselves, after their
 * yes to cancel it. A seller that asks twice ("Cancel booking", then "Yes, cancel") has each press
 * go through the same gate, bound to the same yes.
 */
export async function cancelOrder(
  run: Pick<
    TicketRun,
    "port" | "sessionId" | "ctl" | "profile" | "mayShare" | "mayGo"
  >,
  orderPage: string,
  press: GatedPress,
  beforePress: () => Promise<void>
): Promise<CancelOutcome> {
  const flow = run.profile.flows.cancel;
  if (!flow) return { kind: "not_offered" };
  let steps = flow.steps;
  let start = orderPage;
  let presses = 0;
  /* oxlint-disable eslint/no-await-in-loop -- Each part starts where the press before it left the page. */
  for (let part = 0; part < 3; part += 1) {
    const recipe = recipeSchema.parse({
      ...recipeOf(run.profile, "cancel", start),
      steps,
    });
    const result = await replay(run, recipe, {});
    const early = failedEarly(result, "cancel");
    if (early) return early;
    if (result.outcome === "done") {
      return presses > 0
        ? { kind: "pressed", page: result.page, presses }
        : {
            kind: "stale",
            flow: "cancel",
            step: steps.length,
            cause: "no_commit",
          };
    }
    if (result.outcome !== "at_commit")
      return { kind: "refused", reason: "unexpected" };
    const page = await run.port.observe(run.sessionId, run.ctl);
    await beforePress();
    let outcome: ActOutcome;
    try {
      outcome = await press({
        action: result.action,
        target: result.target,
        page,
      });
    } catch {
      return { kind: "press_lost", presses: presses + 1 };
    }
    presses += 1;
    const after = await run.port.observe(run.sessionId, run.ctl);
    const rest = steps.slice(result.step + 1);
    if (rest.length === 0) return { kind: "pressed", page: after, presses };
    steps = rest;
    start = outcome.url || after.url;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { kind: "refused", reason: "too_many_parts" };
}
