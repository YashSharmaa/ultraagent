/**
 * Beta invites: how a founder lets one tester into a market that stands at `beta`, with no
 * deploy and no raw database row. An invite is single use, short lived, bound to one market and
 * counted against that market's cap. Pure: the clock, the market and the counts arrive as
 * arguments, and the code itself is made and hashed by whoever holds a random source.
 * See docs/architecture.md section 13 and decision LB2.
 */
import { z } from "zod";
import type { BetaCopy } from "./copy";
import { marketStanding } from "../compliance/ladder";
import type { LadderWorld } from "../compliance/ladder";
import type { ControlPlane, JsonValue } from "../control-plane/types";

/** How long an invite lasts unless the founder says otherwise, and the most it can. */
export const inviteHours = { usual: 48, most: 168 } as const;

/** What an invite code looks like: a fixed prefix and twelve letters and digits nobody misreads. */
export const inviteCodeAlphabet = "abcdefghjkmnpqrstuvwxyz23456789";
export const inviteCodeLength = 12;
const codePattern = new RegExp(
  `(?:^|[^a-z0-9])(inv-[${inviteCodeAlphabet}]{${String(inviteCodeLength)}})(?![a-z0-9])`,
  "iu"
);

/**
 * The invite code a message holds, if any. A Telegram link arrives as `/start inv-...`, and on
 * iMessage someone sends the code itself, perhaps inside a sentence.
 */
export function inviteCodeIn(text: string | undefined) {
  if (!text) return undefined;
  return codePattern.exec(text)?.[1]?.toLowerCase();
}

/** Whether a string is a whole, well-formed code. */
export function isInviteCode(code: string) {
  return inviteCodeIn(code) === code;
}

export type InviteRefusal =
  /** The market is not at `beta`, or its obligations hold it below. */
  | "beta.market_not_beta"
  /** Its cap is nought, which is the default: nobody may be invited there. */
  | "beta.no_invites_here"
  /** Accepted and open invites already fill its cap. */
  | "beta.cap_reached"
  /** A tester's own invites are all out (decision OB2). */
  | "beta.none_left"
  | "beta.hours_out_of_range"
  /** A place from the waitlist: the market stands at neither `internal` nor `beta` (CBT3). */
  | "beta.market_closed_to_testers"
  /** Their own market takes no testers, and the file names no market of places alone (CBA4). */
  | "beta.no_home"
  /** Their own market takes no testers and is not one the file lets the places alone seat (CBA2). */
  | "beta.not_seatable"
  /** Their number resolves to no market at all, so there is nowhere to start from (CBA4). */
  | "beta.no_number_market"
  /** Every place the founders may give, in every market together, is taken (CBA8). */
  | "beta.ceiling_reached"
  /** The closed beta's places from this market are stopped, by a kill (CBA10). */
  | "beta.places_stopped"
  /** A rail that moves money is on in the market, and a tester never gets one (CBT2, CBA14). */
  | "beta.rails_on"
  /** The file refuses the market itself: sanctioned, refused by the model vendor, or no country's. */
  | "beta.file_refuses";

type Plane = Pick<ControlPlane, "markets" | "regimes">;

/** A market's invite cap, or nought for a market that names none. */
export function inviteCapOf(
  plane: Pick<ControlPlane, "markets">,
  market: string
) {
  return Object.hasOwn(plane.markets, market)
    ? (plane.markets[market]?.beta.inviteCap ?? 0)
    : 0;
}

/**
 * Whether a founder may make one more invite to this market now. `taken` counts testers already
 * in through an invite plus invites still open, so a cap cannot be overrun by handing out links.
 */
export function issueRefusal(input: {
  readonly world: LadderWorld & { readonly plane: Plane };
  readonly market: string;
  readonly taken: number;
  readonly hours: number;
}): InviteRefusal | undefined {
  const { world, market, taken, hours } = input;
  if (!Number.isInteger(hours) || hours < 1 || hours > inviteHours.most) {
    return "beta.hours_out_of_range";
  }
  if (marketStanding(world, market).status !== "beta") {
    return "beta.market_not_beta";
  }
  const cap = inviteCapOf(world.plane, market);
  if (cap <= 0) return "beta.no_invites_here";
  return taken >= cap ? "beta.cap_reached" : undefined;
}

/** A market's invites in each tester's own hands, or nought where only the team invites (OB2). */
export function invitesEachOf(
  plane: Pick<ControlPlane, "markets">,
  market: string
) {
  return Object.hasOwn(plane.markets, market)
    ? (plane.markets[market]?.beta.invitesEach ?? 0)
    : 0;
}

/** Who an invite is from, as its row says, for counting each tester's own (OB2). */
export function testerIssuer(subject: string) {
  return `tester:${subject.slice(0, 16)}`;
}

/**
 * How many invites this person could hand out right now (decision OB2): nought unless their market
 * stands at `beta`, and never more than the market's cap has room for, counting open invites, or
 * than their own allowance has left. The team's own invites have no allowance of their own. This is
 * the number the welcome says, so it is the number `/invite` gives.
 */
export function invitesLeft(input: {
  readonly world: LadderWorld & { readonly plane: Plane };
  readonly market: string;
  /** Testers in through an invite plus invites still open, as `issueRefusal` counts them. */
  readonly taken: number;
  /** Of those, the ones this person handed out. */
  readonly takenByThem: number;
  readonly team: boolean;
}) {
  const { world, market } = input;
  if (marketStanding(world, market).status !== "beta") return 0;
  const room = Math.max(0, inviteCapOf(world.plane, market) - input.taken);
  if (input.team) return room;
  const own = Math.max(
    0,
    invitesEachOf(world.plane, market) - input.takenByThem
  );
  return Math.min(room, own);
}

/** One invite, as its row says. */
export interface InviteState {
  readonly market: string;
  readonly expiresAt: number;
  readonly acceptedAt: number | undefined;
  readonly revokedAt: number | undefined;
  /** A place in the market of places alone: the market the person's own number places them in. */
  readonly seatedFrom?: string | undefined;
  /** Who made it: a founder's link's places start `friends:` (WD6). */
  readonly issuedBy?: string | undefined;
}

/**
 * Whether a place is one the founders gave by `beta accept` (CBA8), bounded by the file's one
 * ceiling, rather than a code (LB2) or a founder's link's (WD6), each bounded by its market's cap.
 */
export function givenByFounders(invite: InviteState) {
  return invite.issuedBy?.startsWith("friends:") === false;
}

export type AcceptRefusal =
  | InviteRefusal
  | "beta.invite_expired"
  | "beta.invite_used"
  | "beta.invite_revoked"
  /** The tester's number places them in another market than the one it was made for. */
  | "beta.invite_wrong_market";

/**
 * Whether a tester whose number places them in `market` may spend this invite now. The market
 * must still stand at `beta` and still have room, because either can change after a link goes out.
 */
export function acceptRefusal(input: {
  readonly world: LadderWorld & { readonly plane: Plane };
  readonly invite: InviteState;
  readonly market: string;
  /** Testers already in through an invite, not counting this one. */
  readonly accepted: number;
  /**
   * Whether a rail that moves money is on in the market as it runs (`railsOpenIn`): a tester never
   * gets one, so the code is left unspent (CBT2, CBA14). Asked of every caller.
   */
  readonly railsOn: boolean;
}): AcceptRefusal | undefined {
  const { world, invite, market, accepted } = input;
  if (invite.revokedAt !== undefined) return "beta.invite_revoked";
  if (invite.acceptedAt !== undefined) return "beta.invite_used";
  if (invite.expiresAt <= world.now) return "beta.invite_expired";
  if (invite.market !== market) return "beta.invite_wrong_market";
  if (marketStanding(world, market).status !== "beta") {
    return "beta.market_not_beta";
  }
  // A rail that moves money never reaches a tester, by a code either: it stays unspent (CBT2, CBA14).
  if (input.railsOn) return "beta.rails_on";
  const cap = inviteCapOf(world.plane, market);
  if (cap <= 0) return "beta.no_invites_here";
  return accepted >= cap ? "beta.cap_reached" : undefined;
}

/** Whether a market at this status takes closed-beta testers: `internal` with the founders, or `beta`. */
export function takesTesters(status: string | undefined) {
  return status === "internal" || status === "beta";
}

/**
 * Whether the founders may give a waitlist entry a place in this market now (the founders,
 * 2026-11-24, answer (a), decision CBT3): a market standing at `internal`, where a closed-beta
 * tester stands with the founders and gets what they get, or at `beta`. It counts against the
 * market's `beta.inviteCap` with every invite, open or spent, so the cap holds as it does for LB2.
 */
export function grantRefusal(input: {
  readonly world: LadderWorld & { readonly plane: Plane };
  readonly market: string;
  readonly taken: number;
  /**
   * A place the founders give by `beta accept` (CBA8): every live place in every market, and the
   * file's one ceiling on them. Given, the ceiling is the bound, whatever the market's own cap;
   * left out (a founder's link, WD6), the market's own cap is, as before.
   */
  readonly everywhere?:
    | { readonly taken: number; readonly ceiling: number }
    | undefined;
}): InviteRefusal | undefined {
  if (!takesTesters(marketStanding(input.world, input.market).status)) {
    return "beta.market_closed_to_testers";
  }
  if (placesStopped(input.world.plane, input.market)) {
    return "beta.places_stopped";
  }
  if (input.everywhere !== undefined) {
    return input.everywhere.taken >= input.everywhere.ceiling
      ? "beta.ceiling_reached"
      : undefined;
  }
  const cap = inviteCapOf(input.world.plane, input.market);
  if (cap <= 0) return "beta.no_invites_here";
  return input.taken >= cap ? "beta.cap_reached" : undefined;
}

/**
 * Whether a market takes its own testers now (CBA14): standing at `internal` or `beta`, with no hold
 * on it or on its country. A held market's people are seated in the market of places alone instead,
 * even where it stands at `internal` (Québec on the host), so they get nothing of it.
 */
export function ownMarketTakesTesters(
  plane: Pick<ControlPlane, "markets">,
  market: string,
  standing: string | undefined
) {
  const own = Object.hasOwn(plane.markets, market)
    ? plane.markets[market]
    : undefined;
  const parent =
    own?.subdivision !== undefined &&
    Object.hasOwn(plane.markets, own.subdivision.of)
      ? plane.markets[own.subdivision.of]
      : undefined;
  return (
    takesTesters(standing) &&
    (own?.holds.length ?? 0) + (parent?.holds.length ?? 0) === 0
  );
}

/** The file's one market of places alone (CBA1), or nothing where it names none. */
export function homeMarketOf(plane: Pick<ControlPlane, "markets">) {
  return Object.entries(plane.markets).find(
    ([, market]) => market.placesOnly
  )?.[0];
}

/**
 * Whether someone whose own number places them in `from` may be seated in `home` now (CBA2, CBA3,
 * CBA14): `from` is still on the list the file computes, its places are not stopped by a kill, and
 * it stands neither `off` nor `deny` in the plane as it runs. A hold on `from`, the file's or a row's,
 * does not reach the seat: a seat needs nothing of the person's own market to open (the founder's
 * ruling of 2026-12-07). The kill for a seat is `pnpm ctl beta stop`, or a row that shuts the market.
 */
export function seatHolds(
  plane: Pick<ControlPlane, "markets">,
  home: string,
  from: string
) {
  const place = Object.hasOwn(plane.markets, home)
    ? plane.markets[home]
    : undefined;
  const own = Object.hasOwn(plane.markets, from)
    ? plane.markets[from]
    : undefined;
  return (
    place?.placesOnly === true &&
    place.beta.placesStopped !== true &&
    (place.beta.seatsFrom ?? []).includes(from) &&
    own !== undefined &&
    !placesStopped(plane, from) &&
    own.status !== "off" &&
    own.status !== "deny"
  );
}

/**
 * Whether a kill stopped the closed beta's places from this market, or from the country of a
 * sub-national key (CBA10).
 */
export function placesStopped(
  plane: Pick<ControlPlane, "markets">,
  market: string
) {
  const own = Object.hasOwn(plane.markets, market)
    ? plane.markets[market]
    : undefined;
  const parent =
    own?.subdivision !== undefined &&
    Object.hasOwn(plane.markets, own.subdivision.of)
      ? plane.markets[own.subdivision.of]
      : undefined;
  return (
    own?.beta.placesStopped === true || parent?.beta.placesStopped === true
  );
}

/** One listed tester's own terms in a market, or nothing where none are set (CBA12). */
export function termsOf(
  plane: Pick<ControlPlane, "markets">,
  market: string,
  subject: string
) {
  const terms = Object.hasOwn(plane.markets, market)
    ? plane.markets[market]?.beta.terms
    : undefined;
  return terms !== undefined && Object.hasOwn(terms, subject)
    ? terms[subject]
    : undefined;
}

/**
 * The market a person's own rules come from (CBA12): their own market where they are seated in the
 * market of places alone, else the market they are served in. The crisis line reads this, so a
 * seated person keeps their own country's.
 */
function ownMarketOf(
  plane: Pick<ControlPlane, "markets">,
  market: string,
  subject: string | undefined
) {
  const place = Object.hasOwn(plane.markets, market)
    ? plane.markets[market]
    : undefined;
  const seats = place?.placesOnly === true ? (place.beta.seats ?? {}) : {};
  const from =
    subject !== undefined && Object.hasOwn(seats, subject)
      ? seats[subject]
      : undefined;
  return from !== undefined && Object.hasOwn(plane.markets, from)
    ? from
    : market;
}

/**
 * The crisis line a person hears (CBA12): their own market's, as the file words it, where they are
 * seated in the market of places alone and their own market names one; else their market's own.
 * Rows cannot change a crisis line (G1), so the effective plane's is the file's.
 */
export function crisisResourceFor(
  plane: Pick<ControlPlane, "markets">,
  market: string,
  subject: string | undefined
) {
  const own = ownMarketOf(plane, market, subject);
  const ownLine =
    own === market ? undefined : plane.markets[own]?.safety.crisisResource;
  return ownLine ?? plane.markets[market]?.safety.crisisResource ?? null;
}

/**
 * Whether this subject is seated in the market of places alone and their seat still holds (CBA3):
 * the gate asks it on every call there, so a schedule, a proactive message or an MCP call that never
 * passes the door is held to it as a chat turn is.
 */
export function seatedHere(
  plane: Pick<ControlPlane, "markets">,
  home: string,
  subject: string
) {
  const place = Object.hasOwn(plane.markets, home)
    ? plane.markets[home]
    : undefined;
  const seats = place?.beta.seats ?? {};
  const from = Object.hasOwn(seats, subject) ? seats[subject] : undefined;
  return from !== undefined && seatHolds(plane, home, from);
}

/** Where `beta accept` puts a place: the number's own market, or the market of places alone. */
export type PlaceChoice =
  | {
      readonly market: string;
      readonly seatedFrom: string | undefined;
      /** Their own market stands below `internal`: the place puts it there, by row (CBA8). */
      readonly raise: boolean;
    }
  | { readonly refusal: InviteRefusal; readonly market: string };

/**
 * What the file reads a market as, for a place (`placeReading` in `config/markets.ts`): passed in,
 * since only the file can read its country table.
 */
export type PlaceReadingKind =
  | "seatable"
  | "own"
  | "sanctions"
  | "vendor"
  | "denied"
  | "not_a_country";

/**
 * Where a waitlist entry's place goes (decisions CBA4, CBA8, CBA14), never falling through:
 * - a market the file refuses (sanctioned fully or partly, refused by the model vendor, or no
 *   country's market) is refused, whatever it stands at;
 * - a market whose places a kill stopped is refused;
 * - their own market where it takes testers now, or, where it stands at `waitlist` and the file reads
 *   it as their own (its law read, its data policy the default's, nothing holding it), their own
 *   market raised to `internal` by the place's row, keeping every rule of its own;
 * - else a seat in the market of places alone: every seatable country, every held market, a stricter
 *   reading of residency and a country the vendor's list does not confirm, which needs nothing of
 *   their own market to open;
 * and every place inside the file's one ceiling on every place together.
 */
export function placeFor(input: {
  readonly world: LadderWorld & { readonly plane: Plane };
  readonly own: string;
  readonly reading: PlaceReadingKind;
  readonly everywhere: { readonly taken: number; readonly ceiling: number };
}): PlaceChoice {
  const { world, own, reading, everywhere } = input;
  if (reading !== "seatable" && reading !== "own") {
    return { refusal: "beta.file_refuses", market: own };
  }
  if (placesStopped(world.plane, own)) {
    return { refusal: "beta.places_stopped", market: own };
  }
  const standing = marketStanding(world, own).status;
  const ceiling =
    everywhere.taken >= everywhere.ceiling ? "beta.ceiling_reached" : undefined;
  if (ownMarketTakesTesters(world.plane, own, standing) || reading === "own") {
    // Only a market standing at `waitlist` is raised: one a kill shut, held or denied is not.
    if (!takesTesters(standing) && standing !== "waitlist") {
      return { refusal: "beta.market_closed_to_testers", market: own };
    }
    return ceiling === undefined
      ? { market: own, seatedFrom: undefined, raise: !takesTesters(standing) }
      : { refusal: ceiling, market: own };
  }
  const home = homeMarketOf(world.plane);
  if (home === undefined) return { refusal: "beta.no_home", market: own };
  if (!seatHolds(world.plane, home, own)) {
    return { refusal: "beta.not_seatable", market: own };
  }
  const there = grantRefusal({ world, market: home, taken: 0, everywhere });
  return there === undefined
    ? { market: home, seatedFrom: own, raise: false }
    : { refusal: there, market: home };
}

/** Who a place from a founder's invite link is from, as its row says, for its count (WD6). */
export function friendIssuer(subject: string) {
  return `friends:${subject.slice(0, 16)}`;
}

/**
 * Whether a friend who signed up through a founder's invite link may be given a place (WD6): only
 * in a market standing exactly where the inviter's own does, and one that takes testers there, so
 * the friend gets what the inviter gets and never a status the market does not serve them at; then
 * as `beta accept` gives one, inside the market's cap (`grantRefusal`).
 */
export function friendGrantRefusal(input: {
  readonly world: LadderWorld & { readonly plane: Plane };
  readonly market: string;
  readonly inviterMarket: string;
  readonly taken: number;
}): InviteRefusal | undefined {
  const theirs = marketStanding(input.world, input.market).status;
  const inviter = marketStanding(input.world, input.inviterMarket).status;
  if (theirs !== inviter || !takesTesters(theirs)) {
    return "beta.market_closed_to_testers";
  }
  return grantRefusal(input);
}

/** Who a place from a waitlist lead's own link is from, as its row says (WLA2): one place a lead. */
export function leadIssuer(leadHash: string) {
  return `lead:${leadHash.slice(0, 16)}`;
}

/**
 * Whether a lead's own link may place this number now (WLA2): the number's own market takes its own
 * testers (`internal` or `beta`, no hold), its places are not stopped, and no rail that moves money
 * is open there (CBT2, CBA14). Bounded by the file's one ceiling as `beta accept` is (CBA8), never by
 * the market's own cap, which the caller counts under its lock. No market is raised and no seat in
 * the market of places alone is made: a number whose own market takes no testers is not placed.
 */
export function leadGrantRefusal(input: {
  readonly world: LadderWorld & { readonly plane: Plane };
  readonly market: string;
  /**
   * Whether a rail that moves money is on in the market as it runs (`railsOpenIn`, which this pure
   * file cannot import without a cycle): a tester never gets one (CBT2, CBA14). Asked of every caller.
   */
  readonly railsOn: boolean;
}): InviteRefusal | undefined {
  const { world, market } = input;
  if (
    !ownMarketTakesTesters(
      world.plane,
      market,
      marketStanding(world, market).status
    )
  ) {
    return "beta.market_closed_to_testers";
  }
  if (placesStopped(world.plane, market)) return "beta.places_stopped";
  return input.railsOn ? "beta.rails_on" : undefined;
}

/**
 * Whether the person whose own message just proved a number may spend the place it was given
 * (CBT3): as an invite is spent, at a market standing at `internal` or `beta`.
 */
export function grantAcceptRefusal(input: {
  readonly world: LadderWorld & { readonly plane: Plane };
  readonly invite: InviteState;
  readonly market: string;
  /** Testers already in through an invite or a place, not counting this one. */
  readonly accepted: number;
  /**
   * Places spent in every market, not counting this one, and the file's ceiling on them (CBA8): a
   * place the founders gave by `beta accept` is bounded by these, whatever the market's own cap.
   */
  readonly everywhere?:
    | { readonly taken: number; readonly ceiling: number }
    | undefined;
  /**
   * Whether a rail that moves money is on in the market as it runs (`railsOpenIn`): a tester never
   * gets one, so the place is left unspent (CBT2, CBA14). Asked of every caller.
   */
  readonly railsOn: boolean;
}): AcceptRefusal | undefined {
  const { world, invite, market, accepted } = input;
  if (invite.revokedAt !== undefined) return "beta.invite_revoked";
  if (invite.acceptedAt !== undefined) return "beta.invite_used";
  if (invite.expiresAt <= world.now) return "beta.invite_expired";
  if (invite.market !== market) return "beta.invite_wrong_market";
  // A country held, shut or taken off the list between the accept and their first message (CBA3).
  if (
    world.plane.markets[market]?.placesOnly === true &&
    (invite.seatedFrom === undefined ||
      !seatHolds(world.plane, market, invite.seatedFrom))
  ) {
    return "beta.not_seatable";
  }
  // A rail that moves money never reaches a tester: the place is left unspent (CBT2, CBA14).
  if (input.railsOn) return "beta.rails_on";
  return grantRefusal({
    world,
    market,
    taken: accepted,
    everywhere: input.everywhere,
  });
}

/**
 * The line someone hears whose invite could not be spent, in place of the market's plain beta line,
 * which to someone holding an invite reads as a mistake (decision TV6). `ended` is for
 * a tester whose window ran out and whose access a founder has taken off.
 */
export type BetaRefusalLine = Extract<
  keyof BetaCopy,
  | "inviteExpired"
  | "inviteUsed"
  | "inviteRevoked"
  | "inviteWrongMarket"
  | "ended"
>;

/** The invite's own line for a refusal about the invite; one about the market keeps its own. */
export function refusalLineOf(
  refusal: AcceptRefusal
): BetaRefusalLine | undefined {
  switch (refusal) {
    case "beta.invite_expired":
      return "inviteExpired";
    case "beta.invite_used":
      return "inviteUsed";
    case "beta.invite_revoked":
      return "inviteRevoked";
    case "beta.invite_wrong_market":
      return "inviteWrongMarket";
    default:
      return undefined;
  }
}

/** The allowlist with one more tester on it, in order, with no repeat. */
export function withTester(allowlist: readonly string[], subject: string) {
  return allowlist.includes(subject) ? [...allowlist] : [...allowlist, subject];
}

/** The allowlist with that tester gone. */
export function withoutTester(allowlist: readonly string[], subject: string) {
  return allowlist.filter((entry) => entry !== subject);
}

/** The override path that holds a market's allowlist. */
export function allowlistPath(market: string) {
  return `markets.${market}.beta.allowlist`;
}

/** The override path that holds the seats of a market of places alone (CBA3). */
export function seatsPath(market: string) {
  return `markets.${market}.beta.seats`;
}

/** The seats with one more person, seated from their own market. */
export function withSeat(
  seats: Readonly<Record<string, string>>,
  subject: string,
  from: string
) {
  return { ...seats, [subject]: from };
}

/** The seats with that person's gone. */
export function withoutSeat(
  seats: Readonly<Record<string, string>>,
  subject: string
) {
  return Object.fromEntries(
    Object.entries(seats).filter(([each]) => each !== subject)
  );
}

const allowlistPathPattern = /^markets\.([^.]+)\.beta(?:\.allowlist)?$/u;

/**
 * Whether a stored change adds anyone to a beta allowlist. Adding is opening a market to someone,
 * so in production it goes through `pnpm ctl beta` and its ledger rows, never `pnpm ctl set`.
 */
const listedSchema = z.array(z.string());
const betaBlockSchema = z.looseObject({ allowlist: listedSchema });

export function addsToAllowlist(input: {
  readonly path: string;
  readonly value: JsonValue;
  readonly current: readonly string[];
}) {
  if (!allowlistPathPattern.test(input.path)) return false;
  // Whatever does not read as a list adds nobody, and the plane refuses it on its own.
  const next = input.path.endsWith(".allowlist")
    ? listedSchema.safeParse(input.value).data
    : betaBlockSchema.safeParse(input.value).data?.allowlist;
  return (next ?? []).some((entry) => !input.current.includes(entry));
}

/** Which market an allowlist path names. */
export function allowlistMarketOf(path: string) {
  return allowlistPathPattern.exec(path)?.[1];
}
