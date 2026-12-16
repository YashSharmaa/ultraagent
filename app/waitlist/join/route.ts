import {
  cameFromOurOwnPage,
  readFormPost,
  seeOther,
} from "@app/_lib/public-form";
import { ledgerKeyring } from "@app/_lib/ledger-keyring";
import { readRunningPlane } from "@app/_lib/running-plane";
import controlPlane from "@config/control-plane";
import { waitlistAnswer } from "@core/compliance/blocks";
import { resolveMarketForPhone } from "@core/control-plane/market-resolution";
import { errorTagOf } from "@core/telemetry/sanitize";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { getInstallationSecrets } from "@db/services/installation-secrets";
import { takeRequestSlot } from "@db/services/request-windows";
import { consentWordingDigest, joinWaitlist } from "@db/services/waitlist";
import { sourceOf } from "@shared/identity/request-source";
import {
  resultPage,
  typedEmail,
  typedNumber,
  waitlistHash,
  waitlistLimit,
} from "../_lib/form";

/**
 * Someone asks to be told when it opens where they are. The order matters: nothing is written
 * until the number is known to belong to a place that keeps a list, so someone in a place held
 * or denied leaves nothing at all, not a hash and not a count. What they agreed to is recorded
 * as a digest of the words the page showed, here and on the ledger, and never in a chat.
 */
export async function POST(request: Request) {
  if (!cameFromOurOwnPage(request)) return new Response(null, { status: 403 });
  const form = await readFormPost(request);
  if (!form) return seeOther(resultPage("invalid"));
  if (form.get("consent") !== "yes") {
    return seeOther(resultPage("needs_consent"));
  }
  const email = typedEmail(form.get("email"));
  if (!email.ok) return seeOther(resultPage("invalid"));
  const now = Date.now();
  try {
    const world = await readRunningPlane(now);
    if (world.unreadable) return seeOther(resultPage("busy"));
    const number = typedNumber(form.get("number"));
    const place = resolveMarketForPhone(world.plane, number);
    if (place.outcome !== "market") return seeOther(resultPage("invalid"));
    const answer = waitlistAnswer(world, place.market);
    if (answer !== "keep") return seeOther(resultPage(answer));
    const allowed = await takeRequestSlot(db, {
      ...waitlistLimit,
      door: "waitlist",
      source: sourceOf(request, "waitlist"),
      now,
    });
    if (!allowed) return seeOther(resultPage("busy"));
    const { secretEncryptionKey } = await getInstallationSecrets();
    await joinWaitlist(db, {
      numberHash: waitlistHash(place.e164),
      number: place.e164,
      country: place.country,
      market: place.market,
      consentWording: consentWordingDigest(
        fillName(controlPlane, controlPlane.copy.waitlistPage.consent)
      ),
      now,
      secretEncryptionKey,
      keyring: ledgerKeyring(),
      email: email.email,
    });
    return seeOther(resultPage("joined"));
  } catch (cause) {
    // The tag says what failed, and no number is ever in a line here.
    console.error(`[waitlist] could not join: ${errorTagOf(cause)}`);
    return seeOther(resultPage("busy"));
  }
}
