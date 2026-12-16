/**
 * What the browser knows of one ticket seller's site (decision TKX2), in the same recipe format
 * `core/browser/recipes` replays with no model in the loop and the shape the booking sites use
 * (`core/bookings/sites/profile.ts`). A ticket flow has a part no recipe can hold: the seats are
 * chosen on the map between two recipes. `pick` runs from the event's page to its seat map,
 * `checkout` from the chosen seats to the press that pays, which is a commit and is never made by
 * the replay, and `cancel`, where the seller lets a person cancel themselves, runs from the order's
 * page to the press that cancels it.
 *
 * Every label is the site's own words where they were read, and a label a site has since changed
 * stops the replay, so the run's model explores from a fresh reading instead: a recipe is a
 * shortcut, never a gate.
 */
import type { RecipeSlot } from "../../browser/recipes/recipe";
import type { SiteFlow } from "../../bookings/sites/profile";
import type { PageProofRules } from "../../bookings/proof";
import type { Seat } from "../seats";

export type TicketFlowName = "pick" | "checkout" | "cancel";

/** One thing on a seller's public page a real-site check looks for, read-only. */
export interface Anchor {
  readonly role: string;
  /** The words of its label, matched case aside. */
  readonly name: RegExp;
}

export interface TicketSiteProfile {
  readonly id: string;
  /** The seller in `../sellers.ts`. */
  readonly seller: string;
  /** How the site names itself, for the receipt. */
  readonly name: string;
  /** The registrable sites it answers on, bare. */
  readonly sites: readonly string[];
  /** ISO 3166 alpha-2. */
  readonly countries: readonly string[];
  /** ISO 4217, for a dollar sign on its pages. */
  readonly currency: string;
  readonly flows: {
    readonly pick: SiteFlow;
    readonly checkout: SiteFlow;
    readonly cancel?: SiteFlow | undefined;
  };
  /** The role its seat map's seats have. */
  readonly seatRole: string;
  /** A seat from its control's label, or undefined for a control that is not a seat. */
  readonly seatOf: (
    name: string
  ) => Omit<Seat, "ref" | "available"> | undefined;
  /** Words in a seat's label that say it is sold or held. */
  readonly takenWords: RegExp;
  /** A showtime's label on the site for a local time, "7:30 PM" or "19:30". */
  readonly showtimeLabel: (local: string) => string;
  /** How its confirmation page proves the order: its code and the words that say it is done. */
  readonly proof: PageProofRules;
  /**
   * Its public page and what a read-only check expects there (`scripts/ticket-sites-check.ts`):
   * the bare host and path, with no scheme, and the anchors the recipes start from.
   */
  readonly publicPage: {
    readonly address: string;
    readonly anchors: readonly Anchor[];
  };
}

/** A locator by label, the first of its kind. */
export const by = (role: string, name: string) => ({ role, name, nth: 0 });
/** A locator whose label is a value of this run. */
export const bySlot = (role: string, slot: string) => ({ role, slot, nth: 0 });
export const stay = { navigates: false } as const;
export const moves = { navigates: true } as const;

export const pickSlots: readonly RecipeSlot[] = [
  { name: "showtime", hint: "A showtime, like d:dd pm" },
  { name: "quantity", hint: "How many tickets, like d" },
];

/** Their details, each going in only after `share_details` for the site. */
export const buyerSlots: readonly RecipeSlot[] = [
  { name: "email", hint: "Email", personal: "email" },
  { name: "phone", hint: "Phone number", personal: "phone" },
];

const priceIn = (name: string, currency: string) => {
  const match =
    /(₹|Rs\.?|A\$|\$)\s?(\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/u.exec(
      name
    );
  if (!match) return undefined;
  const sign = match[1] ?? "";
  return {
    amountMinor: Math.round(Number((match[2] ?? "0").replace(/,/gu, "")) * 100),
    currency:
      sign === "₹" || sign.startsWith("Rs")
        ? "INR"
        : sign === "A$"
          ? "AUD"
          : currency,
  };
};

/**
 * The seat label most seat maps print: "Seat F12, $15.50", "Row F seat 12 ₹450", "Recliner F12
 * ₹650", "F-12 (accessible) A$24.00". The section is any words before the row.
 */
export function seatFromLabel(name: string, currency: string) {
  const plain = name.replace(/\s+/gu, " ").trim();
  const match =
    /^(?:(?<section>[A-Za-z][A-Za-z ]{1,30}?)\s+)?(?:seat\s+)?(?:row\s+)?(?<row>[A-Z]{1,2})\s?[- ]?\s?(?:seat\s+)?(?<number>\d{1,3})\b/u.exec(
      plain.replace(/^seat\s+/iu, "")
    );
  const groups = match?.groups;
  if (!groups?.row || !groups.number) return undefined;
  const section = groups.section?.replace(/\b(?:seat|row)\b/giu, "").trim();
  return {
    row: groups.row,
    number: Number(groups.number),
    section: section === undefined || section === "" ? undefined : section,
    price: priceIn(plain, currency),
    accessible: /\b(?:accessible|wheelchair)\b/iu.test(plain)
      ? true
      : undefined,
    label: `${groups.row}${groups.number}`,
  };
}

/** Twelve-hour, "7:30 PM", as US and Indian cinema sites print a showtime. */
export function twelveHour(local: string) {
  const hour = Number(local.slice(11, 13));
  const minute = local.slice(14, 16);
  return `${String(hour % 12 === 0 ? 12 : hour % 12)}:${minute} ${hour >= 12 ? "PM" : "AM"}`;
}

/** Lower case, "7:30 pm", as Australian sites print one. */
export function twelveHourLower(local: string) {
  return twelveHour(local).toLowerCase();
}
