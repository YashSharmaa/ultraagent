/**
 * Who gets in. This runs before any model call and before anything about a person is
 * stored, so someone we decline leaves only a hash behind and their message goes
 * nowhere. See docs/architecture.md sections 4 and 13.
 */
import type { ChannelDoor } from "@compose/door";
import { ledgerKeyring, productionComposition } from "@compose/production";
import {
  ageModeNow,
  ageStopKind,
  declineRepeatMs,
} from "@core/compliance/blocks";
import { ownEntry } from "@core/control-plane/decide";
import {
  declineForDecision,
  resolveEntry,
  senderIsProven,
} from "@core/turn/entry";
import type { DeclineKind } from "@core/turn/entry";
import { assumedZone } from "@core/turn/timezone/phone";
import type { InboundMessage } from "@core/ports/channel";
import { db } from "@db";
import { minorOfPerson } from "@db/services/age";
import {
  findChannelIdentity,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { markGetToKnow } from "@db/services/portal";
import { lastErasedAt } from "@db/services/rights";
import { isProductionEnvironment } from "@shared/environment/env/control-plane";
import { publicWebOrigin } from "@shared/environment/origin";
import { subjectHash as keyedHash } from "@shared/identity/subject-hash";
import { waitlistAnswer } from "@core/compliance/blocks";
import { refIn } from "@core/portal/tokens";
import { consentWordingDigest, joinWaitlist } from "@db/services/waitlist";
import type { WaitlistChat } from "@db/services/waitlist";
import { joinWithGrant, joinWithInvite, seatHomeFor } from "./invites";
import { ownMarketTakesTesters, takesTesters } from "@core/beta/invite";
import type { BetaRefusalLine } from "@core/beta/invite";
import type { PortalVisit } from "@db/services/portal";
import { placeThroughVisit } from "../account/invites";
import { bindVisitOnProof, numberHashOf, visitBehind } from "./portal";
import type { BoundVisit } from "./portal";
import { captureSecondChannel } from "./second-channel";
import { subjectHash } from "./subject";
import { auditLater, currentTrace, logFailure } from "./trace";

type Identity = Awaited<
  ReturnType<typeof provisionChannelIdentity>
>["identity"];

export type Admission =
  /**
   * Nothing proves who sent this, and anyone can claim to be anyone over SMS. So there is
   * nobody to tell, and a reply would be us texting whoever's number they typed.
   */
  | { readonly outcome: "ignored"; readonly subject: string }
  | {
      readonly outcome: "declined";
      readonly kind: DeclineKind;
      /** For its kill switches. A decline's record does not hold it. */
      readonly market?: string | undefined;
      readonly country?: string | undefined;
      readonly subject: string;
      /** They asked to hold a place, by message, and it is held (critic L2, decision FI6). */
      readonly heldPlace?: boolean | undefined;
      /** Their invite's own line, where it could not be spent (decision TV6). */
      readonly inviteLine?: BetaRefusalLine | undefined;
    }
  | {
      readonly outcome: "admitted";
      readonly identity: Identity;
      readonly market: string;
      readonly subject: string;
      /** The sign-up page's visit this message proved, where there was one (FI1). */
      readonly bound?: BoundVisit | undefined;
    };

/** The pre-filled message that holds a place, or the same said in their own words. */
const holdsAPlace =
  /\b(?:tell|text|message|let) me (?:know )?when (?:it|you|agent)?\s?(?:opens?|(?:are|is) open|launch(?:es)?)\b/iu;

/**
 * Whether this message comes from a visit of the sign-up page, so it is worth looking one up:
 * Telegram's number from its one-tap button, after a start link, or an iMessage with a reference.
 */
function mayCarryAVisit(message: InboundMessage) {
  return message.conversation.channel === "telegram"
    ? message.verifiedPhone !== undefined
    : refIn(message.text) !== undefined;
}

/**
 * A place held by message (critic L2): the number is proven by the channel, the consent is its
 * holder's own, and nothing goes by SMS. Kept only where the market keeps a list, on the same
 * sealed row and for the same 12 months as the page's own list. Whether it held.
 */
async function holdAPlace(input: {
  readonly e164: string;
  readonly market: string;
  readonly country: string;
  /** The chat it was asked from, which the notice goes to and whose "stop" finds it (C3F13). */
  readonly chat: WaitlistChat | undefined;
}) {
  const { plane, signoffs } = await productionComposition.source.effective();
  const now = Date.now();
  if (waitlistAnswer({ plane, signoffs, now }, input.market) !== "keep") {
    return false;
  }
  const { getInstallationSecrets } =
    await import("@db/services/installation-secrets");
  const { secretEncryptionKey } = await getInstallationSecrets();
  await joinWaitlist(db, {
    // The page's own list's key, so leaving it there takes this one off too.
    numberHash: keyedHash("waitlist", input.e164),
    number: input.e164,
    country: input.country,
    market: input.market,
    consentWording: consentWordingDigest(
      plane.copy.onboarding.placeHeld.replaceAll("{{name}}", plane.product.name)
    ),
    now,
    secretEncryptionKey,
    keyring: ledgerKeyring(),
    chat: input.chat,
  });
  return true;
}

/**
 * The chat a place is held from (C3F13, ruling R8): its thread, sealed with the number, and the
 * decline's own subject, so "I'll message you right here" can be kept and a "stop" said there finds
 * the row with no number in it. Only the two channels a notice can go by; any other keeps none.
 */
function heldFromChat(
  message: InboundMessage,
  subject: string
): WaitlistChat | undefined {
  const { channel, conversationId, deliveryHint } = message.conversation;
  if (channel !== "telegram" && channel !== "imessage") return undefined;
  return {
    channel,
    address:
      deliveryHint === undefined
        ? { conversationId }
        : { conversationId, deliveryHint },
    chatHash: subject,
  };
}

/**
 * How long before one person can be told anything again. Once per 30 days, and a denied place
 * gets its one line and no retry. See docs/architecture.md section 13.
 */
export function declineWindowFor(kind: DeclineKind) {
  return declineRepeatMs(kind === "deny" ? "refuse" : "waitlist");
}

/**
 * The page a waitlist decline links, which is where anything more than the fact belongs. A
 * deployment with no address a phone can open for it still says the fact, with no link (LK1).
 */
export function waitlistPage() {
  const origin = publicWebOrigin();
  return origin === undefined ? undefined : `${origin}/waitlist`;
}

export async function admit(
  message: InboundMessage,
  door: Pick<ChannelDoor, "adapter" | "entry">,
  signal: AbortSignal,
  options: {
    /**
     * `message.verifiedPhone` is the number the sign-up page proved by its code, carried to this
     * chat by a link anyone holding it could open, and taken by this chat's yes under words that
     * named it (SMS10), not a number the channel vouched for as this chat's own.
     */
    readonly numberFromPage?: boolean | undefined;
  } = {}
): Promise<Admission> {
  const channel = message.conversation.channel;
  const subject = subjectHash(channel, message.senderId);
  const { plane } = await productionComposition.source.effective();
  const declined = (
    kind: DeclineKind,
    where: {
      market?: string;
      country?: string | undefined;
      inviteLine?: BetaRefusalLine | undefined;
    } = {}
  ): Admission => {
    // No market is known yet, and a deny still leaves a row. A code, never who it was. A denied
    // place is the same, because its name there would say where they are.
    if (where.market === undefined || kind === "deny") {
      productionComposition.recordPreMarketDecline(`entry.${kind}`);
    }
    // Every way of being turned away comes through here. Nothing about who, and nothing about
    // where for a denied place: a held market is a count, and this row is what it counts.
    auditLater({
      type: "gate.denied",
      actor: { kind: "system" },
      channel,
      market: kind === "deny" ? undefined : where.market,
      reasonCode: kind,
    });
    return {
      outcome: "declined",
      kind,
      subject,
      ...where,
      // Someone from a denied place leaves a hash, and nothing about where they are.
      country: kind === "deny" ? undefined : where.country,
    };
  };

  if (
    !senderIsProven(plane, {
      channel,
      transport: message.transport,
      verifiedPhone: message.verifiedPhone,
    })
  ) {
    productionComposition.recordPreMarketDecline("entry.unproven_sender");
    return { outcome: "ignored", subject };
  }

  const existing = await findChannelIdentity(db, channel, message.senderId);
  let market = existing?.market;
  let country = existing?.country ?? undefined;
  let verifiedPhone = message.verifiedPhone;
  if (!market) {
    const entry = resolveEntry(plane, {
      channel,
      transport: message.transport,
      production: isProductionEnvironment(),
      verifiedPhone: message.verifiedPhone,
      countrySignal: message.countrySignal,
      numberProof: door.entry.numberProof,
    });
    if (entry.outcome === "unproven_sender") {
      productionComposition.recordPreMarketDecline("entry.unproven_sender");
      return { outcome: "ignored", subject };
    }
    if (entry.outcome !== "market") {
      return declined(entry.outcome, {
        country:
          entry.outcome === "unknown_country" ? entry.country : undefined,
      });
    }
    market = entry.market;
    country = entry.country;
    verifiedPhone = entry.e164;
  }

  // Section 13's table says a hash only. Asked under its own name, a denied place would be on a
  // decision, a span and a count, each with a way back to them, so it is not asked at all.
  if (ownEntry(plane.markets, market)?.status === "deny") {
    return declined("deny", { market });
  }

  // Someone new whose own market takes no testers, holding a place the founders gave their proven
  // number in the market of places alone (CBA4), is served there from this message on: below, its
  // gate asks the seat's own check, and spending the place lists and seats them in one transaction.
  // Their country stays their own, for the record and for what reads it.
  if (
    !existing &&
    verifiedPhone !== undefined &&
    !ownMarketTakesTesters(
      plane,
      market,
      ownEntry(plane.markets, market)?.status
    )
  ) {
    market = (await seatHomeFor({ market, verifiedPhone })) ?? market;
  }

  const authorized = () =>
    productionComposition
      .stackFor(market)
      .authorize(
        { port: "channel", channel, adapter: door.adapter },
        { market, signal, correlationHash: subject, trace: currentTrace() }
      );
  let refused = declineForDecision(
    await authorized(),
    message,
    door.entry,
    plane,
    market
  );
  // The sign-up page's visit behind this message, looked up once for every step below that asks.
  let visitLookup: Promise<PortalVisit | undefined> | undefined;
  const visitOnce = () => {
    visitLookup ??= visitBehind({
      channel,
      subject,
      text: message.text,
      // An iMessage can beat the page's form to us. Telegram's number comes well after it.
      waitForForm: channel !== "telegram",
    });
    return visitLookup;
  };
  // Someone a beta market does not list yet may hold an invite to it, or have just sent one. And
  // anyone turned away where testers stand, at `internal` with the founders or at `beta`, may have
  // a proven number the founders gave a place from the waitlist (answer (a), CBT3 and CBT10), or
  // be proving the number they typed on a visit that carried a founder's invite link (WD18).
  const invited =
    refused === "beta"
      ? await joinWithInvite({ subject, market, channel, text: message.text })
      : undefined;
  const proven = existing?.phoneE164 ?? verifiedPhone;
  const mayJoin =
    refused !== undefined &&
    invited?.joined !== true &&
    takesTesters(ownEntry(plane.markets, market)?.status);
  if (mayJoin && proven !== undefined && mayCarryAVisit(message)) {
    await placeFromLinkVisit(visitOnce, proven);
  }
  const granted =
    mayJoin &&
    proven !== undefined &&
    (await joinWithGrant({ subject, market, channel, verifiedPhone: proven }));
  const joined: typeof invited = granted ? { joined: true } : invited;
  if (joined?.joined === true) {
    refused = declineForDecision(
      await authorized(),
      message,
      door.entry,
      plane,
      market
    );
  }
  if (refused) {
    const turnedAway = declined(refused, {
      market,
      country,
      inviteLine:
        refused === "beta" && joined?.joined === false
          ? joined.line
          : undefined,
    });
    return mayCarryAVisit(message)
      ? declinedWithVisit(turnedAway, message, verifiedPhone, visitOnce)
      : turnedAway;
  }

  // Someone under age hears one line, and only a correction of it is read. A market that asks for
  // an age check, where nothing has established theirs, says so before anything about them is kept.
  const config = ownEntry(plane.markets, market);
  // One person has one age (A2B1): a stop on another chat of theirs, by a link or by the number
  // they came with, holds here too, whatever this chat's own row still says.
  const minor =
    existing?.ageStatus === "minor"
      ? existing
      : await minorOfPerson(db, {
          userId: existing?.userId,
          phoneE164: existing?.phoneE164 ?? verifiedPhone,
        });
  if (minor) {
    return declined(
      config ? ageStopKind(config, minor, Date.now()) : "age_minor_final",
      { market, country }
    );
  }
  if (
    config &&
    ageModeNow(config, Date.now()) === "blocked" &&
    existing?.ageStatus !== "adult"
  ) {
    return declined("age_blocked", { market, country });
  }

  if (existing) {
    return {
      outcome: "admitted",
      identity: existing,
      market,
      subject,
      bound: mayCarryAVisit(message)
        ? await bindIfVisited(message, existing, market, subject, visitOnce)
        : undefined,
    };
  }
  // What a channel states beats what a number suggests, and either beats asking.
  const assumed = assumedZone({ phoneE164: verifiedPhone, country });
  // A provider repeating something from before they deleted everything. It would put their
  // words back with nobody asking, so this is the one thing checked for someone new.
  const erasedAt = await lastErasedAt(db, subject);
  if (erasedAt && Date.parse(message.occurredAt) <= erasedAt.getTime()) {
    return { outcome: "ignored", subject };
  }
  // A number the page proved has done its work by here: it placed them, spent any place the
  // founders gave it, and turned away a number under age, as a channel's own does. It is not kept
  // as this chat's number, because a link carried it here, and everything that takes one number as
  // one person (an age stop beside it, a pause or a stop across accounts, the web sign-in, a
  // second route, a later place) reads only `phone_e164`, which only a channel proves (SMS10).
  const evidence =
    options.numberFromPage === true
      ? "page_code"
      : verifiedPhone
        ? "verified_phone"
        : "channel_sender";
  const { identity, created } = await provisionChannelIdentity(db, {
    channel,
    externalId: message.senderId,
    market,
    country,
    verifiedPhone: evidence === "verified_phone" ? verifiedPhone : undefined,
    timezone: message.timezone ?? assumed,
    timezoneSource: message.timezone ? "stated" : "assumed",
    method: evidence,
    syntheticEmail: `${subject}@channel.invalid`,
  });
  if (created) {
    // Someone who already knows us on another channel with this number has a second route.
    await captureSecondChannel({
      channel,
      externalId: message.senderId,
      phoneE164: identity.phoneE164,
      market,
    });
    // Someone new is asked their name and, later, their email in the chat, on every channel, since
    // the page asks neither now (SMS7). Set only here, as they are made: nobody already in is.
    await markGetToKnow(db, {
      channel,
      externalId: message.senderId,
      now: new Date(),
    }).catch((cause: unknown) => {
      logFailure("get to know", cause);
    });
    auditLater({
      type: "identity.linked",
      actor: { kind: "user" },
      subject,
      market,
      channel,
      reasonCode: evidence,
    });
    auditLater({
      type: "identity.market_assigned",
      actor: { kind: "system" },
      subject,
      market,
      channel,
      reasonCode: evidence,
    });
  }
  return {
    outcome: "admitted",
    identity,
    market,
    subject,
    bound: mayCarryAVisit(message)
      ? await bindIfVisited(message, identity, market, subject, visitOnce)
      : undefined,
  };
}

/** The visit this message proved, bound once, with its facts now on their identity (FI1). */
async function bindIfVisited(
  message: InboundMessage,
  identity: Identity,
  market: string,
  subject: string,
  visitOnce: () => Promise<PortalVisit | undefined>
) {
  const channel = message.conversation.channel;
  const visit = await visitOnce();
  if (!visit) return undefined;
  return bindVisitOnProof({
    visit,
    channel,
    externalId: message.senderId,
    subject,
    market,
    provenPhone: identity.phoneE164 ?? message.verifiedPhone,
    outcome: "bound",
  });
}

/**
 * A friend through a founder's invite link (WD18): the sign-up page's visit that carried the link,
 * whose typed number is the one this message proves, gives that number its place now, which
 * `joinWithGrant` spends in the same step. A visit with no link, a link renewed or gone since, or a
 * proven number that is not the one typed gives nothing, so a number typed on the form alone, a
 * script's, never takes one of a link's places. It never stands in the way.
 */
async function placeFromLinkVisit(
  visitOnce: () => Promise<PortalVisit | undefined>,
  proven: string
) {
  try {
    const visit = await visitOnce();
    if (
      visit?.inviteHash === undefined ||
      visit.inviteHash === null ||
      visit.numberHash !== numberHashOf(proven)
    ) {
      return;
    }
    await placeThroughVisit({
      inviteHash: visit.inviteHash,
      e164: proven,
      now: Date.now(),
    });
  } catch (cause) {
    logFailure("invite link", cause);
  }
}

/**
 * Turned away by a market that is not open to them, from a visit of the page or with the words
 * that ask for it: the visit is bound as what it came to, and a place is held where they asked.
 */
async function declinedWithVisit(
  turnedAway: Admission,
  message: InboundMessage,
  e164: string | undefined,
  visitOnce: () => Promise<PortalVisit | undefined>
): Promise<Admission> {
  if (turnedAway.outcome !== "declined") return turnedAway;
  const { kind, market, country, subject } = turnedAway;
  const channel = message.conversation.channel;
  try {
    const visit = await visitOnce();
    const asked =
      visit?.intent === "waitlist" || holdsAPlace.test(message.text);
    const canHold =
      asked &&
      (kind === "waitlist" || kind === "beta") &&
      e164 !== undefined &&
      market !== undefined &&
      country !== undefined;
    const held = canHold
      ? await holdAPlace({
          e164,
          market,
          country,
          chat: heldFromChat(message, subject),
        })
      : false;
    if (visit && market !== undefined) {
      await bindVisitOnProof({
        visit,
        channel,
        externalId: message.senderId,
        subject,
        market,
        provenPhone: e164,
        outcome: held ? "waitlisted" : "declined",
      });
    }
    return held ? { ...turnedAway, heldPlace: true } : turnedAway;
  } catch (cause) {
    logFailure("hold a place", cause);
    return turnedAway;
  }
}
