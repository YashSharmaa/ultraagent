import {
  cameFromOurOwnPage,
  readFormPost,
  seeOther,
} from "@app/_lib/public-form";
import { ledgerKeyring } from "@app/_lib/ledger-keyring";
import { e164Of } from "@core/control-plane/market-resolution";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import { takeRequestSlot } from "@db/services/request-windows";
import { leaveWaitlist } from "@db/services/waitlist";
import { sourceOf } from "@shared/identity/request-source";
import {
  resultPage,
  typedNumber,
  waitlistHash,
  waitlistLimit,
} from "../_lib/form";

/**
 * Taking a number off the list, which is as easy as putting it on. It answers the same whether
 * or not the number was there, so this cannot be used to find out who is on the list. Whoever
 * has someone's number can take it off, which costs that person one message they asked for.
 */
export async function POST(request: Request) {
  if (!cameFromOurOwnPage(request)) return new Response(null, { status: 403 });
  const form = await readFormPost(request);
  const number = typedNumber(form?.get("number") ?? null);
  if (!/^\+[1-9]\d{6,14}$/u.test(number)) {
    return seeOther(resultPage("invalid"));
  }
  const now = Date.now();
  try {
    const allowed = await takeRequestSlot(db, {
      ...waitlistLimit,
      door: "waitlist",
      source: sourceOf(request, "waitlist"),
      now,
    });
    if (!allowed) return seeOther(resultPage("busy"));
    // Joining keeps the canonical form, so that is what is taken off, and the typed form too
    // for anything kept another way.
    const canonical = e164Of(number);
    await leaveWaitlist(db, {
      numberHashes: [
        ...(canonical === undefined ? [] : [waitlistHash(canonical)]),
        waitlistHash(number),
      ],
      now,
      keyring: ledgerKeyring(),
    });
    return seeOther(resultPage("left"));
  } catch (cause) {
    console.error(`[waitlist] could not leave: ${errorTagOf(cause)}`);
    return seeOther(resultPage("busy"));
  }
}
