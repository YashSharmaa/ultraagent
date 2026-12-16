import { after } from "next/server";
import { readFormPost } from "@app/_lib/public-form";
import { ledgerKeyring } from "@app/_lib/ledger-keyring";
import { emailOf } from "@core/portal/form";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import { takeRequestSlot } from "@db/services/request-windows";
import {
  countWaitlistLead,
  leadHashesOf,
  leaveWaitlistLead,
} from "@db/services/waitlist-leads";
import { sourceOf } from "@shared/identity/request-source";
import { leadLimit } from "../../_lib/form";
import { cameFromTheSiteOrOurs, leadAnswer } from "../_lib/answer";

/**
 * Taking an email off the public waitlist, as easy as putting it on (JWL8). It answers the same
 * whether or not the address was there, under the join's own limit, and it answers before the
 * leave is done, so neither the words nor the time it takes shows who is on the list (cold check
 * R3). The row goes, and the ledger keeps that the consent ended.
 */
export async function POST(request: Request) {
  if (!cameFromTheSiteOrOurs(request)) {
    return new Response(null, { status: 403 });
  }
  const form = await readFormPost(request);
  const email = emailOf(form?.get("email"));
  if (email === undefined) return leadAnswer(request, "leaveInvalid");
  const now = Date.now();
  try {
    const allowed = await takeRequestSlot(db, {
      ...leadLimit,
      door: "waitlist_lead",
      source: sourceOf(request, "waitlist_lead"),
      now,
    });
    if (!allowed) return leadAnswer(request, "limited");
  } catch (cause) {
    console.error(`[waitlist] could not take a lead off: ${errorTagOf(cause)}`);
    return leadAnswer(request, "busy");
  }
  after(async () => {
    try {
      // Its own entry, and one kept with a trailing dot before WLA20 (WLA37).
      let left = false;
      for (const leadHash of leadHashesOf(email)) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Two at most, one after the other.
        const gone = await leaveWaitlistLead(db, {
          leadHash,
          now,
          keyring: ledgerKeyring(),
        });
        left ||= gone;
      }
      if (!left) return;
      await countWaitlistLead(db, { result: "left", at: now }).catch(
        (cause: unknown) => {
          console.error(`[waitlist] lead not counted: ${errorTagOf(cause)}`);
        }
      );
    } catch (cause) {
      console.error(
        `[waitlist] could not take a lead off: ${errorTagOf(cause)}`
      );
    }
  });
  return leadAnswer(request, "left");
}
