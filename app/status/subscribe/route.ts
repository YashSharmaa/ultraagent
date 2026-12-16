import {
  cameFromOurOwnPage,
  readFormPost,
  seeOther,
} from "@app/_lib/public-form";
import controlPlane from "@config/control-plane";
import { errorTagOf } from "@core/telemetry/sanitize";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { getInstallationSecrets } from "@db/services/installation-secrets";
import { takeRequestSlot } from "@db/services/request-windows";
import { requestStatusEmails, typedEmail } from "@db/services/status";
import { consentWordingDigest } from "@db/services/waitlist";
import { sourceOf } from "@shared/identity/request-source";

/**
 * A day's asks, from one place and from everyone (decision RAP5): each can mail a stranger from our
 * alerts sender, so the whole day's ceiling is a small share of the mail plan's month, and a person
 * subscribing never gets near either. One address is mailed once while its link is out
 * (`requestStatusEmails`), however often it is asked for.
 */
const subscribeLimit = {
  windowMs: 24 * 60 * 60 * 1000,
  perSource: 3,
  perEveryone: 30,
} as const;

const resultPage = (result: string) => `/status?result=${result}`;

/**
 * Someone asks for status emails (decision MS7). Nothing is sent from here: the status job mails
 * a link, and nothing else goes to the address until it is pressed. The answer is the same
 * whether the address was new, waiting or already on the list, so nobody can learn who is.
 */
export async function POST(request: Request) {
  // A browser posting our own page's form says our origin; a caller that says nothing is no
  // browser on our page, and could ask for mail to anyone (RAP5).
  if (!cameFromOurOwnPage(request, true)) {
    return new Response(null, { status: 403 });
  }
  const form = await readFormPost(request);
  if (!form) return seeOther(resultPage("invalid"));
  if (form.get("consent") !== "yes")
    return seeOther(resultPage("needs_consent"));
  const email = typedEmail(form.get("email"));
  if (!email) return seeOther(resultPage("invalid"));
  const now = Date.now();
  try {
    const allowed = await takeRequestSlot(db, {
      ...subscribeLimit,
      door: "status_subscribe",
      source: sourceOf(request, "status_subscribe"),
      now,
    });
    if (!allowed) return seeOther(resultPage("busy"));
    const { secretEncryptionKey } = await getInstallationSecrets();
    await requestStatusEmails(db, {
      email,
      list: "updates",
      consentWording: consentWordingDigest(
        fillName(controlPlane, controlPlane.copy.statusPage.consent)
      ),
      secretEncryptionKey,
      now,
    });
    return seeOther(resultPage("sent"));
  } catch (cause) {
    console.error(`[status] could not subscribe: ${errorTagOf(cause)}`);
    return seeOther(resultPage("busy"));
  }
}
