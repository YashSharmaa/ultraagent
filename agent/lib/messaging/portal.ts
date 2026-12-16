/**
 * The sign-up page's visits, at the door (design 1.3, decisions FI1 to FI6). A Telegram start link
 * claims its visit for that chat; an iMessage reference finds its visit in the first message. Once
 * the number is proven, the visit is bound once, and what the page knew goes onto their identity:
 * the name they typed, the device's zone and language. Consent from the page's tap carries over
 * only when the proven number is the one typed (critic L3), and India's attested age only where its
 * market still takes it. Nothing here runs a model, and the tags are signed with this deployment's
 * own secret, so a forged one claims nothing.
 */
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import {
  passMacInput,
  passTokenOf,
  readPassToken,
  readStartToken,
  refCodeOf,
  refIn,
  startMacInput,
  startTokenIn,
  startTokenOf,
} from "@core/portal/tokens";
import type { ChannelId } from "@core/control-plane/types";
import { maskedNumber } from "@core/portal/number";
import { proofTagOf } from "@core/turn/onboarding";
import { db } from "@db";
import { setAgeStatus } from "@db/services/age";
import { holdBetaInviteByHash } from "@db/services/beta";
import {
  bindPortalVisit,
  claimPortalStart,
  claimedPortalVisit,
  portalVisitByRef,
} from "@db/services/portal";
import type { PortalVisit } from "@db/services/portal";
import {
  takeProvedNumber,
  waitingProvedNumber,
} from "@db/services/sign-up-code";
import { recordConsent } from "@db/services/rights";
import { subjectHash as keyedHash } from "@shared/identity/subject-hash";
import { auditLater, logFailure, traceMetric } from "./trace";

/** A visit lasts this long (design 1.6). */
const visitMs = 30 * 60_000;
/** A team pass lasts a week (design 1.10). */
const passMs = 7 * 24 * 60 * 60_000;

async function secret() {
  // Loaded here, not with the module: it reads the whole environment on import (WX3).
  const { getInstallationSecrets } =
    await import("@db/services/installation-secrets");
  return (await getInstallationSecrets()).betterAuthSecret;
}

function mac(key: string, input: string) {
  return createHmac("sha256", key)
    .update(input)
    .digest()
    .subarray(0, 16)
    .toString("base64url");
}

function sameMac(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The stored form of a start token: anyone holding the table cannot make one from it. */
export function startHashOf(token: string) {
  return createHash("sha256").update(`portal-start:${token}`).digest("hex");
}

export function watchHashOf(watch: string) {
  return createHash("sha256").update(`portal-watch:${watch}`).digest("hex");
}

/** Keyed, so a six-character reference cannot be worked back from its hash. */
export function refHashOf(ref: string) {
  return keyedHash("portal-ref", ref.toUpperCase());
}

/** The typed number, keyed: only ever compared with the proven one's. */
export function numberHashOf(e164: string) {
  return keyedHash("portal-number", e164);
}

/**
 * What `/portal/prepare` hands the page: a signed start token, its reference and a watch token. The
 * chat link a proved number is given is one too, for `signUpCode.linkMinutes` (SMS1).
 */
export async function mintVisit(now: number, lifeMs = visitMs) {
  const key = await secret();
  const nonce = randomBytes(12).toString("base64url");
  const expiresAt = now + lifeMs;
  const token = startTokenOf({
    nonce,
    expiresAt,
    mac: mac(key, startMacInput(nonce, expiresAt)),
  });
  const ref = refCodeOf(
    createHmac("sha256", key).update(`portal-ref:${nonce}`).digest()
  );
  const watch = randomBytes(24).toString("base64url");
  return { token, ref, watch, expiresAt };
}

/** A start token this deployment made, not run out, or nothing. */
export async function verifiedStart(token: string, now: number) {
  const parsed = readStartToken(token);
  if (!parsed || parsed.expiresAt <= now) return undefined;
  const key = await secret();
  const expected = mac(key, startMacInput(parsed.nonce, parsed.expiresAt));
  if (!sameMac(expected, parsed.mac)) return undefined;
  const ref = refCodeOf(
    createHmac("sha256", key).update(`portal-ref:${parsed.nonce}`).digest()
  );
  return { ...parsed, ref };
}

export async function mintTeamPass(now: number) {
  const key = await secret();
  const expiresAt = now + passMs;
  return passTokenOf(expiresAt, mac(key, passMacInput(expiresAt)));
}

export async function teamPassHolds(token: string | undefined, now: number) {
  const parsed = readPassToken(token);
  if (!parsed || parsed.expiresAt <= now) return false;
  const key = await secret();
  return sameMac(mac(key, passMacInput(parsed.expiresAt)), parsed.mac);
}

/**
 * A Telegram start link from the page, `/start go_…`: its visit is this chat's from now on, and
 * the invite it came with is held for them, as an invite link's is. Never stands in the way.
 */
export async function claimStartFrom(input: {
  readonly text: string;
  readonly channel: ChannelId;
  readonly subject: string;
}) {
  const token = startTokenIn(input.text);
  if (token === undefined) return undefined;
  try {
    const now = Date.now();
    const start = await verifiedStart(token, now);
    if (!start) return undefined;
    const visit = await claimPortalStart(db, {
      startHash: startHashOf(token),
      channel: input.channel,
      subject: input.subject,
      expiresAt: new Date(start.expiresAt),
      now: new Date(now),
    });
    if (visit?.inviteHash) {
      await holdBetaInviteByHash(db, {
        codeHash: visit.inviteHash,
        subject: input.subject,
        now,
      });
    }
    return visit;
  } catch (cause) {
    logFailure("portal claim", cause);
    return undefined;
  }
}

/** The deployment's encryption secret, which seals a proved number beside its link (SMS6). */
async function proofSecret() {
  const { getInstallationSecrets } =
    await import("@db/services/installation-secrets");
  return (await getInstallationSecrets()).secretEncryptionKey;
}

/**
 * The visit this chat claimed, the one its message just claimed or one before, whose link carries a
 * number the page proved by its code by text, still waiting (SMS1), with that number masked, for
 * the ask whose words name it, and the tag its yes carries, so that yes takes this proof and no
 * other (SMS10). Undefined for any other: a visit with no proof is the chat's own share-number
 * button's to prove, as before. Never throws.
 */
export async function proofWaitingFor(input: {
  readonly channel: ChannelId;
  readonly subject: string;
  readonly claimed?: PortalVisit | undefined;
}) {
  try {
    const now = new Date();
    const visit =
      input.claimed ??
      (await claimedPortalVisit(db, {
        channel: input.channel,
        subject: input.subject,
        now,
      }));
    if (visit === undefined) return undefined;
    const e164 = await waitingProvedNumber(db, {
      startHash: visit.startHash,
      secretEncryptionKey: await proofSecret(),
      now,
    });
    return e164 === undefined
      ? undefined
      : {
          visit,
          masked: maskedNumber(e164),
          tag: proofTagOf(visit.startHash),
        };
  } catch (cause) {
    logFailure("portal proof", cause);
    return undefined;
  }
}

/** The proved number behind a claimed visit, taken once, or nothing once another took it (SMS1). */
export async function takeProofOf(visit: PortalVisit) {
  return takeProvedNumber(db, {
    startHash: visit.startHash,
    secretEncryptionKey: await proofSecret(),
    now: new Date(),
  });
}

const refRetryMs = 3000;

/**
 * The visit behind a message that is about to prove a number: the one this chat claimed with a
 * start link, or the one its reference names. An iMessage can beat the page's own form to the
 * server, so a reference that finds nothing is looked up once more after 3 s (design 1.3, rule 3).
 */
export async function visitBehind(input: {
  readonly channel: ChannelId;
  readonly subject: string;
  readonly text: string | undefined;
  readonly waitForForm?: boolean | undefined;
}): Promise<PortalVisit | undefined> {
  try {
    const claimed = await claimedPortalVisit(db, {
      channel: input.channel,
      subject: input.subject,
      now: new Date(),
    });
    if (claimed) return claimed;
    const ref = refIn(input.text);
    if (ref === undefined) return undefined;
    const hash = refHashOf(ref);
    const found = await portalVisitByRef(db, hash, new Date());
    if (found || input.waitForForm !== true) return found;
    await new Promise((resolve) => {
      setTimeout(resolve, refRetryMs);
    });
    return await portalVisitByRef(db, hash, new Date());
  } catch (cause) {
    logFailure("portal visit", cause);
    return undefined;
  }
}

/** Whether a market still takes the page's tap as the age line it showed (critic D6). */
function attestationHolds(plane: ControlPlane, market: string, now: number) {
  const until = ownEntry(plane.markets, market)?.age.signupAttestation?.until;
  return until !== undefined && now < Date.parse(`${until}T00:00:00Z`);
}

export interface BoundVisit {
  readonly visit: PortalVisit;
  /** What they typed to be called, where it reads as a name. */
  readonly callName?: string | undefined;
  /** The page's tap is their consent, because the proven number is the one they typed. */
  readonly consentCarried: boolean;
  /** A typed number that is not the one proven, which chat says once (design 1.3, rule 2). */
  readonly numberDiffers: boolean;
}

/**
 * The proven number binds the visit, once, whoever else is trying. Its facts reach their identity
 * only where the market has `features.portal` on (FI1), and its consent only on a matching number.
 */
export async function bindVisitOnProof(input: {
  readonly visit: PortalVisit;
  readonly channel: ChannelId;
  readonly externalId: string;
  readonly subject: string;
  readonly market: string;
  readonly provenPhone?: string | undefined;
  readonly outcome: "bound" | "declined" | "waitlisted";
}): Promise<BoundVisit | undefined> {
  const { visit, market } = input;
  try {
    const { plane } = await productionComposition.source.effective();
    const now = Date.now();
    const portalOn = ownEntry(plane.markets, market)?.features.portal === true;
    const bound = await bindPortalVisit(db, {
      id: visit.id,
      channel: input.channel,
      externalId: input.externalId,
      subject: input.subject,
      outcome: input.outcome,
      applyFacts: portalOn,
      now: new Date(now),
    });
    if (!bound) return undefined;
    const typedMatches =
      bound.numberHash !== null &&
      input.provenPhone !== undefined &&
      bound.numberHash === numberHashOf(input.provenPhone);
    traceMetric("portal.proof", 1, {
      channel: input.channel,
      market,
      outcome: input.outcome,
      kind: bound.device ?? "other",
      state:
        bound.viewedAt === null
          ? "unknown"
          : now - bound.viewedAt.getTime() <= 30_000
            ? "30s"
            : now - bound.viewedAt.getTime() <= 60_000
              ? "60s"
              : "slower",
    });
    // The page's one consent line sits above its iMessage button and names it, so it stands only
    // for a chat proven on iMessage: a visit that went on to Telegram carries none (OBW6).
    const consentCarried =
      portalOn &&
      input.outcome === "bound" &&
      input.channel === "imessage" &&
      typedMatches &&
      bound.consentWording !== null;
    if (consentCarried) {
      await recordConsent(db, {
        subjectHash: input.subject,
        channel: input.channel,
        market,
        scope: "ai_processing",
        action: "given",
        source: "portal_tap",
        template: bound.consentWording ?? undefined,
      });
      auditLater({
        type: "consent.recorded",
        actor: { kind: "user" },
        subject: input.subject,
        market,
        channel: input.channel,
        reasonCode: "portal_tap",
        detail: { consentTemplate: bound.consentWording ?? "" },
      });
      // The page showed "you confirm you're 18 or older" above the button, in a market that
      // takes that until its date. A hint of youth still opens the neutral question (FI5).
      if (bound.ageAttested && attestationHolds(plane, market, now)) {
        const set = await setAgeStatus(db, {
          channel: input.channel,
          externalId: input.externalId,
          status: "adult",
          method: "attested",
        });
        if (set) {
          traceMetric("age.attempt", 1, {
            method: "attested",
            result: "adult",
            market,
          });
        }
      }
    }
    return {
      visit: bound,
      callName: portalOn ? (bound.callName ?? undefined) : undefined,
      consentCarried,
      numberDiffers:
        bound.numberHash !== null &&
        input.provenPhone !== undefined &&
        !typedMatches,
    };
  } catch (cause) {
    logFailure("portal bind", cause);
    return undefined;
  }
}
