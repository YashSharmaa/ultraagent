/**
 * What the browser knows of one booking site (decision BKR4): its three flows (book, change,
 * cancel) as recipes in the format `core/browser/recipes` replays with no model in the loop, how
 * it writes a slot, a party and a day, and how its pages say a booking is done. A recipe is a
 * shortcut and never a gate: the final press of each flow is a commit, stopped before and asked
 * about bound to the place, the day, the time, the party and any deposit, and a step that is not
 * as recorded stops the replay, so the run's model explores from a fresh reading instead.
 */
import type { RecipeSlot, RecipeStep } from "../../browser/recipes/recipe";
import type { PageProofRules } from "../proof";

export type SiteFlowName = "book" | "change" | "cancel";

export interface SiteFlow {
  readonly steps: readonly RecipeStep[];
  readonly slots: readonly RecipeSlot[];
}

export interface SiteProfile {
  readonly id: string;
  /** How the site names itself, for the receipt. */
  readonly name: string;
  /** The registrable sites it answers on, bare, as `siteOf` gives them. */
  readonly sites: readonly string[];
  /** ISO 3166 alpha-2, where it takes bookings. */
  readonly countries: readonly string[];
  /** Its words, from which `flowsOf` makes its book, change and cancel flows. */
  readonly labels: SiteLabels;
  /** A slot's label on the site for a local time, "8:00 PM" or "20:00". */
  readonly slotLabel: (local: string) => string;
  /** A party's option in its select, "2 people" or "2". */
  readonly partyLabel: (size: number) => string;
  /** The value its day field takes, from a local YYYY-MM-DDTHH:MM. */
  readonly dayValue: (local: string) => string;
  readonly proof: PageProofRules;
  /** Words that ask for money to hold the table, its first group the amount, its second the currency. */
  readonly deposit: RegExp;
  /**
   * Words that name a no-show or late-cancel fee, a card guarantee's, beside its amount (before or
   * after it); the first group that matched is the amount (C3F5). Every table site's profile has
   * them (held by its test); an appointment site's flow profile, whose question already names the
   * provider's fee, has none yet, and reads no fee from its pages, as before.
   */
  readonly noShowFee?: RegExp | undefined;
  /** Whether its pages show the confirmation code on the manage page, where change and cancel start. */
  readonly manageShowsCode: boolean;
}

/** A locator by label, the first of its kind. */
export const by = (role: string, name: string) => ({ role, name, nth: 0 });
/** A locator whose label is a value of this run. */
export const bySlot = (role: string, slot: string) => ({ role, slot, nth: 0 });

export const stay = { navigates: false } as const;
export const moves = { navigates: true } as const;

/** Twelve-hour, "8:00 PM", as most US and Indian sites print a slot. */
export function twelveHour(local: string) {
  const hour = Number(local.slice(11, 13));
  const minute = local.slice(14, 16);
  return `${String(hour % 12 === 0 ? 12 : hour % 12)}:${minute} ${hour >= 12 ? "PM" : "AM"}`;
}

/** Twenty-four-hour, "20:00", as most European sites print one. */
export function twentyFourHour(local: string) {
  return local.slice(11, 16);
}

/** The person's details, each a slot that goes in only after `share_details` for the site. */
export const guestSlots: readonly RecipeSlot[] = [
  { name: "first_name", hint: "First name", personal: "name" },
  { name: "last_name", hint: "Last name", personal: "name" },
  { name: "email", hint: "Email", personal: "email" },
  { name: "phone", hint: "Phone number", personal: "phone" },
];

export const searchSlots: readonly RecipeSlot[] = [
  { name: "party_size", hint: "Party size, like d people" },
  { name: "day", hint: "Day, like dddd-dd-dd" },
  { name: "time", hint: "Time, like d:dd pm" },
  { name: "choice", hint: "A time slot, like d:dd pm" },
];

/** A site's own words on its booking pages, from which its three flows are made. */
export interface SiteLabels {
  readonly party: string;
  readonly day: string;
  readonly time: string;
  readonly find: string;
  /** Pressed after the guest's details and before the final confirm, where the site has one. */
  readonly next?: string | undefined;
  /** The final press that books. */
  readonly book: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly phone: string;
  /** On the manage page. */
  readonly modify: string;
  readonly saveChange: string;
  readonly cancel: string;
  /** A second press that confirms a cancel, where the site asks twice. */
  readonly confirmCancel?: string | undefined;
}

function search(labels: SiteLabels): RecipeStep[] {
  return [
    {
      kind: "select",
      at: by("combobox", labels.party),
      slot: "party_size",
      expect: stay,
    },
    { kind: "fill", at: by("textbox", labels.day), slot: "day", expect: stay },
    {
      kind: "select",
      at: by("combobox", labels.time),
      slot: "time",
      expect: stay,
    },
    {
      kind: "click",
      at: by("button", labels.find),
      commit: false,
      expect: moves,
    },
    {
      kind: "click",
      at: bySlot("button", "choice"),
      commit: false,
      expect: moves,
    },
  ];
}

/** A site's three flows, as recipes, from its words. Made per call: nothing is shared. */
export function flowsOf(
  labels: SiteLabels
): Readonly<Record<SiteFlowName, SiteFlow>> {
  const guest: RecipeStep[] = [
    {
      kind: "fill",
      at: by("textbox", labels.firstName),
      slot: "first_name",
      expect: stay,
    },
    {
      kind: "fill",
      at: by("textbox", labels.lastName),
      slot: "last_name",
      expect: stay,
    },
    {
      kind: "fill",
      at: by("textbox", labels.email),
      slot: "email",
      expect: stay,
    },
    {
      kind: "fill",
      at: by("textbox", labels.phone),
      slot: "phone",
      expect: stay,
    },
  ];
  const next: RecipeStep[] =
    labels.next === undefined
      ? []
      : [
          {
            kind: "click",
            at: by("button", labels.next),
            commit: false,
            expect: moves,
          },
        ];
  return {
    book: {
      steps: [
        ...search(labels),
        ...guest,
        ...next,
        {
          kind: "click",
          at: by("button", labels.book),
          commit: true,
          expect: moves,
        },
      ],
      slots: [...searchSlots, ...guestSlots],
    },
    change: {
      steps: [
        {
          kind: "click",
          at: by("button", labels.modify),
          commit: false,
          expect: moves,
        },
        ...search(labels),
        {
          kind: "click",
          at: by("button", labels.saveChange),
          commit: true,
          expect: moves,
        },
      ],
      slots: searchSlots,
    },
    cancel: {
      steps: [
        {
          kind: "click",
          at: by("button", labels.cancel),
          commit: true,
          expect: moves,
        },
        ...(labels.confirmCancel === undefined
          ? []
          : [
              {
                kind: "click" as const,
                at: by("button", labels.confirmCancel),
                commit: true,
                expect: moves,
              },
            ]),
      ],
      slots: [],
    },
  };
}

/**
 * A site whose flows its words cannot say, carrying its recipes itself: an appointment's service,
 * practitioner and policy step (round 2b, AP; decision MKI2). BK's driver runs either kind.
 */
export type FlowSiteProfile = Omit<SiteProfile, "labels"> & {
  readonly flows: Readonly<Record<SiteFlowName, SiteFlow>>;
};

/** Either kind of profile's three flows. */
export function siteFlowsOf(
  profile: SiteProfile | FlowSiteProfile
): Readonly<Record<SiteFlowName, SiteFlow>> {
  return "flows" in profile ? profile.flows : flowsOf(profile.labels);
}
