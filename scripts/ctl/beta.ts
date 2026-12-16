/**
 * `pnpm ctl beta`: invite one tester into a market that stands at `beta`, with a cohort and a
 * window if the founder gives them, take an invite back, and list them (decision LB2). Adding someone
 * to an allowlist opens a market to them, so in production this is the only way to do it, and every
 * step is on the audit ledger. Nothing here sends anything: the founder passes the link on
 * themselves, and the window's lines go from the agent only once a founder has said go (TV5).
 *
 * The beta gate's B6 (decisions TV3 to TV7): `check` says which market a number falls in and the
 * room left, keeping nothing (P9); `notices` says what the windows owe and whether a founder has
 * said go; `end` takes off the testers whose window has ended; `extend` gives one more days;
 * `report` counts each market's and cohort's invites, with every count of testers floored as the
 * console floors it (BG2-OPS); and `packs` says which sector hooks our own reader can back (G10).
 *
 * The closed beta (the founders, 2026-11-24, FD2; decisions CBT3 and CBT7 to CBT10): `waitlist`
 * lists the entries the founders choose from by a short reference and a masked number, `--reveal`
 * shows one entry's number on the ledger so they can reach out, and `accept` gives an entry a place
 * bound to its number, where the founders stand (`internal`, answer (a)) or at `beta`. It sends
 * nothing (CBT20): it prints the email's words for the founders, who reach out themselves, and the
 * address the entry kept, if any, marked as not proven to be the number's, since anyone can type
 * a number on the waitlist page; that address is deleted in the accept's own transaction. The
 * person signs up at the site with that number, their own message proving it lets them in, and
 * they get what the founders get.
 */
import {
  homeMarketOf,
  inviteCapOf,
  inviteHours,
  invitesLeft,
  issueRefusal,
  placeFor,
  seatHolds,
  testerIssuer,
} from "@core/beta/invite";
import { filePlaceReading } from "@config/control-plane";
import type { InviteRefusal } from "@core/beta/invite";
import {
  cohortOf,
  extendedDays,
  noticeDue,
  noticeRefusal,
  testerCard,
  windowDays,
  windowEndsAt,
} from "@core/beta/window";
import type { BetaCohort, NoticeRefusal } from "@core/beta/window";
import { watchPacks } from "@config/watch-packs";
import { quotablePacks } from "@core/control-plane/watch-packs";
import { marketStanding } from "@core/compliance/ladder";
import type { PolicyWorld } from "@core/control-plane/decide";
import { ownEntry, railsOpenIn } from "@core/control-plane/decide";
import { geoAllowed } from "@core/control-plane/geo";
import { resolveMarketForPhone } from "@core/control-plane/market-resolution";
import type { ControlPlane, DataHandling } from "@core/control-plane/types";
import { acceptanceEmail } from "@core/beta/acceptance";
import { maskedNumber, readTypedNumber } from "@core/portal/number";
import { maskedEmail } from "@core/portal/form";
import { phoneReachableOrigin } from "@core/net/origin";
import { appsOpenIn } from "@core/portal/routing";
import type { PortalApp } from "@core/portal/routing";
import {
  closedBeta,
  googleTesting,
  landingSite,
  waitlistInvite,
} from "@config/settings";
import { smallCell } from "@app/ops/api/v1/answers/suppress";
import { readAuditKeyring } from "@db/services/audit/keys";
import {
  cohortCounts,
  extendBetaWindow,
  acceptanceSent,
  claimAcceptanceEmail,
  restoreAcceptanceEmail,
  inviteCounts,
  placesEverywhere,
  setPlaceTerms,
  issueBetaInvite,
  listBetaInvites,
  revokeBetaInvite,
  acceptFromWaitlist,
  windowsEnded,
  windowsToNotice,
} from "@db/services/beta";
import {
  listWaitlist,
  openWaitlistEmail,
  openWaitlistNumber,
  revealWaitlistEntry,
  waitlistRef,
} from "@db/services/waitlist";
import {
  blockWaitlistDomain,
  blockWaitlistLead,
  inviteWaitlistLead,
  leadBlocked,
  leadInviteState,
  leaveWaitlistLead,
  leadRef,
  listBlockedDomains,
  listWaitlistLeads,
  maskedLeadEmail,
  openLeadEmail,
  openLeadName,
  revealWaitlistLead,
  unblockWaitlistDomain,
  unblockWaitlistLead,
} from "@db/services/waitlist-leads";
import type {
  LeadBlockRefusal,
  LeadInviteRefusal,
} from "@db/services/waitlist-leads";
import { subjectHash } from "@shared/identity/subject-hash";
import { listControlPlaneOverrides } from "@db/services/control-plane";
import type { AgentMailPort } from "@core/ports/agent-mail";
import type { ControlPlaneDatabase } from "@db/services/control-plane";
import { parseEnvOverrides } from "@core/control-plane/overrides";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { RefusedError, refusedIfUnreachable, UsageError } from "./errors";

export const betaUsage = `  beta invite --market <id> [--hours 48] [--cohort investor|business|everyday] [--days 30]
                                    One single-use invite to a market standing at beta, with a
                                    cohort and days of access from the day it is spent if given.
                                    Prints the code and the Telegram start payload. Sends nothing
  beta revoke <invite id | w-ref> --reason "..."
                                    Take an invite back. A spent one takes its tester off the list
  beta waitlist [--market <id>] [--json]
                                    The waitlist by reference and masked number, and who is in
  beta waitlist --reveal <w-ref> --reason "..."
                                    One entry's number in full, to reach out. On the ledger.
                                    The landing site's list (l-ref) is listed beside it by masked
                                    email, with its welcome note and its invite (a founder invites
                                    one at /ops/waitlist); --reveal <l-ref> shows one's name and
                                    email, on the ledger
  beta waitlist --remove <l-ref> --reason "..."
                                    Take one of the landing site's list off. On the ledger
  beta waitlist --invite <l-ref> [--hours 168] --reason "..."
                                    Invite one of the landing site's list: a single-use link of its
                                    own, mailed by the sweep; their own message proving the number
                                    they type on its page gives the place. As /ops/waitlist does
  beta waitlist --block <l-ref> | --unblock <l-ref> --reason "..."
                                    Block a lead (never invited; an open link or unspent place
                                    taken back), or unblock it. On the ledger
  beta waitlist --block-domain <domain> | --unblock-domain <domain> --reason "..."
                                    Block every lead at an email domain or under it (never a
                                    personal-mail one), or unblock it. On the ledger by its hash.
                                    For --remove, --invite and these four, --reason is asked but
                                    not kept: the ledger holds a fixed code for each (WLA24)
  beta accept <w-ref | +number> --reason "..." [--as founder] [--send] [--cohort ...] [--days 30]
                                    Give a waitlist entry a place, bound to its number, in any
                                    market the file does not refuse (sanctioned, refused by the
                                    model vendor), inside the file's one ceiling on every place:
                                    their own market (raised to internal by the place's row where
                                    it stands below), or a seat in the closed beta's market of
                                    places alone. Without --send it sends nothing: prints the email
                                    and any address the entry left, unproven, then deleted. With
                                    --send it mails it from the product's own sender first
  beta resend <invite id>           Try the acceptance email once more, where --send could not send it
  beta set <invite id | w-ref> --reason "..." [--level founder|tester] [--day <dollars>|tester]
                                    [--window <days>|none] [--off <feature,...>] [--on <feature,...>]
                                    [--pause | --resume]
                                    One place's own terms, in one transaction, on the ledger.
                                    Founder level is the market's day and no window, never an
                                    operator's powers; a day is never above the market's
  beta stop <market> --reason "..." A kill for the closed beta's places from one market: its
                                    listed testers and anyone seated from it are turned away
  beta list [--market <id>] [--json]
  beta check <+number>              Which market a number falls in, and the room left there.
                                    Keeps nothing
  beta notices [--market <id>]      The window lines due now, and whether a founder has said go
  beta end [--market <id>] [--apply --reason "..."]
                                    Testers whose window has ended. --apply takes each off the list
  beta extend <invite id> --days <n>
                                    More days for one tester's window, up to ${String(windowDays.most)}
  beta card <invite id> [--json]    One tester's cohort, window, invites left and state, and nothing about who they are
  beta report [--market <id>] [--json]
                                    Each market's and cohort's invites, testers floored as /ops is
  beta packs [--market <id>]        The sector watch packs, and which hooks our reader can back`;

const refusalWords = {
  "beta.market_not_beta":
    "it does not stand at beta today. pnpm ctl compliance --market <id> --for beta says why.",
  "beta.no_invites_here":
    "its beta.inviteCap is nought, so it takes no invited testers.",
  "beta.cap_reached":
    "its invite cap is taken by testers and open invites. Revoke one first.",
  "beta.none_left": "that tester's own invites are all out.",
  "beta.hours_out_of_range": `--hours takes a whole number from 1 to ${String(inviteHours.most)}.`,
  "beta.market_closed_to_testers":
    "it stands at neither internal nor beta today, so nobody there is served. pnpm ctl compliance --market <id> says why.",
  "beta.no_home":
    "their own market takes no testers, and the file names no market of places alone to seat them in.",
  "beta.not_seatable":
    "their own market stands at neither internal nor beta today, so it takes no testers, and the closed beta's places alone may not seat its numbers.",
  "beta.no_number_market":
    "their number places them in no market, so there is nowhere to start from.",
  "beta.ceiling_reached": `every place the file allows is taken: ${String(closedBeta.placesCeiling)} in every market together (closedBeta.placesCeiling). Revoke one first.`,
  "beta.places_stopped":
    "the closed beta's places from it are stopped, by a kill (markets.<id>.beta.placesStopped). pnpm ctl unset takes the kill away, on the ledger.",
  "beta.rails_on":
    "a rail that moves money is on there, and a tester never gets one: pnpm ctl payment-rails off first.",
  "beta.file_refuses": "the file does not let anyone in from it.",
} as const satisfies Readonly<Record<InviteRefusal, string>>;

/**
 * A refusal of a place in plain words (CBA4): the file's own reasons where their country may not
 * be seated, or what changed at run time where the file would seat it, and what would open it.
 */
function placeRefusalWords(
  refusal: InviteRefusal,
  market: string,
  own: string,
  home: string | undefined
) {
  const words = refusalWords[refusal].replace("<id>", market);
  if (refusal === "beta.file_refuses") {
    return `${own}: ${readingWords(own)}`;
  }
  if (refusal !== "beta.not_seatable" || home === undefined) {
    return market === own || refusal === "beta.no_home"
      ? words
      : `${words} (${market})`;
  }
  return `${words} The file would seat ${own}, but its places are stopped, or it is shut, as it runs now: pnpm ctl get markets.${own} says which.`;
}

/** Why the file lets nobody in from a market, in its own plain words (CBA8). */
function readingWords(own: string) {
  const reading = filePlaceReading(own);
  return "reasons" in reading
    ? `${reading.reasons.join("; ")}. Configuration cannot change this: it takes a reviewed change of the file.`
    : "the file lets it in.";
}

/** `--as founder` or `--level founder|tester` (CBA12). */
function levelOf(
  raw: string | undefined,
  flag: string
): "founder" | "tester" | undefined {
  if (raw === undefined) return undefined;
  if (raw === "founder" || raw === "tester") return raw;
  throw new UsageError(`${flag} takes founder or tester.`);
}

/**
 * Who set a market's status other than the file, if anyone: a database row or the environment, and
 * what to. A place raises a market only from the file's own `waitlist` (CBA8).
 */
async function statusSetElsewhere<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: BetaContext<TQuery, TSchema> & {
    readonly database: ControlPlaneDatabase<TQuery, TSchema>;
  },
  market: string
) {
  const paths = new Set([`markets.${market}.status`, `markets.${market}`]);
  const stored = await refusedIfUnreachable(
    listControlPlaneOverrides(context.database)
  );
  const row = stored.find((entry) => paths.has(entry.path));
  if (row !== undefined) {
    return { by: "a database row", value: JSON.stringify(row.value) };
  }
  const entry = parseEnvOverrides(
    context.readEnv("CONTROL_PLANE_OVERRIDES")
  ).entries.find(({ path }) => paths.has(path));
  return entry === undefined
    ? undefined
    : { by: "the environment", value: JSON.stringify(entry.value) };
}

/** A dollar amount typed for `--day`, as micro-dollars, or `null` for "tester" (CBA12). */
function dayOf(raw: string) {
  if (raw === "tester") return null;
  const dollars = Number(raw);
  if (!Number.isFinite(dollars) || dollars < 0.1 || dollars > 100) {
    throw new UsageError(
      "--day takes dollars from 0.10 to 100, or tester for a tester's day."
    );
  }
  return Math.round(dollars * 1_000_000);
}

/** Feature names typed as `a,b`, each one a market names (CBA12). */
function featuresOf(raw: string | undefined, known: ReadonlySet<string>) {
  if (raw === undefined) return undefined;
  const names = raw
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  const unknown = names.filter((name) => !known.has(name));
  if (names.length === 0 || unknown.length > 0) {
    throw new UsageError(
      `--off and --on take feature names the market lists, such as imageGeneration${unknown.length > 0 ? `; not ${unknown.join(", ")}` : ""}.`
    );
  }
  return names;
}

/**
 * What the operator is told about Google after letting someone in (the founders' answer (g)). Once
 * `googleTesting.publishedAt` records that the app left Testing, no test-user entry is needed, Google
 * shows its unverified screen, and at most 100 people can ever connect it until it is verified.
 * Until then the app is taken to be in Testing, where each person needs a test-user entry.
 */
function googleNote(): string {
  return googleTesting.publishedAt === undefined
    ? "Google needs a test-user entry while your Google app is in Testing: add their Google address as a test user in Google's console, or they cannot connect, and each sign-in lasts 7 days. Once the app is published, set googleTesting.publishedAt in config/settings.ts."
    : "Google needs no test-user entry now: the app is published and unverified, so Google shows its unverified screen (they tap Advanced, then Go to the app), and at most 100 people can ever connect it until it is verified.";
}

const noticeWords = {
  "beta.not_beta": "it does not stand at beta, so nobody there is a tester",
  "beta.no_go":
    'no founder has said go: pnpm ctl set markets.<id>.features.betaNotices true --reason "..." turns them on',
} as const satisfies Readonly<Record<NoticeRefusal, string>>;

const actions = [
  "invite",
  "waitlist",
  "accept",
  "revoke",
  "list",
  "card",
  "check",
  "notices",
  "end",
  "extend",
  "report",
  "packs",
  "set",
  "stop",
  "resend",
] as const;
type BetaAction = (typeof actions)[number];

function actionOf(raw: string | undefined): BetaAction | undefined {
  return actions.find((action) => action === raw);
}

/** Whole days from 1 to the most a window can be, or a usage error. */
function daysOf(raw: string) {
  const days = Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > windowDays.most) {
    throw new UsageError(
      `--days takes a whole number from 1 to ${String(windowDays.most)}.`
    );
  }
  return days;
}

/**
 * A count of testers as the console shows it (BG2-OPS, `smallCell`): under 5 it is "<5" here, in
 * the cell, and under 10 it is withheld once it leaves it as JSON.
 */
function floored(people: number, leaving: boolean) {
  const floor = leaving ? smallCell.leavingCell : smallCell.inCell;
  return people < floor ? null : people;
}

/** A floored count in the terminal. */
function shownCount(value: number | null) {
  return value === null ? `<${String(smallCell.inCell)}` : String(value);
}

interface BetaContext<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> {
  readonly database?: ControlPlaneDatabase<TQuery, TSchema> | undefined;
  readonly actor: string;
  readonly now: () => number;
  readonly readEnv: (name: string) => string | undefined;
  readonly production: boolean;
  print(line: string): void;
  /**
   * Which chat apps this deployment's doors open, as the sign-up page reads them (the bot's door,
   * the iMessage line), for the acceptance email's steps (OB-2).
   */
  readonly doors?:
    | (() => Promise<Readonly<Record<PortalApp, boolean>>>)
    | undefined;
  /**
   * The product's own mail sender, where one serves this deployment (CBA14), with its vendor's
   * declaration, which the person's own market's data policy is read against (OBR6).
   */
  readonly mail?:
    | (() => Promise<
        | {
            readonly port: Pick<AgentMailPort, "send" | "domain">;
            readonly handling?: DataHandling | undefined;
          }
        | undefined
      >)
    | undefined;
}

const enforcementOrder = [
  "none",
  "best-effort",
  "config-flag",
  "contract",
  "endpoint-bound",
] as const;

/**
 * Why the acceptance email may not go through this mail vendor to someone whose own market is
 * `home` (OBR6): where it processes, keeps and logs the mail, how strictly, and for how long, against
 * that market's data policy (the gate's location, enforcement and retention tests, and none of its
 * others), or nothing when it fits. No declaration never fits.
 */
function mailPolicyRefusal(
  plane: Pick<ControlPlane, "markets">,
  home: string,
  handling: DataHandling | undefined
) {
  const policy = ownEntry(plane.markets, home)?.dataPolicy;
  if (handling === undefined || policy === undefined) {
    return `nothing says where the mail service keeps mail, against ${home}'s data policy`;
  }
  const claims = [
    ["processes", handling.processing, policy.allowProcessingIn],
    ["keeps", handling.atRest, policy.allowAtRestIn],
    ["logs", handling.metadata, policy.allowMetadataIn],
  ] as const;
  const outside = claims.filter(
    ([, claim, allowed]) =>
      !geoAllowed(claim.geo, allowed) ||
      enforcementOrder.indexOf(claim.enforcement) <
        enforcementOrder.indexOf(policy.minEnforcement)
  );
  if (outside.length > 0) {
    return `the mail service ${outside.map(([what]) => what).join(", ")} mail where ${home}'s data policy does not allow`;
  }
  if (
    handling.retention.defaultContentDays === "no-fixed-limit" &&
    !policy.namedExceptions.includes("open-retention")
  ) {
    return `the mail service keeps mail with no fixed limit, which ${home}'s data policy does not allow`;
  }
  return undefined;
}

export async function runBeta<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: BetaContext<TQuery, TSchema>,
  world: () => Promise<PolicyWorld>,
  action: string | undefined,
  options: {
    readonly id: string | undefined;
    readonly market: string | undefined;
    readonly hours: string | undefined;
    readonly reason: string | undefined;
    readonly json: boolean;
    readonly cohort?: string | undefined;
    readonly days?: string | undefined;
    readonly apply?: boolean | undefined;
    readonly reveal?: string | undefined;
    /** One of the landing site's list to take off, by its `l-` reference (JWL12). */
    readonly remove?: string | undefined;
    /** A lead to invite, block or unblock, by its `l-` reference, and a domain to (un)block (WLA13). */
    readonly invite?: string | undefined;
    readonly block?: string | undefined;
    readonly unblock?: string | undefined;
    readonly blockDomain?: string | undefined;
    readonly unblockDomain?: string | undefined;
    readonly as?: string | undefined;
    readonly send?: boolean | undefined;
    readonly level?: string | undefined;
    readonly day?: string | undefined;
    readonly window?: string | undefined;
    readonly off?: string | undefined;
    readonly on?: string | undefined;
    readonly pause?: boolean | undefined;
    readonly resume?: boolean | undefined;
  },
  /** `pnpm ctl set`'s own way to a row, for `beta stop`'s kill (CBA10). */
  setRow?: (path: string, value: string, reason: string) => Promise<void>
) {
  const chosen = actionOf(action);
  if (chosen === undefined) {
    throw new UsageError(
      `beta takes ${actions.map((name) => `\`${name}\``).join(", ")}.`
    );
  }
  const market = options.market?.toLowerCase();
  if (chosen === "packs") {
    // G10: which hooks may be shown, from what our own reader last read whole.
    const quotable = new Set(quotablePacks(watchPacks).map((pack) => pack.id));
    const why = {
      turned_away: "turned our reader away",
      script_only: "lists its items by script, so our reader sees none",
      unreachable: "could not be read",
    } as const;
    for (const pack of watchPacks) {
      if (market !== undefined && !pack.markets.includes(market)) continue;
      context.print(
        `${pack.id} (${pack.markets.join(", ")}): ${quotable.has(pack.id) ? `"${pack.hook}"` : "hold the hook back"}`
      );
      for (const page of pack.pages) {
        context.print(
          `  ${page.name}: ${page.verdict.readable ? "read whole" : why[page.verdict.why ?? "unreachable"]} on ${page.verdict.readOn}. ${page.url}`
        );
      }
    }
    return;
  }
  const { database } = context;
  if (!database) {
    throw new RefusedError(
      "No database is configured, so nothing can be recorded. Set DATABASE_URL."
    );
  }
  const { keyring } = readAuditKeyring(context.readEnv, context.production);

  if (chosen === "card") {
    if (!options.id) throw new UsageError("beta card needs an invite id.");
    const rows = await refusedIfUnreachable(listBetaInvites(database));
    const row = rows.find((each) => each.id === options.id);
    if (!row) throw new RefusedError(`No invite has the id ${options.id}.`);
    const now = context.now();
    const policy = await world();
    // Their own invites left, as their welcome and /invite count them (OB2): a tester's alone.
    const counts =
      row.acceptedBy === null
        ? undefined
        : await refusedIfUnreachable(
            inviteCounts(database, {
              market: row.market,
              issuedBy: testerIssuer(row.acceptedBy),
              now,
            })
          );
    const card = testerCard({
      row: {
        market: row.market,
        expiresAt: row.expiresAt.getTime(),
        acceptedAt: row.acceptedAt?.getTime(),
        revokedAt: row.revokedAt?.getTime(),
        cohort: row.cohort ?? undefined,
        windowDays: row.windowDays ?? undefined,
      },
      now,
      invitesLeft:
        counts === undefined
          ? 0
          : invitesLeft({
              world: { ...policy, now },
              market: row.market,
              taken: counts.taken,
              takenByThem: counts.takenByThem,
              team: false,
            }),
    });
    if (options.json) {
      context.print(JSON.stringify({ id: row.id, ...card }, null, 2));
      return;
    }
    context.print(`${row.id} in ${card.market}: ${card.state}`);
    context.print(`cohort: ${card.cohort}`);
    context.print(
      card.window === undefined
        ? "window: none"
        : `window: ${String(card.window.days)} days, joined ${card.window.joined}, ends ${card.window.ends} (${String(card.window.daysLeft)} left)`
    );
    context.print(`invites left: ${String(card.invitesLeft)}`);
    return;
  }

  if (chosen === "list") {
    const rows = await refusedIfUnreachable(listBetaInvites(database, market));
    const now = context.now();
    const shown = rows.map((row) => {
      const ends =
        row.acceptedAt === null || row.windowDays === null
          ? undefined
          : windowEndsAt({
              acceptedAt: row.acceptedAt.getTime(),
              days: row.windowDays,
            });
      return {
        id: row.id,
        market: row.market,
        issuedBy: row.issuedBy,
        issuedAt: row.issuedAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        state: row.revokedAt
          ? "revoked"
          : row.acceptedAt
            ? ends !== undefined && ends <= now
              ? "ended"
              : "accepted"
            : row.expiresAt.getTime() <= now
              ? "expired"
              : "open",
        cohort: row.cohort ?? undefined,
        windowDays: row.windowDays ?? undefined,
        // Where a seat in the market of places alone is from (CBA1).
        from: row.seatedFrom ?? undefined,
        endsAt: ends === undefined ? undefined : new Date(ends).toISOString(),
        // Opened and never spent: the founder's note that someone tried it (P4; TV6).
        openedNotSpent: row.heldAt !== null && row.acceptedAt === null,
      };
    });
    if (options.json) {
      context.print(JSON.stringify(shown, null, 2));
      return;
    }
    if (shown.length === 0) context.print("No invites.");
    for (const row of shown) {
      const label = [
        row.from === undefined ? undefined : `from ${row.from}`,
        row.cohort,
        row.windowDays === undefined
          ? undefined
          : `${String(row.windowDays)}-day window`,
        row.openedNotSpent ? "opened, not spent" : undefined,
      ]
        .filter((part) => part !== undefined)
        .join(", ");
      context.print(
        `${row.id} ${row.market} ${row.state}${label === "" ? "" : ` (${label})`}, by ${row.issuedBy} at ${row.issuedAt}, until ${row.expiresAt}${row.endsAt === undefined ? "" : `, access ends ${row.endsAt}`}`
      );
    }
    return;
  }

  /** Where `beta accept` would put a waitlist place for this market's numbers, writing nothing (CBA4). */
  /**
   * Where `beta accept` would put a waitlist place for this market's numbers, and the room left
   * under the file's one ceiling, writing nothing (CBA4, CBA8).
   */
  const placeLine = async (own: string) => {
    const policy = await world();
    const taken = await refusedIfUnreachable(
      placesEverywhere(database, context.now())
    );
    const left = `${String(Math.max(0, closedBeta.placesCeiling - taken))} of ${String(closedBeta.placesCeiling)} places left in every market together`;
    const choice = placeFor({
      world: policy,
      own,
      reading: filePlaceReading(own).kind,
      everywhere: { taken, ceiling: closedBeta.placesCeiling },
    });
    if ("refusal" in choice) {
      return `A place from the waitlist cannot be given: ${placeRefusalWords(choice.refusal, choice.market, own, homeMarketOf(policy.plane))}`;
    }
    if (choice.seatedFrom !== undefined) {
      return `A place from the waitlist is seated in ${choice.market}, from ${own}: ${left}.`;
    }
    return choice.raise
      ? `A place from the waitlist goes in ${own} itself, keeping every rule of its own, and puts ${own} at internal by the place's own row: ${left}.`
      : `A place from the waitlist goes in ${own} itself: ${left}.`;
  };

  if (chosen === "check") {
    // P9: which market a number falls in and the room left there. The number is read and
    // dropped: nothing is written, and the answer never repeats it.
    const typed = readTypedNumber(options.id, undefined);
    if (typed === undefined) {
      throw new UsageError("beta check needs a number in full, with its +.");
    }
    if (!typed.valid) {
      context.print("That is not a mobile number the numbering library knows.");
      return;
    }
    const policy = await world();
    const place = resolveMarketForPhone(policy.plane, typed.e164);
    if (place.outcome !== "market") {
      context.print(
        `That number is from ${typed.country}, which no market serves, so nobody there can be invited.`
      );
      return;
    }
    const standing = marketStanding(policy, place.market).status;
    if (standing !== "beta") {
      context.print(
        `That number places them in ${place.market} (${place.country}), which stands at ${standing}: an invite by code needs it at beta.`
      );
      context.print(await placeLine(place.market));
      return;
    }
    const cap = inviteCapOf(policy.plane, place.market);
    const { taken } = await refusedIfUnreachable(
      inviteCounts(database, {
        market: place.market,
        issuedBy: "ctl:check",
        now: context.now(),
      })
    );
    context.print(
      `That number places them in ${place.market} (${place.country}), which stands at beta: ${String(Math.max(0, cap - taken))} of ${String(cap)} places left, counting open invites. pnpm ctl beta invite --market ${place.market} makes theirs.`
    );
    return;
  }

  if (chosen === "notices") {
    const policy = await world();
    const now = context.now();
    const rows = await refusedIfUnreachable(
      windowsToNotice(database, { now, limit: 500 })
    );
    const due = new Map<string, { soon: number; last: number }>();
    for (const row of rows) {
      if (market !== undefined && row.market !== market) continue;
      const notice = noticeDue(row.window, now);
      if (notice === undefined) continue;
      const counts = due.get(row.market) ?? { soon: 0, last: 0 };
      counts[notice] += 1;
      due.set(row.market, counts);
    }
    if (due.size === 0) {
      context.print("No window owes a line now.");
      return;
    }
    for (const [where, counts] of due) {
      const refusal = noticeRefusal({ world: policy, market: where });
      context.print(
        `${where}: ${String(counts.soon)} a week before the end and ${String(counts.last)} on the last day, ${refusal === undefined ? "sent by the agent within the hour, quiet hours allowing" : `held: ${noticeWords[refusal].replace("<id>", where)}`}.`
      );
    }
    return;
  }

  if (chosen === "end") {
    const rows = await refusedIfUnreachable(
      windowsEnded(database, { now: context.now(), market })
    );
    if (rows.length === 0) {
      context.print("No window has ended with its tester still in.");
      return;
    }
    if (!options.apply) {
      for (const row of rows) {
        context.print(
          `${row.id} ${row.market}${row.cohort === null ? "" : ` ${row.cohort}`}: ${String(row.windowDays ?? 0)}-day window ended`
        );
      }
      context.print(
        `pnpm ctl beta end --apply --reason "..." takes ${rows.length === 1 ? "this tester" : `these ${String(rows.length)} testers`} off the list, on the ledger.`
      );
      return;
    }
    const reason = options.reason?.trim();
    if (!reason) throw new UsageError("beta end --apply needs --reason.");
    const { plane } = await world();
    let ended = 0;
    for (const row of rows) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One tester at a time, each its own transaction.
      const done = await refusedIfUnreachable(
        revokeBetaInvite(database, {
          id: row.id,
          by: context.actor,
          reason,
          now: context.now(),
          keyring,
          running: (where) =>
            ownEntry(plane.markets, where)?.beta.allowlist ?? [],
          runningSeats: (where) =>
            ownEntry(plane.markets, where)?.beta.seats ?? {},
          windowEnded: true,
        })
      );
      if (done.outcome === "revoked") ended += 1;
    }
    context.print(
      `Ended ${String(ended)} of ${String(rows.length)}. Running processes pick that up within seconds, and each hears that their beta has ended.`
    );
    return;
  }

  if (chosen === "extend") {
    if (!options.id) throw new UsageError("beta extend needs an invite id.");
    if (options.days === undefined) {
      throw new UsageError("beta extend needs --days.");
    }
    const more = daysOf(options.days);
    const done = await refusedIfUnreachable(
      extendBetaWindow(database, {
        id: options.id,
        days: (current) => extendedDays(current, more),
        by: context.actor,
        now: context.now(),
        keyring,
      })
    );
    if (done.outcome === "unknown") {
      throw new RefusedError(`No invite has the id ${options.id}.`);
    }
    if (done.outcome === "revoked") {
      throw new RefusedError(
        "That invite was taken back. A new invite brings them back."
      );
    }
    context.print(
      `Their window is ${String(done.days)} days now, from the day they joined. Its lines go again before the new end, once a founder has said go in ${done.market}.`
    );
    return;
  }

  if (chosen === "report") {
    const rows = await refusedIfUnreachable(
      cohortCounts(database, { now: context.now(), market })
    );
    const leaving = options.json;
    const shown = rows.map((row) => ({
      market: row.market,
      cohort: row.cohort ?? "none",
      issued: row.issued,
      open: row.open,
      testers: floored(row.testers, leaving),
      endingThisWeek: floored(row.endingSoon, leaving),
      ended: floored(row.ended, leaving),
      revoked: floored(row.revoked, leaving),
    }));
    if (options.json) {
      context.print(JSON.stringify(shown, null, 2));
      return;
    }
    if (shown.length === 0) context.print("No invites.");
    for (const row of shown) {
      context.print(
        `${row.market} ${row.cohort}: ${String(row.issued)} made, ${String(row.open)} open, testers ${shownCount(row.testers)}, ending this week ${shownCount(row.endingThisWeek)}, ended ${shownCount(row.ended)}, taken back ${shownCount(row.revoked)}`
      );
    }
    return;
  }

  if (chosen === "waitlist" || chosen === "accept" || chosen === "resend") {
    await runClosedBeta(
      { ...context, database },
      world,
      chosen,
      { ...options, market },
      keyring
    );
    return;
  }

  if (chosen === "stop") {
    // A kill for one market's closed-beta places (CBA10): a row that names what it takes away.
    const reason = options.reason?.trim();
    const stopped = options.id?.toLowerCase();
    if (!stopped) throw new UsageError("beta stop needs a market, such as gh.");
    if (!reason) throw new UsageError("beta stop needs --reason.");
    const { plane } = await world();
    if (ownEntry(plane.markets, stopped) === undefined) {
      throw new RefusedError(`No market is called ${stopped}.`);
    }
    if (setRow === undefined) {
      throw new RefusedError("beta stop needs pnpm ctl's own way to a row.");
    }
    await setRow(`markets.${stopped}.beta.placesStopped`, "true", reason);
    context.print(
      `Stopped: nobody listed in ${stopped} or seated from it is served from their next call. pnpm ctl unset markets.${stopped}.beta.placesStopped takes the kill away, on the ledger.`
    );
    return;
  }

  if (chosen === "set") {
    await setTerms(context, database, world, options, keyring);
    return;
  }

  if (chosen === "revoke") {
    const reason = options.reason?.trim();
    if (!options.id) throw new UsageError("beta revoke needs an invite id.");
    if (!reason) throw new UsageError("beta revoke needs --reason.");
    const { plane } = await world();
    // A waitlist entry's reference takes back the place it was given (CBT12).
    const id = options.id.startsWith("w-")
      ? await grantOfRef(database, options.id)
      : options.id;
    const done = await refusedIfUnreachable(
      revokeBetaInvite(database, {
        id,
        by: context.actor,
        reason,
        now: context.now(),
        keyring,
        running: (where) =>
          ownEntry(plane.markets, where)?.beta.allowlist ?? [],
        runningSeats: (where) =>
          ownEntry(plane.markets, where)?.beta.seats ?? {},
        runningTerms: (where) =>
          ownEntry(plane.markets, where)?.beta.terms ?? {},
      })
    );
    if (done.outcome === "unknown") {
      throw new RefusedError(`No invite has the id ${id}.`);
    }
    if (done.outcome === "already") {
      throw new RefusedError("That invite was already revoked.");
    }
    context.print(
      done.testerRemoved
        ? `Revoked. Its tester is off the ${done.market} allowlist, and running processes pick that up within seconds.`
        : "Revoked. Nobody can spend it now."
    );
    return;
  }

  if (!market) throw new UsageError("beta invite needs --market.");
  const hours =
    options.hours === undefined ? inviteHours.usual : Number(options.hours);
  const cohort: BetaCohort | undefined =
    options.cohort === undefined ? undefined : cohortOf(options.cohort);
  if (options.cohort !== undefined && cohort === undefined) {
    throw new UsageError(
      "--cohort takes investor, business or everyday: a label, never a name."
    );
  }
  const days = options.days === undefined ? undefined : daysOf(options.days);
  const policy = await world();
  if (!ownEntry(policy.plane.markets, market)) {
    throw new UsageError(`Unknown market "${market}".`);
  }
  const result = await refusedIfUnreachable(
    issueBetaInvite(database, {
      market,
      issuedBy: context.actor,
      hours,
      now: context.now(),
      keyring,
      actor: { kind: "operator", id: keyring ? context.actor : undefined },
      refusal: (taken) => issueRefusal({ world: policy, market, taken, hours }),
      ceiling: closedBeta.placesCeiling,
      cohort,
      windowDays: days,
    })
  );
  if (result.invite === undefined) {
    throw new RefusedError(
      `No invite for ${market}: ${refusalWords[result.refused]}`
    );
  }
  const { invite } = result;
  const label = [
    cohort,
    days === undefined
      ? undefined
      : `${String(days)} days of access from the day it is spent`,
  ]
    .filter((part) => part !== undefined)
    .join(", ");
  context.print(
    `invite ${invite.id} for ${market}${label === "" ? "" : ` (${label})`}, single use, until ${new Date(invite.expiresAt).toISOString()}`
  );
  context.print(`code: ${invite.code}`);
  context.print(
    `Telegram: append ?start=${invite.code} to the bot's t.me link. iMessage: they send ${invite.code} from a number in ${market}.`
  );
  context.print(
    "It is shown once and stored only as a hash. The tester still consents and shares their number. Nothing is sent: pass it on yourself."
  );
  if (days === undefined) {
    context.print(
      `No window: their access has no end. --days ${String(windowDays.usual)} gives one (its length is the founders' call, D5).`
    );
  }
  context.print(googleNote());
}

/** The hex after `w-`: at least 4, so a reference is never a guess at everyone. */
function refHexOf(ref: string) {
  const hex = ref.slice(2).toLowerCase();
  if (!/^[a-f0-9]{4,64}$/u.test(hex)) {
    throw new UsageError(
      "A waitlist reference is w- and its hex, as pnpm ctl beta waitlist shows it."
    );
  }
  return hex;
}

/** The one place a waitlist reference was given, newest first, or a refusal. */
async function grantOfRef<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: ControlPlaneDatabase<TQuery, TSchema>, ref: string) {
  const hex = refHexOf(ref);
  const rows = await refusedIfUnreachable(listBetaInvites(database));
  const given = rows.filter(
    (row) => row.numberHash?.startsWith(hex) === true && row.revokedAt === null
  );
  const numbers = new Set(given.map((row) => row.numberHash));
  if (numbers.size > 1) {
    throw new UsageError(
      `${ref} matches more than one entry: give more of it.`
    );
  }
  const [row] = given;
  if (!row) throw new RefusedError(`No place in force was given to ${ref}.`);
  return row.id;
}

/** What `waitlist` shows of where an entry stands, from the places given to its number. */
function entryState(
  places: readonly {
    readonly acceptedAt: Date | null;
    readonly revokedAt: Date | null;
    readonly expiresAt: Date;
  }[],
  now: number
) {
  if (places.some((row) => row.revokedAt === null && row.acceptedAt !== null)) {
    return "in";
  }
  if (
    places.some(
      (row) => row.revokedAt === null && row.expiresAt.getTime() > now
    )
  ) {
    return "accepted";
  }
  return places.some((row) => row.revokedAt !== null) ? "revoked" : "waiting";
}

/**
 * The acceptance email's link: the sign-up page on this deployment's own public https address
 * (`BETTER_AUTH_URL`), never a fixed one. Refused, before anything changes, where none is set.
 */
function signUpLinkOf(readEnv: (name: string) => string | undefined) {
  const origin = phoneReachableOrigin(readEnv("BETTER_AUTH_URL"));
  if (origin === undefined) {
    throw new RefusedError(
      "The acceptance email links to this deployment's own sign-up page: set BETTER_AUTH_URL to its public https address. Nothing was changed."
    );
  }
  return new URL(landingSite.startPath, origin).href;
}

/**
 * The email's words, filled (CBT9, OB-2): a link straight to the sign-up page on this deployment's
 * own address (`link`, from `signUpLinkOf`), the steps for the ways in the page offers the number's own market here (the page's own
 * rule, `appsOpenIn`, on this deployment's doors; where this machine opens none, as on an
 * operator's laptop with no chat keys, the market's own switches alone), the masked number, how
 * long the place waits, and the window's days where it has one.
 */
async function acceptanceMail<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: Pick<BetaContext<TQuery, TSchema>, "doors">,
  plane: PolicyWorld["plane"],
  input: {
    readonly e164: string;
    /** The market the place is in, where the number's own country names none. */
    readonly market: string;
    readonly window?: number | undefined;
    /** The sign-up page on this deployment's own public address (`signUpLinkOf`). */
    readonly link: string;
  }
) {
  const place = resolveMarketForPhone(plane, input.e164);
  const own = place.outcome === "market" ? place.market : input.market;
  const channels = ownEntry(plane.markets, own)?.channels ?? {};
  const doors = (await context.doors?.().catch(() => undefined)) ?? {
    telegram: false,
    imessage: false,
  };
  const here = appsOpenIn(channels, doors);
  return acceptanceEmail({
    copy: plane.copy,
    name: plane.product.name,
    link: input.link,
    masked: maskedNumber(input.e164),
    apps:
      here.length > 0
        ? here
        : appsOpenIn(channels, { telegram: true, imessage: true }),
    days: closedBeta.grantDays,
    window: input.window,
  });
}

/**
 * The acceptance email from the product's own sender (CBA14): `closedBeta.acceptanceSender` on the
 * deployment's mail domain, to the address the waitlist entry left, which is its one use. The address
 * is claimed first, under a lock on the place and the entry (OBR9), so two sends at once send once;
 * once it has gone, the ledger names a keyed hash of it, never the address. Says whether it went; a
 * failure puts the address back for `beta resend`. Refused, sending nothing, where the person's own
 * market's data policy does not allow the mail vendor (OBR6).
 */
async function sendAcceptance<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: BetaContext<TQuery, TSchema> & {
    readonly database: ControlPlaneDatabase<TQuery, TSchema>;
  },
  input: {
    readonly id: string;
    readonly plane: Pick<ControlPlane, "markets">;
    readonly key: string;
    readonly name: string;
    readonly mail: { readonly subject: string; readonly text: string };
    readonly keyring: ReturnType<typeof readAuditKeyring>["keyring"];
  }
) {
  const sender = await context.mail?.();
  const domain = sender?.port.domain();
  if (sender === undefined || domain === undefined) {
    context.print(
      `The acceptance email was not sent: no mail sender serves this deployment. The address is kept: pnpm ctl beta resend ${input.id} tries once more.`
    );
    return false;
  }
  const claimed = await refusedIfUnreachable(
    claimAcceptanceEmail(context.database, {
      id: input.id,
      now: context.now(),
    })
  );
  if (claimed === undefined) {
    context.print(
      "No address is kept for that place: its email went already or is going now, it never left one, or the place was taken back or ran out. Nothing was sent."
    );
    return false;
  }
  const home = claimed.seatedFrom ?? claimed.market;
  const put = () =>
    refusedIfUnreachable(
      restoreAcceptanceEmail(context.database, {
        numberHash: claimed.numberHash,
        sealedEmail: claimed.sealedEmail,
      })
    );
  const refused = mailPolicyRefusal(input.plane, home, sender.handling);
  if (refused !== undefined) {
    await put();
    context.print(
      `The acceptance email was not sent: ${refused}. The place stands; reach them your own way.`
    );
    return false;
  }
  const email =
    openWaitlistEmail(
      { numberHash: claimed.numberHash, sealedEmail: claimed.sealedEmail },
      input.key
    ) ?? "";
  try {
    await sender.port.send(
      {
        from: {
          address: `${closedBeta.acceptanceSender}@${domain}`,
          name: input.name,
        },
        to: [email],
        subject: input.mail.subject,
        text: input.mail.text,
        // The same key on a retry, so the vendor never sends it twice.
        idempotencyKey: `beta-accept-${input.id}`,
      },
      { market: "deployment", signal: AbortSignal.timeout(15_000) }
    );
  } catch (cause) {
    await put();
    context.print(
      `The acceptance email was not sent (${cause instanceof Error ? cause.name : "unknown"}). The place stands and the address is kept: pnpm ctl beta resend ${input.id} tries once more.`
    );
    return false;
  }
  await refusedIfUnreachable(
    acceptanceSent(context.database, {
      id: input.id,
      market: claimed.market,
      numberHash: claimed.numberHash,
      emailHash: subjectHash(
        "acceptance-email",
        email.trim().toLowerCase()
      ).slice(0, 32),
      by: context.actor,
      now: context.now(),
      keyring: input.keyring,
    })
  );
  context.print(
    `The acceptance email went from ${closedBeta.acceptanceSender}@${domain}, on the ledger. The address is now deleted here.`
  );
  return true;
}

const dayOrNull = (at: Date | null) =>
  at === null ? null : at.toISOString().slice(0, 10);

/** A lead's opened email, or nothing under a key it was not sealed with. */
function openedLeadEmail(
  lead: { readonly leadHash: string; readonly sealedEmail: string },
  secret: string
) {
  try {
    return openLeadEmail(lead, secret);
  } catch {
    return undefined;
  }
}

/** A lead's invite in words, as the listing prints it (WLA13). */
function leadInviteWords(lead: {
  readonly invite: ReturnType<typeof leadInviteState>;
  readonly invitedOn: string | null;
  readonly openUntil: string | null;
  readonly placedOn: string | null;
  readonly placeTakenBack: boolean;
  readonly linkTakenBack: boolean;
}) {
  if (lead.invite === "none") return "not sent";
  if (lead.invite === "sent") {
    return `sent ${lead.invitedOn ?? ""} open until ${lead.openUntil ?? ""}`;
  }
  if (lead.invite === "placed") {
    return lead.placedOn === null
      ? "place given, not yet taken"
      : `in since ${lead.placedOn}`;
  }
  if (lead.invite === "lapsed") {
    if (lead.placeTakenBack) return "place taken back";
    return lead.linkTakenBack ? "link taken back" : "ran out";
  }
  // `sending` and `failed` say themselves.
  return lead.invite;
}

/** The service's own refusals, in the command's words (WLA13). */
const leadChangeWords = {
  "lead.unknown": "No lead is that reference now.",
  "lead.blocked":
    "That lead is blocked, by its own entry or its email's domain.",
  "lead.invited": "Its invite went already, and its link is still open.",
  "lead.due": "Its invite is already on its way.",
  "lead.spent": "Its link gave them a place: they're in.",
  "lead.not_blocked": "That lead is not blocked.",
  "beta.ceiling_reached": `Every place the file allows is taken or held by an open link: ${String(closedBeta.placesCeiling)} in every market together.`,
  "beta.hours_out_of_range": `An invite lasts a whole number of hours from 1 to ${String(waitlistInvite.mostHours)}.`,
  "domain.invalid":
    "That is not a domain: a hostname with at least one dot, as in example.com.",
  "domain.suffix":
    "That is a public suffix many organisations share, as com.au is: name one organisation's own domain.",
  "domain.personal":
    "That is a personal-mail domain, or under one: blocking it would block everyone who uses it.",
  "domain.blocked": "That domain is blocked already.",
  "domain.unknown": "That domain is not blocked.",
} as const satisfies Readonly<
  Record<LeadInviteRefusal | LeadBlockRefusal, string>
>;

/**
 * `beta waitlist --invite`, `--block`, `--unblock`, `--block-domain` and `--unblock-domain` (WLA13):
 * each calls the same service function the console does, with the command's actor (CTL_ACTOR) as
 * who did it, and needs a reason. One at a time.
 */
async function runLeadChange<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: BetaContext<TQuery, TSchema> & {
    readonly database: ControlPlaneDatabase<TQuery, TSchema>;
  },
  options: Parameters<typeof runBeta>[3],
  keyring: ReturnType<typeof readAuditKeyring>["keyring"],
  secret: string | undefined,
  now: number
) {
  const { database } = context;
  const flags: readonly (readonly [string, string | undefined])[] = [
    ["--invite", options.invite],
    ["--block", options.block],
    ["--unblock", options.unblock],
    ["--block-domain", options.blockDomain],
    ["--unblock-domain", options.unblockDomain],
  ];
  const asked = flags.filter(([, value]) => value !== undefined);
  const [first] = asked;
  if (asked.length !== 1 || first === undefined) {
    throw new UsageError(
      "beta waitlist takes one of --invite, --block, --unblock, --block-domain or --unblock-domain at a time."
    );
  }
  const [flag, value = ""] = first;
  const reason = options.reason?.trim();
  if (!reason) throw new UsageError(`beta waitlist ${flag} needs --reason.`);
  const by = context.actor;
  const refusedWith = (why: keyof typeof leadChangeWords) =>
    new RefusedError(`${leadChangeWords[why]} Nothing was changed.`);
  if (flag === "--block-domain" || flag === "--unblock-domain") {
    if (flag === "--block-domain" && !secret) {
      throw new RefusedError(
        "SECRET_ENCRYPTION_KEY is not set, so no lead's email can be read for its domain. Nothing was changed."
      );
    }
    if (flag === "--block-domain") {
      const blocked = await refusedIfUnreachable(
        blockWaitlistDomain(database, {
          domain: value,
          by,
          now,
          keyring,
          secretEncryptionKey: secret ?? "",
          personal: waitlistInvite.personalDomains,
        })
      );
      if (blocked.outcome === "refused") throw refusedWith(blocked.refused);
      context.print(
        `${blocked.domain} is blocked, on the ledger by its hash: ${String(blocked.takenBack)} lead${blocked.takenBack === 1 ? "" : "s"}' open link or unspent place taken back.`
      );
      return;
    }
    const unblocked = await refusedIfUnreachable(
      unblockWaitlistDomain(database, { domain: value, by, now, keyring })
    );
    if (unblocked.outcome === "refused") throw refusedWith(unblocked.refused);
    context.print(
      `${unblocked.domain} is unblocked, on the ledger by its hash.`
    );
    return;
  }
  const hex = value.slice(2).toLowerCase();
  if (!value.startsWith("l-") || !/^[a-f0-9]{4,64}$/u.test(hex)) {
    throw new UsageError(
      "A lead's reference is l- and its hex, as pnpm ctl beta waitlist shows it."
    );
  }
  const found = (
    await refusedIfUnreachable(listWaitlistLeads(database))
  ).filter((lead) => lead.leadHash.startsWith(hex));
  if (found.length > 1) {
    throw new UsageError(
      `${value} matches more than one lead: give more of it.`
    );
  }
  const [lead] = found;
  if (!lead) throw refusedWith("lead.unknown");
  const ref = leadRef(lead.leadHash, closedBeta.refLength);
  if (flag === "--invite") {
    if (!secret) {
      throw new RefusedError(
        "SECRET_ENCRYPTION_KEY is not set, so no link can be sealed for the sweep. Nothing was changed."
      );
    }
    const hours =
      options.hours === undefined
        ? waitlistInvite.usualHours
        : /^\d{1,4}$/u.test(options.hours)
          ? Number(options.hours)
          : Number.NaN;
    if (
      !Number.isInteger(hours) ||
      hours < 1 ||
      hours > waitlistInvite.mostHours
    ) {
      throw refusedWith("beta.hours_out_of_range");
    }
    const done = await refusedIfUnreachable(
      inviteWaitlistLead(database, {
        leadHash: lead.leadHash,
        hours,
        by,
        ceiling: closedBeta.placesCeiling,
        now,
        secretEncryptionKey: secret,
        keyring,
      })
    );
    if (done.outcome === "refused") throw refusedWith(done.refused);
    const until = new Date(done.expiresAt).toISOString().slice(0, 16);
    context.print(
      done.outcome === "again"
        ? `${ref}'s link goes again from the next minute's sweep, open until ${until} UTC. On the ledger.`
        : `${ref} is invited: a single-use link of their own, open until ${until} UTC, mailed from the next minute's sweep. On the ledger.`
    );
    return;
  }
  const change = { leadHash: lead.leadHash, by, now, keyring };
  if (flag === "--block") {
    const blocked = await refusedIfUnreachable(
      blockWaitlistLead(database, change)
    );
    if (blocked.outcome === "refused") throw refusedWith(blocked.refused);
    context.print(
      `${ref} is blocked: never invited, and any open link or unspent place taken back. On the ledger.`
    );
    return;
  }
  const unblocked = await refusedIfUnreachable(
    unblockWaitlistLead(database, change)
  );
  if (unblocked.outcome === "refused") throw refusedWith(unblocked.refused);
  context.print(`${ref} is unblocked. On the ledger.`);
}

/**
 * The landing site's list in `beta waitlist` (JWL12): `--reveal <l-ref>` shows one lead's name and
 * email in full, its ledger row written first in the read's own transaction, and `--remove <l-ref>`
 * takes one off, on the ledger as a founder's removal. Each needs a reason.
 */
async function runLeads<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: BetaContext<TQuery, TSchema> & {
    readonly database: ControlPlaneDatabase<TQuery, TSchema>;
  },
  options: Parameters<typeof runBeta>[3],
  keyring: ReturnType<typeof readAuditKeyring>["keyring"],
  secret: string | undefined,
  now: number
) {
  const { database } = context;
  const removing = options.remove !== undefined;
  const ref = options.remove ?? options.reveal ?? "";
  const asked = removing ? "--remove" : "--reveal";
  const reason = options.reason?.trim();
  if (!reason) throw new UsageError(`beta waitlist ${asked} needs --reason.`);
  const hex = ref.slice(2).toLowerCase();
  if (!ref.startsWith("l-") || !/^[a-f0-9]{4,64}$/u.test(hex)) {
    throw new UsageError(
      "A lead's reference is l- and its hex, as pnpm ctl beta waitlist shows it."
    );
  }
  const found = (
    await refusedIfUnreachable(listWaitlistLeads(database))
  ).filter((lead) => lead.leadHash.startsWith(hex));
  if (found.length > 1) {
    throw new UsageError(`${ref} matches more than one lead: give more of it.`);
  }
  const [lead] = found;
  if (!lead) throw new RefusedError(`No lead is ${ref}.`);
  if (removing) {
    await refusedIfUnreachable(
      leaveWaitlistLead(database, {
        leadHash: lead.leadHash,
        now,
        keyring,
        by: context.actor,
      })
    );
    context.print(
      `${leadRef(lead.leadHash, closedBeta.refLength)} is off the landing site's list, on the ledger.`
    );
    return;
  }
  if (!secret) {
    throw new RefusedError(
      "SECRET_ENCRYPTION_KEY is not set, so no lead can be opened. Nothing was changed."
    );
  }
  const row = await refusedIfUnreachable(
    revealWaitlistLead(database, {
      leadHash: lead.leadHash,
      by: context.actor,
      now,
      keyring,
    })
  );
  if (!row) throw new RefusedError(`No lead is ${ref}.`);
  context.print(
    `${leadRef(row.leadHash, closedBeta.refLength)}: ${openLeadName(row, secret)} <${openLeadEmail(row, secret)}>`
  );
  context.print(
    "Shown once, on the ledger. Keep it out of notes and chats: write to them only about their place."
  );
}

/**
 * `beta waitlist`, `beta accept` and `beta resend` (FD2; CBT7, CBT10, CBT20, CBA14). Nothing here
 * prints a full number but `--reveal`, which writes its ledger row first. Nothing sends anything but
 * `accept --send` and `resend`, from the product's own sender; without `--send` an email address is
 * printed only by the accept that took it off the row, which is the one use it was kept for.
 */
async function runClosedBeta<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: BetaContext<TQuery, TSchema> & {
    readonly database: ControlPlaneDatabase<TQuery, TSchema>;
  },
  world: () => Promise<PolicyWorld>,
  chosen: "waitlist" | "accept" | "resend",
  options: Parameters<typeof runBeta>[3],
  keyring: ReturnType<typeof readAuditKeyring>["keyring"]
) {
  const { database } = context;
  const now = context.now();
  const secret = context.readEnv("SECRET_ENCRYPTION_KEY");
  const entries = await refusedIfUnreachable(
    listWaitlist(database, options.market)
  );
  const places = await refusedIfUnreachable(listBetaInvites(database));
  const placesOf = (numberHash: string) =>
    places.filter((row) => row.numberHash === numberHash);
  const byRef = (ref: string) => {
    const hex = refHexOf(ref);
    const found = entries.filter((entry) => entry.numberHash.startsWith(hex));
    if (found.length > 1) {
      throw new UsageError(
        `${ref} matches more than one entry: give more of it.`
      );
    }
    return found[0];
  };
  const needSecret = () => {
    if (!secret) {
      throw new RefusedError(
        "SECRET_ENCRYPTION_KEY is not set, so no waitlist number can be opened. Nothing was changed."
      );
    }
    return secret;
  };

  if (
    chosen === "waitlist" &&
    (options.invite !== undefined ||
      options.block !== undefined ||
      options.unblock !== undefined ||
      options.blockDomain !== undefined ||
      options.unblockDomain !== undefined)
  ) {
    await runLeadChange(context, options, keyring, secret, now);
    return;
  }
  if (
    chosen === "waitlist" &&
    (options.remove !== undefined || options.reveal?.startsWith("l-") === true)
  ) {
    await runLeads(context, options, keyring, secret, now);
    return;
  }

  if (chosen === "waitlist" && options.reveal !== undefined) {
    const reason = options.reason?.trim();
    if (!reason) throw new UsageError("beta waitlist --reveal needs --reason.");
    const key = needSecret();
    const entry = byRef(options.reveal);
    if (!entry)
      throw new RefusedError(`No waitlist entry is ${options.reveal}.`);
    const row = await refusedIfUnreachable(
      revealWaitlistEntry(database, {
        numberHash: entry.numberHash,
        by: context.actor,
        now,
        keyring,
      })
    );
    if (!row) throw new RefusedError(`No waitlist entry is ${options.reveal}.`);
    context.print(
      `${waitlistRef(row.numberHash, closedBeta.refLength)} ${row.market}: ${openWaitlistNumber(row, key)}`
    );
    // The address is kept for one use, which the accept that gives the place makes; showing it
    // here would be a second one the waitlist page never told them of (CBT20).
    if (row.sealedEmail !== null) {
      context.print(
        "email: kept, shown once by pnpm ctl beta accept when it gives the place, and deleted then."
      );
    }
    context.print(
      "Shown once, on the ledger. Keep it out of notes and chats: pnpm ctl beta accept gives their place."
    );
    return;
  }

  if (chosen === "resend") {
    if (!options.id) throw new UsageError("beta resend needs an invite id.");
    const key = needSecret();
    const link = signUpLinkOf(context.readEnv);
    const place = places.find((row) => row.id === options.id);
    const entry = entries.find((each) => each.numberHash === place?.numberHash);
    if (place === undefined || entry === undefined) {
      throw new RefusedError(
        "No address is kept for that place: its email went already, it never left one, or the place was taken back. Nothing was sent."
      );
    }
    const { plane } = await world();
    const sent = await sendAcceptance(
      { ...context, database },
      {
        id: options.id,
        plane,
        key,
        name: plane.product.name,
        mail: await acceptanceMail(context, plane, {
          e164: openWaitlistNumber(entry, key),
          market: place.market,
          window: place.windowDays ?? undefined,
          link,
        }),
        keyring,
      }
    );
    if (!sent) throw new RefusedError("Nothing was sent.");
    return;
  }

  if (chosen === "waitlist") {
    const shown = entries.map((entry) => ({
      ref: waitlistRef(entry.numberHash, closedBeta.refLength),
      market: entry.market,
      joined: entry.joinedAt.toISOString().slice(0, 10),
      number:
        secret === undefined
          ? entry.country
          : maskedNumber(openWaitlistNumber(entry, secret)),
      email: entry.hasEmail,
      heldChat: entry.heldChat,
      state: entryState(placesOf(entry.numberHash), now),
    }));
    // The landing site's list has no market, so a listing of one market leaves it out (JWL12).
    const blockedDomains =
      options.market === undefined
        ? await refusedIfUnreachable(listBlockedDomains(database))
        : [];
    const leads =
      options.market === undefined
        ? (await refusedIfUnreachable(listWaitlistLeads(database))).map(
            (lead) => ({
              ref: leadRef(lead.leadHash, closedBeta.refLength),
              email: maskedLeadEmail(lead, secret),
              blocked:
                leadBlocked(
                  lead,
                  secret === undefined
                    ? undefined
                    : openedLeadEmail(lead, secret),
                  blockedDomains
                ) ?? null,
              joined: lead.consentedAt.toISOString().slice(0, 10),
              expires: lead.expiresAt.toISOString().slice(0, 10),
              // The welcome note (WLM6): the day it went, due, or none (never due: joined under the words
              // before; or dropped: a day late or past its tries).
              welcome:
                lead.welcomedAt === null
                  ? lead.welcomeDueAt === null
                    ? "none"
                    : "due"
                  : lead.welcomedAt.toISOString().slice(0, 10),
              // A founder's invite (WLA3, WLA13): its state, and the days that say it in words.
              invite: leadInviteState(lead, now),
              invitedOn: dayOrNull(lead.invitedAt),
              openUntil: dayOrNull(lead.inviteExpiresAt),
              placedOn: dayOrNull(lead.placeAcceptedAt),
              placeTakenBack: lead.placeRevokedAt !== null,
              // Taken back before it ran out, by a block (WLA8, WLA9).
              linkTakenBack:
                lead.inviteId === null &&
                !lead.holdsLink &&
                lead.inviteExpiresAt !== null &&
                lead.inviteExpiresAt.getTime() > now,
            })
          )
        : [];
    if (options.json) {
      context.print(
        JSON.stringify({ entries: shown, leads, blockedDomains }, null, 2)
      );
      return;
    }
    if (shown.length === 0) context.print("Nobody is on the waitlist.");
    for (const row of shown) {
      context.print(
        `${row.ref} ${row.market} joined ${row.joined}, ${row.number}, email: ${row.email ? "yes" : "no"}${row.heldChat ? ", held in a chat" : ""}: ${row.state}`
      );
    }
    if (options.market === undefined) {
      context.print(
        leads.length === 0
          ? "Nobody is on the landing site's list."
          : "The landing site's list (a name and an email each; the name only by --reveal):"
      );
    }
    for (const lead of leads) {
      context.print(
        `${lead.ref} ${lead.email} joined ${lead.joined}, expires ${lead.expires}, welcome: ${lead.welcome === "none" ? "not sent" : lead.welcome === "due" ? "due" : `sent ${lead.welcome}`}, invite: ${leadInviteWords(lead)}${lead.blocked === null ? "" : `, blocked (${lead.blocked === "entry" ? "this lead" : "its domain"})`}`
      );
    }
    if (blockedDomains.length > 0) {
      context.print(`Blocked email domains: ${blockedDomains.join(", ")}`);
    }
    return;
  }

  // accept
  const reason = options.reason?.trim();
  if (!options.id) {
    throw new UsageError("beta accept needs a waitlist reference or a number.");
  }
  if (!reason) throw new UsageError("beta accept needs --reason.");
  const key = needSecret();
  const link = signUpLinkOf(context.readEnv);
  const typed = options.id.startsWith("w-")
    ? undefined
    : readTypedNumber(options.id, undefined);
  if (!options.id.startsWith("w-") && typed?.valid !== true) {
    throw new UsageError(
      "beta accept takes a waitlist reference (w-...) or a number in full, with its +."
    );
  }
  const entry =
    typed?.valid === true
      ? entries.find(
          (each) => each.numberHash === subjectHash("waitlist", typed.e164)
        )
      : byRef(options.id);
  if (!entry) {
    throw new RefusedError(
      "That is not on the waitlist. They join it at /waitlist, or in the sign-up page's own waitlist box, first."
    );
  }
  const cohort: BetaCohort | undefined =
    options.cohort === undefined ? undefined : cohortOf(options.cohort);
  if (options.cohort !== undefined && cohort === undefined) {
    throw new UsageError(
      "--cohort takes investor, business or everyday: a label, never a name."
    );
  }
  const days = options.days === undefined ? undefined : daysOf(options.days);
  const policy = await world();
  const e164 = openWaitlistNumber(entry, key);
  const place = resolveMarketForPhone(policy.plane, e164);
  const ref = waitlistRef(entry.numberHash, closedBeta.refLength);
  // A number that resolves to no market has nowhere to start from, whatever the entry once said
  // (CBA4): it is refused, and never placed in the market it joined in.
  if (place.outcome !== "market") {
    throw new RefusedError(
      `No place for ${ref}: ${refusalWords["beta.no_number_market"]} Nothing was changed.`
    );
  }
  const own = place.market;
  if (own !== entry.market) {
    context.print(
      `They joined in ${entry.market}; their number places them in ${own} now, so the place starts from there.`
    );
  }
  const home = homeMarketOf(policy.plane);
  const level = levelOf(options.as, "--as");
  const choice = placeFor({
    world: policy,
    own,
    reading: filePlaceReading(own).kind,
    everywhere: {
      taken: await refusedIfUnreachable(placesEverywhere(database, now)),
      ceiling: closedBeta.placesCeiling,
    },
  });
  if ("refusal" in choice) {
    throw new RefusedError(
      `No place for ${ref}: ${placeRefusalWords(choice.refusal, choice.market, own, home)} Nothing was changed.`
    );
  }
  const { market, seatedFrom, raise } = choice;
  // A status a row or the environment set is someone's say (a kill, or a hold), which a place never
  // overrides: the founders take it away first, on the ledger (CBA8).
  if (raise) {
    const set = await statusSetElsewhere(context, market);
    if (set !== undefined) {
      throw new RefusedError(
        `No place for ${ref}: ${market}'s status is set to ${set.value} by ${set.by}, which a place never overrides. pnpm ctl unset markets.${market}.status takes a row's away, on the ledger. Nothing was changed.`
      );
    }
  }
  // The acceptance email goes through the deployment's mail vendor only where the person's own
  // market's data policy allows that vendor: refused before anything changes (OBR6).
  if (options.send === true) {
    const sender = await context.mail?.();
    const refused =
      sender === undefined
        ? undefined
        : mailPolicyRefusal(
            policy.plane,
            seatedFrom ?? market,
            sender.handling
          );
    if (refused !== undefined) {
      throw new RefusedError(
        `No place for ${ref} with --send: ${refused}. Without --send it gives the place and sends nothing. Nothing was changed.`
      );
    }
  }
  // A rail that moves money never reaches a tester (FD1's exception, answer (b), CBT2).
  if (railsOpenIn(policy.plane, market)) {
    throw new RefusedError(
      `A rail that moves money is on in ${market}, and a tester never gets one: pnpm ctl payment-rails off --market ${market} first. Nothing was changed.`
    );
  }
  const result = await refusedIfUnreachable(
    acceptFromWaitlist(database, {
      numberHash: entry.numberHash,
      market,
      issuedBy: context.actor,
      days: closedBeta.grantDays,
      now,
      keyring,
      // Asked again under the locks, with the seat's own check where it is one, and founder level's
      // most counted there, so two accepts at once cannot pass it (CBA4, CBA8, CBA12).
      refusal: (_taken, everywhere, founders) =>
        seatedFrom !== undefined && !seatHolds(policy.plane, market, seatedFrom)
          ? "beta.not_seatable"
          : everywhere >= closedBeta.placesCeiling
            ? "beta.ceiling_reached"
            : level === "founder" && founders >= closedBeta.founderLevelMax
              ? "beta.founder_level_full"
              : undefined,
      how: typed === undefined ? "by_ref" : "by_number",
      cohort,
      windowDays: days,
      seatedFrom,
      level,
      testerDayMicros: closedBeta.testerDailyCeilingMicros,
      raise,
      keepEmail: options.send === true,
    })
  );
  if (result.already !== undefined) {
    throw new RefusedError(
      `${ref} is already accepted, invite ${result.already.id}${result.already.spent ? ", and they are in" : ""}. Nothing was changed or printed.`
    );
  }
  if (result.granted === undefined) {
    throw new RefusedError(
      result.refused === "beta.founder_level_full"
        ? `No place for ${ref}: ${String(closedBeta.founderLevelMax)} places already stand at founder level, the file's most (closedBeta.founderLevelMax). Nothing was changed.`
        : `No place for ${ref} in ${market}: ${placeRefusalWords(result.refused, market, own, home)}`
    );
  }
  const { granted } = result;
  const masked = maskedNumber(e164);
  const left = Math.max(
    0,
    closedBeta.placesCeiling -
      (await refusedIfUnreachable(placesEverywhere(database, now)))
  );
  const room = `${String(left)} of ${String(closedBeta.placesCeiling)} places left in every market together`;
  if (seatedFrom !== undefined) {
    context.print(
      `Their number places them in ${seatedFrom}, which takes no testers; their place is in ${market} (${room}).`
    );
  } else {
    context.print(
      `Their place is in their own market, ${market}, which keeps every rule of its own${raise ? `, now at internal by the place's own row` : ""} (${room}).`
    );
  }
  if (level === "founder") {
    context.print(
      "At founder level: the market's own day, as the founders spend, and no window. Not an operator: the abuse guard, rate limits and notices stay as for any tester."
    );
  }
  context.print(
    `${ref} accepted in ${market}: invite ${granted.id}, bound to ${masked}, kept until ${new Date(granted.expiresAt).toISOString()}.`
  );
  // The address left on the waitlist, if any, is already gone from the row: the accept took it in
  // its own transaction and handed it back sealed, so this print is its one use (CBT20).
  const mail = await acceptanceMail(context, policy.plane, {
    e164,
    market,
    // Founder level has no window (CBA12), as the place itself keeps none.
    window: level === "founder" ? undefined : days,
    link,
  });
  const email = openWaitlistEmail(
    { numberHash: entry.numberHash, sealedEmail: granted.sealedEmail },
    key
  );
  if (options.send === true) {
    // From the product's own sender, never a founder's own mail (CBA14), before the address goes.
    if (email === undefined) {
      context.print(
        "This entry left no email, so nothing was sent: send this yourself, by the way you reach them:"
      );
    } else {
      await sendAcceptance(context, {
        id: granted.id,
        plane: policy.plane,
        key,
        name: policy.plane.product.name,
        mail,
        keyring,
      });
    }
    context.print(`subject: ${mail.subject}`);
    context.print(mail.text);
    context.print(googleNote());
    return;
  }
  context.print(
    email === undefined
      ? "Nothing was sent. This entry left no email: send this yourself, by the way you reach them:"
      : "Nothing was sent. This entry left an address, shown only by its first letter and domain, and now deleted here; it is not proven to belong to this number. Send this by the way you reach them:"
  );
  if (email !== undefined) {
    // Never in the clear: a terminal's output can be kept, and the address was kept for a send
    // from the product's own sender alone (OBR6).
    context.print(`left: ${maskedEmail(email)} (not proven to be theirs)`);
  }
  context.print(`subject: ${mail.subject}`);
  context.print(mail.text);
  if (entry.heldChat) {
    context.print(
      "They also held a place in a chat; pnpm ctl waitlist notify reaches it once the market is live. Nothing was sent there."
    );
  }
  context.print(googleNote());
}

/**
 * `pnpm ctl beta set` (CBA12): one place's own terms, each part checked here against the market as
 * it runs and again under its lock, written with the place's row and, where it is spent, the
 * market's `beta.terms` in one transaction, with a ledger row naming what changed.
 */
async function setTerms<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: BetaContext<TQuery, TSchema>,
  database: ControlPlaneDatabase<TQuery, TSchema>,
  world: () => Promise<PolicyWorld>,
  options: Parameters<typeof runBeta>[3],
  keyring: ReturnType<typeof readAuditKeyring>["keyring"]
) {
  const reason = options.reason?.trim();
  if (!options.id) {
    throw new UsageError(
      "beta set needs an invite id or a waitlist reference."
    );
  }
  if (!reason) throw new UsageError("beta set needs --reason.");
  if (options.pause === true && options.resume === true) {
    throw new UsageError("beta set takes --pause or --resume, not both.");
  }
  const { plane } = await world();
  const id = options.id.startsWith("w-")
    ? await grantOfRef(database, options.id)
    : options.id;
  const row = (await refusedIfUnreachable(listBetaInvites(database))).find(
    (each) => each.id === id
  );
  if (!row) throw new RefusedError(`No invite has the id ${id}.`);
  const known = new Set(
    Object.keys(ownEntry(plane.markets, row.market)?.features ?? {})
  );
  const level = levelOf(options.level, "--level");
  const dayMicros = options.day === undefined ? undefined : dayOf(options.day);
  const windowChange =
    options.window === undefined
      ? undefined
      : options.window === "none"
        ? null
        : daysOf(options.window);
  const change = {
    level,
    dayMicros,
    off: featuresOf(options.off, known),
    on: featuresOf(options.on, known),
    paused:
      options.pause === true
        ? true
        : options.resume === true
          ? false
          : undefined,
    windowDays: windowChange,
  };
  if (Object.values(change).every((part) => part === undefined)) {
    throw new UsageError(
      "beta set needs one of --level, --day, --window, --off, --on, --pause or --resume."
    );
  }
  // A day of their own is never above the market's own effective day, read now and at every turn.
  const marketDay =
    ownEntry(plane.markets, row.market)?.spend?.ceilingMicros ??
    closedBeta.founderLevelDayMicros;
  if (dayMicros !== undefined && dayMicros !== null && dayMicros > marketDay) {
    throw new RefusedError(
      `--day ${options.day ?? ""} is above ${row.market}'s own day of $${(marketDay / 1_000_000).toFixed(2)}, and a tester's day never is. Nothing was changed.`
    );
  }
  const done = await refusedIfUnreachable(
    setPlaceTerms(database, {
      id,
      change,
      by: context.actor,
      reason,
      now: context.now(),
      keyring,
      runningTerms: (where) => ownEntry(plane.markets, where)?.beta.terms ?? {},
      testerDayMicros: closedBeta.testerDailyCeilingMicros,
      refusal: ({ becomesFounder, founders }) =>
        becomesFounder && founders >= closedBeta.founderLevelMax
          ? `${String(closedBeta.founderLevelMax)} places already stand at founder level, the file's most (closedBeta.founderLevelMax).`
          : undefined,
    })
  );
  if (done.outcome === "unknown") {
    throw new RefusedError(`No invite has the id ${id}.`);
  }
  if (done.outcome === "revoked") {
    throw new RefusedError("That place was taken back, so it has no terms.");
  }
  if (done.outcome === "refused") {
    throw new RefusedError(`${done.refused} Nothing was changed.`);
  }
  const parts = [
    done.terms.level === "founder" ? "founder level" : "tester level",
    done.terms.dayMicros === undefined
      ? undefined
      : `a day of $${(done.terms.dayMicros / 1_000_000).toFixed(2)}`,
    done.windowDays === undefined
      ? "no window"
      : `a window of ${String(done.windowDays)} days`,
    done.terms.off === undefined
      ? undefined
      : `off for them: ${done.terms.off.join(", ")}`,
    done.terms.paused === true ? "paused" : undefined,
  ].filter((part) => part !== undefined);
  context.print(
    `Set, on the ledger: ${parts.join("; ")}, in ${done.market}.${done.spent ? " Running processes pick it up within seconds." : " It goes with the place when it is spent."}`
  );
}
