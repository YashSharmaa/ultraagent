import { readFormPost } from "@app/_lib/public-form";
import { ledgerKeyring } from "@app/_lib/ledger-keyring";
import controlPlane from "@config/control-plane";
import { waitlistInvite } from "@config/settings";
import { emailOf } from "@core/portal/form";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import { getInstallationSecrets } from "@db/services/installation-secrets";
import { takeRequestSlot } from "@db/services/request-windows";
import { consentWordingDigest } from "@db/services/waitlist";
import {
  countRefusedLeadPost,
  countWaitlistLead,
  joinWaitlistLead,
} from "@db/services/waitlist-leads";
import { sourceOf } from "@shared/identity/request-source";
import { leadLimit, typedLeadName } from "../_lib/form";
import { cameFromTheSiteOrOurs, leadAnswer } from "./_lib/answer";

/**
 * The public waitlist's form on the app's own page (JWL5 to JWL7): a name and an email, kept
 * sealed so the operator can write when a place is ready, and nothing is sent from
 * here: a join under words that name the welcome note marks it due for the sweep (WLM1, WLM2). In the old join's order: where it came from, the form, the trap field, the shapes, the
 * limit, then the write with its ledger rows. An address already on the list is answered as a new
 * one, so nobody learns who is on it, and a failure is logged by its tag alone. A post refused as not
 * reading or past the limit is counted, inside an hourly allowance of its own, and the count never
 * changes the answer or stands in its way (WLA12).
 */
export async function POST(request: Request) {
  if (!cameFromTheSiteOrOurs(request)) {
    return new Response(null, { status: 403 });
  }
  const form = await readFormPost(request);
  if (!form) return await refused(request, "invalid");
  // A field a person never sees: anything in it is a script, answered as a join and kept nowhere.
  if ((form.get("website") ?? "") !== "") return leadAnswer(request, "joined");
  const name = typedLeadName(form.get("name"));
  const email = emailOf(form.get("email"));
  const agreed = agreedWords(form.get("agreed"));
  if (name === undefined || email === undefined || agreed === undefined) {
    return await refused(request, "invalid");
  }
  const now = Date.now();
  try {
    const allowed = await takeRequestSlot(db, {
      ...leadLimit,
      door: "waitlist_lead",
      source: sourceOf(request, "waitlist_lead"),
      now,
    });
    if (!allowed) return await refused(request, "limited", now);
    const { secretEncryptionKey } = await getInstallationSecrets();
    await joinWaitlistLead(db, {
      email,
      name,
      consentWording: agreed.digest,
      welcome: agreed.welcome,
      now,
      secretEncryptionKey,
      keyring: ledgerKeyring(),
    });
    await counted("joined", now);
    return leadAnswer(request, "joined");
  } catch (cause) {
    // The tag says what failed, and no name or address is ever in a line here.
    console.error(`[waitlist] could not keep a lead: ${errorTagOf(cause)}`);
    await counted("failed", now);
    return leadAnswer(request, "busy");
  }
}

/**
 * Which words the form showed (WLM1): its `agreed` field is the digest of the consent it rendered.
 * None is a page published before the consent named the welcome note, so it agreed to the words
 * before and no note is due; the digest of today's consent makes one due; anything else is refused.
 */
function agreedWords(field: string | null) {
  const words = controlPlane.copy.waitlistLead;
  if (field === null) {
    return {
      digest: consentWordingDigest(words.consentBefore),
      welcome: false,
    };
  }
  const digest = consentWordingDigest(words.consent);
  return field === digest ? { digest, welcome: true } : undefined;
}

/** A count never stands in the way of the answer. */
async function counted(result: "joined" | "failed", at: number) {
  await countWaitlistLead(db, { result, at }).catch((cause: unknown) => {
    console.error(`[waitlist] lead not counted: ${errorTagOf(cause)}`);
  });
}

/**
 * A refused post answered as it always is, counted first where this hour's allowance for that result
 * holds (WLA12): a count that cannot be written, or is past its allowance, changes nothing.
 */
async function refused(
  request: Request,
  result: "invalid" | "limited",
  at = Date.now()
) {
  await countRefusedLeadPost(db, {
    result,
    at,
    perHour: waitlistInvite.refusedPerHour,
  }).catch((cause: unknown) => {
    console.error(`[waitlist] refused post not counted: ${errorTagOf(cause)}`);
  });
  return leadAnswer(request, result);
}
