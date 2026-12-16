/**
 * The shapes of earned escalation's data (er-r56, decisions ES7 to ES9; plan round 6; esc-windows,
 * ESW1 to ESW14), which `config/trips.ts` fills: the organisations an errand's parties may be, by
 * the registrable domains they mail from (positive proof, never a name) and the market whose ladder
 * they climb, each with its own page where its complaints or escalation contacts are published; the
 * steps a complaint climbs per sector and market, each with a source, which of the sector's
 * organisations each step is for, and its window, if it has one, with whose number it is; the rules
 * a step rests on, by their own names and what they ask, never that a law is met or breached; and
 * whose word counts when parties differ. Types only.
 */
import type { WorkingDaysBook } from "./working-days";

/** Every step any ladder holds, by id: a closed list, so a count can be labelled by it. */
export const escalationRungIds = [
  "nodal_officer",
  "appellate_authority",
  "airsewa",
  "grievance_officer",
  "national_consumer_helpline",
  "e_jagriti",
  "airline_customer_advocate",
  "atia",
  "consumer_agency",
  "tribunal",
] as const;
type EscalationRungId = (typeof escalationRungIds)[number];

const escalationSectors = ["airline", "booking_site"] as const;
type EscalationSector = (typeof escalationSectors)[number];

/** One organisation a party may be, by its own registrable domains, in one market. */
export interface EscalationOrganisation {
  /** Unique across the book: the same company in two markets is two rows (ESW4). */
  readonly id: string;
  /** How a line names it: "IndiGo". */
  readonly name: string;
  readonly sector: EscalationSector;
  /**
   * Lower-case ISO country of the market whose ladder it climbs. A party is this organisation only
   * on an errand of this market (ESW4): Booking.com is a row for India and a row for Australia.
   */
  readonly market: string;
  /** Registrable domains its own mail and pages come from. */
  readonly domains: readonly string[];
  /** Its own page that publishes its complaints or escalation contacts, read for a step's address. */
  readonly contactsPage: string;
}

/** A rule a step rests on, by its own name, with where it is published. */
export interface EscalationRule {
  /** "DGCA's Civil Aviation Requirements (Section 3, Series M)". */
  readonly name: string;
  /** What it asks of the party, in plain words, never that it was met or breached. */
  readonly asks: string;
  readonly source: string;
}

/**
 * How long a step waits before it may be offered (esc, EX3; ESW2): so many days after the person's
 * last asking send or the previous step's mail or lodging, counted as its source counts them, and
 * whose number it is. `sourced`: the page states the number. `inferred`: it follows from guidance
 * or a general rule, and `why` says how. `pacing`: no page sets one, the number is our own, chosen
 * in the decision row it names, and `source` is the page that sets no time: it is never a deadline,
 * and no text the person or a desk reads cites any window (EX6, EX12). Every window is under 30
 * days, the watch's own life (`errandMail.days`; ESW13).
 */
type EscalationWindow = {
  readonly days: number;
  /** As the source counts them: working days (weekends and public holidays left out), or every day. */
  readonly count: "business" | "calendar";
  readonly source: string;
} & (
  | { readonly basis: "sourced" }
  | { readonly basis: "inferred"; readonly why: string }
  | { readonly basis: "pacing"; readonly decision: `ESW${number}` }
);

/**
 * Which of its sector's and market's organisations a step is for (ESW5): left out, every one; `only`,
 * the ones a scheme names as its members, by id; `except`, every one but these, with why and the
 * page that shows it.
 */
type EscalationApplies =
  | { readonly only: readonly string[] }
  | {
      readonly except: readonly string[];
      readonly why: string;
      readonly source: string;
    };

/**
 * A portal step's own page where the person's state or territory has one (ESW8): who it is and its
 * address, in place of the step's own, which then stands for anywhere else.
 */
interface EscalationRegionPage {
  /** Lower case, as `MarketRegion.region`: "nsw". */
  readonly region: string;
  readonly who: string;
  readonly url: string;
  readonly source: string;
}

/** One step of a ladder. */
export type EscalationRung =
  | {
      readonly id: EscalationRungId;
      readonly kind: "mail";
      /** Who it goes to, as a line says it: "IndiGo's nodal officer". */
      readonly who: string;
      /** Words the address sits beside on the party's own page ("nodal", "appellate"). */
      readonly near: readonly string[];
      readonly rule?: EscalationRule | undefined;
      readonly source: string;
      /** Its window (EX3, ESW2): left out, the step is never offered. */
      readonly after?: EscalationWindow | undefined;
      readonly applies?: EscalationApplies | undefined;
    }
  | {
      readonly id: EscalationRungId;
      readonly kind: "portal";
      readonly who: string;
      /** The portal's own address, given with the prefilled text; never filled without a yes. */
      readonly url: string;
      readonly rule?: EscalationRule | undefined;
      readonly source: string;
      /** Its window (EX3, ESW2): left out, no look ever offers it. */
      readonly after?: EscalationWindow | undefined;
      /**
       * Given only on the person's own choice (ESW7): no look offers it and it has no window. Once the
       * step before it is done, [Take it further] shows its link and plain words, and nothing drafted.
       */
      readonly choice?: true | undefined;
      readonly applies?: EscalationApplies | undefined;
      readonly regions?: readonly EscalationRegionPage[] | undefined;
    };

export interface EscalationLadder {
  readonly sector: EscalationSector;
  readonly market: string;
  /**
   * In order. The first desk (customer relations, the support desk) is the errand's own mail. A
   * watch's place on the ladder is the steps whose mail went or which they lodged (esc, EX2; ESW6),
   * among the steps that are for its organisation (ESW5), never a step drafted.
   */
  readonly rungs: readonly EscalationRung[];
}

/**
 * Whose word counts when two parties differ (er-r56, plan round 5): one sourced row each, read
 * only for a question about what the row covers.
 */
interface GovernsRow {
  readonly over: EscalationSector;
  readonly under: EscalationSector;
  /** The words a question must hold for this row to fit (a pre-filter; no row, no pick). */
  readonly about: RegExp;
  readonly why: string;
  readonly source: string;
}

/** Everything escalation and reconciling read, as config holds it (`config/trips.ts`). */
export interface EscalationBook {
  readonly organisations: readonly EscalationOrganisation[];
  readonly ladders: readonly EscalationLadder[];
  readonly governs: readonly GovernsRow[];
  /** The public holidays and states a business-day window is counted over (ESW9 to ESW11). */
  readonly workingDays: WorkingDaysBook;
}
