/**
 * A founder's invite link (the founder, 2026-11-26; decision WD6). The founders pick every tester
 * (FD2's answer (e), `closedBeta.testerInvitesEach` of 0), so the link is a founder's alone: a tester
 * sees why there is none. A friend who signs up through it, on the sign-up page at `/i/<code>`, sees
 * the market open where the link would place them, and their own first message proving the number
 * they typed on that visit is what gives them a place (WD18), exactly as `pnpm ctl beta accept`
 * gives one (FD2, CBT1, CBT20), spent in the same step, so they stand where the founders stand and a
 * typed number alone, a script's, takes nothing. Only in a market standing where the inviter's own
 * does and taking testers there (`friendGrantRefusal`), never where a rail that moves money is on
 * (CBT2), inside the market's cap and the inviter's `webPlaces.invitesEach`, each place on the
 * ledger (`beta.friend_invited`) and revocable with `pnpm ctl beta revoke <id>`. Each friend who
 * then connects Google takes one of the unverified Google app's 100 lifetime places (the founders'
 * setup notes), which `/ops` counts. A lead on the landing site's list that a founder invited holds
 * a single-use link of its own in the same `inv-` form (WLA1), which places the person the same
 * way, at proof (WLA2), under `leadGrantRefusal` and the file's one ceiling: one place a link,
 * never for a lead blocked (WLA10), and only while the founder who made it from the console is
 * still listed.
 */
import { ledgerKeyring, productionComposition } from "@compose/production";
import { closedBeta, webPlaces } from "@config/settings";
import {
  friendGrantRefusal,
  friendIssuer,
  leadGrantRefusal,
  takesTesters,
} from "@core/beta/invite";
import { marketStanding } from "@core/compliance/ladder";
import { railsOpenIn } from "@core/control-plane/decide";
import { resolveMarketForPhone } from "@core/control-plane/market-resolution";
import { isConsoleActor } from "@core/control-plane/registry/types";
import { db } from "@db";
import {
  grantFromInviteLink,
  inviteCodeHash,
  inviteCounts,
  invitesUsedBy,
  placesEverywhere,
} from "@db/services/beta";
import {
  ensurePersonalLink,
  inviteLinkOwnerByHash,
  isPersonalCode,
  personalLinkOwner,
  renewPersonalLink,
} from "@db/services/personal-links";
import { getInstallationSecrets } from "@db/services/installation-secrets";
import {
  leadOfOpenLink,
  leadUnderBlockedDomain,
  placeThroughLeadLink,
} from "@db/services/waitlist-leads";
import { firstIdentityOf } from "@db/services/web-sign-in";
import { isFounderAccount, isListedFounderRef } from "../founders";
import { subjectHash } from "../messaging/subject";
import { logFailure, traceMetric } from "../messaging/trace";
import type { WebPerson } from "./web";

/** What the Invites page shows a person: their link and its count, or why there is none. */
export async function invitesViewOf(
  person: WebPerson,
  origin: string | undefined
) {
  // A founder's alone while `closedBeta.testerInvitesEach` is 0 (FD2's answer (e)).
  if (!(await isFounderAccount(person.userId))) {
    return { kind: "closed" } as const;
  }
  // With no public address for the sign-up page, a link could not open for a friend (LK6).
  if (origin === undefined) return { kind: "no_address" } as const;
  const { plane, signoffs } = await productionComposition.source.effective();
  const now = Date.now();
  const standing = marketStanding(
    { plane, signoffs, now },
    person.market
  ).status;
  // Only where their own market takes testers, the one rule a place from the waitlist keeps (CBT3).
  if (!takesTesters(standing)) return { kind: "not_here" } as const;
  const [used, code] = await Promise.all([
    invitesUsedBy(db, friendIssuer(person.subjectHash), now),
    ensurePersonalLink(db, {
      kind: "invite",
      userId: person.userId,
      now: new Date(now),
      days: webPlaces.inviteLinkDays,
    }),
  ]);
  return {
    kind: "link",
    link: `${origin}/i/${code}`,
    used,
    each: webPlaces.invitesEach,
  } as const;
}

/**
 * A new invite link for a founder in place of their old one, which stops at once (WD18): a link
 * that went further than meant is made useless without waiting out its `webPlaces.inviteLinkDays`.
 * Its places stay the founder's own count. Nothing for anyone else.
 */
export async function renewInviteLink(person: WebPerson) {
  if (!(await isFounderAccount(person.userId))) return false;
  await renewPersonalLink(db, {
    kind: "invite",
    userId: person.userId,
    now: new Date(),
    days: webPlaces.inviteLinkDays,
  });
  return true;
}

/** How a sign-up through an invite link came out, for its count and nothing else. */
type LinkPlace = "granted" | "already" | "refused" | "none";

/**
 * A friend's first message proving the number they typed on a sign-up page visit that carried a
 * founder's invite link (WD18): a place for that proven number, where the rules above allow one,
 * given only now, so a link's places go to people whose own chat proved a number and never to a
 * number typed on a form (the cold check: a script could fill a link's ten places, and part of the
 * market's cap, with made-up numbers). Nothing at all for a visit whose link is gone, renewed or no
 * such link. The inviter is asked again here, so a founder taken off the list hands out no more.
 * The caller spends the place in the same step (`joinWithGrant`).
 */
export async function placeThroughVisit(input: {
  /** The hash the visit kept of the code it carried (`inviteCodeHash`). */
  readonly inviteHash: string;
  /** The number their own message just proved, which the visit's typed number matched. */
  readonly e164: string;
  readonly now: number;
}): Promise<LinkPlace> {
  try {
    const owner = await inviteLinkOwnerByHash(db, {
      codeHash: input.inviteHash,
      now: new Date(input.now),
    });
    // No founder's link owns it: a lead's own link may (WLA2).
    if (owner === undefined) return await placeThroughLead(input);
    const outcome = await placeFor(owner, input);
    traceMetric("invites.link", 1, { outcome });
    return outcome;
  } catch (cause) {
    logFailure("invite link", cause);
    return "refused";
  }
}

/**
 * Whether a founder's invite link would place this number now, read and never written: what the
 * sign-up page shows as the friend types (`/portal/view`) and once they press Continue
 * (`/portal/start`), so a market the link opens reads as open and offers the ways into the chat,
 * and one it may not open reads as it always does. Their own message proving the number decides
 * again, in one transaction (`placeThroughVisit`), so this is never what gives a place.
 */
export async function inviteLinkWouldPlace(input: {
  readonly code: string;
  readonly e164: string;
  readonly now: number;
}) {
  if (!isPersonalCode("invite", input.code)) return false;
  try {
    const owner = await personalLinkOwner(db, {
      kind: "invite",
      code: input.code,
      now: new Date(input.now),
    });
    if (owner === undefined) return await leadLinkWouldPlace(input);
    const rules = await rulesFor(owner, input);
    if (rules === undefined) return false;
    const [used, counts] = await Promise.all([
      invitesUsedBy(db, rules.issuedBy, input.now),
      inviteCounts(db, {
        market: rules.market,
        issuedBy: rules.issuedBy,
        now: input.now,
      }),
    ]);
    return (
      used < webPlaces.invitesEach && rules.refusal(counts.taken) === undefined
    );
  } catch (cause) {
    logFailure("invite link", cause);
    return false;
  }
}

/**
 * The rules a link's place is given under, for this number now: the inviter still a founder with an
 * identity, the number in a market with no rail that moves money open (FD1's exception, CBT2, as
 * `beta accept` holds), and the market's refusal at the inviter's standing. Nothing where any fails.
 */
async function rulesFor(
  owner: string,
  input: { readonly e164: string; readonly now: number }
) {
  if (!(await isFounderAccount(owner))) return undefined;
  const inviter = await firstIdentityOf(db, owner);
  if (inviter === undefined) return undefined;
  const { plane, signoffs } = await productionComposition.source.effective();
  const place = resolveMarketForPhone(plane, input.e164);
  if (place.outcome !== "market") return undefined;
  if (railsOpenIn(plane, place.market)) return undefined;
  const world = { plane, signoffs, now: input.now };
  const inviterSubject = subjectHash(inviter.channel, inviter.externalId);
  return {
    market: place.market,
    inviterSubject,
    issuedBy: friendIssuer(inviterSubject),
    refusal: (taken: number) =>
      friendGrantRefusal({
        world,
        market: place.market,
        inviterMarket: inviter.market,
        taken,
      }),
  };
}

async function placeFor(
  owner: string,
  input: { readonly e164: string; readonly now: number }
): Promise<LinkPlace> {
  const rules = await rulesFor(owner, input);
  if (rules === undefined) return "refused";
  const result = await grantFromInviteLink(db, {
    // The waitlist's own keyed hash of the number, which its proving message is looked up by.
    numberHash: subjectHash("waitlist", input.e164),
    market: rules.market,
    issuedBy: rules.issuedBy,
    inviterSubject: rules.inviterSubject,
    each: webPlaces.invitesEach,
    days: closedBeta.grantDays,
    now: input.now,
    keyring: ledgerKeyring(),
    ceiling: closedBeta.placesCeiling,
    refusal: rules.refusal,
  });
  if (result.granted !== undefined) return "granted";
  return result.already === undefined ? "refused" : "already";
}

/**
 * Whether the actor who made a lead's link may still give its place (WLA2): a founder's console
 * name only while INTERNAL_SUBJECTS still lists them, so a founder taken off the list hands out no
 * more; any other name is a command's (CTL_ACTOR), run at the server by someone who holds it.
 */
function inviterHolds(invitedBy: string | null) {
  if (invitedBy === null) return false;
  return isConsoleActor(invitedBy)
    ? isListedFounderRef(invitedBy.slice("founder:".length))
    : true;
}

/**
 * The rule a lead's place is given under, for this number now (WLA2): the number's own market, as
 * the file places it, takes its own testers, its places are not stopped and no rail that moves money
 * is open there (`leadGrantRefusal`). Nothing where it does not: no market is raised and no seat is
 * made here, so a number whose own market takes no testers sees the page as it stands.
 */
async function leadRules(input: {
  readonly e164: string;
  readonly now: number;
}) {
  const { plane, signoffs } = await productionComposition.source.effective();
  const place = resolveMarketForPhone(plane, input.e164);
  if (place.outcome !== "market") return undefined;
  const world = { plane, signoffs, now: input.now };
  const refusal = () =>
    leadGrantRefusal({
      world,
      market: place.market,
      railsOn: railsOpenIn(plane, place.market),
    });
  return refusal() === undefined
    ? { market: place.market, refusal }
    : undefined;
}

/**
 * The installation's key, for a lead's email's domain alone (WLA23), or nothing where the deployment
 * has none: then a lead gives no place while any domain is blocked.
 */
function leadKeyOrNothing() {
  return getInstallationSecrets().then(
    ({ secretEncryptionKey }) => secretEncryptionKey,
    () => undefined
  );
}

/** `placeThroughVisit` for a visit whose link is a lead's own (WLA2), counted in its own family. */
async function placeThroughLead(input: {
  readonly inviteHash: string;
  readonly e164: string;
  readonly now: number;
}): Promise<LinkPlace> {
  const lead = await leadOfOpenLink(db, {
    linkHash: input.inviteHash,
    now: input.now,
  });
  if (lead === undefined) return "none";
  const outcome = await leadPlaceFor(input);
  traceMetric("invites.link", 1, { outcome: `lead_${outcome}` });
  return outcome;
}

async function leadPlaceFor(input: {
  readonly inviteHash: string;
  readonly e164: string;
  readonly now: number;
}): Promise<Exclude<LinkPlace, "none">> {
  const rules = await leadRules(input);
  if (rules === undefined) return "refused";
  const result = await placeThroughLeadLink(db, {
    linkHash: input.inviteHash,
    // The waitlist's own keyed hash of the number, which its proving message is looked up by.
    numberHash: subjectHash("waitlist", input.e164),
    market: rules.market,
    days: closedBeta.grantDays,
    ceiling: closedBeta.placesCeiling,
    now: input.now,
    keyring: ledgerKeyring(),
    refusal: rules.refusal,
    inviterHolds,
    secretEncryptionKey: await leadKeyOrNothing(),
  });
  if (result.outcome === "granted") return "granted";
  return result.outcome === "already" ? "already" : "refused";
}

/**
 * `inviteLinkWouldPlace` for a code that is a lead's own link (WLA2): read and never written, true
 * only where its proof would place this number now: the link open with no place yet, the lead not
 * blocked, its inviter still holding, the rule allowing it and room under the file's one ceiling.
 */
async function leadLinkWouldPlace(input: {
  readonly code: string;
  readonly e164: string;
  readonly now: number;
}) {
  const lead = await leadOfOpenLink(db, {
    linkHash: inviteCodeHash(input.code),
    now: input.now,
  });
  if (
    lead === undefined ||
    lead.blockedAt !== null ||
    !inviterHolds(lead.invitedBy)
  ) {
    return false;
  }
  // A domain blocked since the link was made reads the same as at proof (WLA23).
  if (await leadUnderBlockedDomain(db, lead, await leadKeyOrNothing())) {
    return false;
  }
  if ((await leadRules(input)) === undefined) return false;
  return (await placesEverywhere(db, input.now)) < closedBeta.placesCeiling;
}
