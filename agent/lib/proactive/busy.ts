/**
 * Delivery that respects busy times (decision WT13). Before a watch's alert, a chaser or the
 * agent's own help goes, their calendar is read for a meeting with someone else running now; one
 * that is, holds what can wait until it ends, three hours at most. Their own address, read once
 * from their sent mail, tells a meeting with outside people from one inside their company. A read
 * that fails holds nothing: a calendar that could not answer is no reason to sit on an alert.
 */
import { productionComposition } from "@compose/production";
import type { Ctl } from "@core/ports/common";
import { addressIn } from "@core/monitors/chase";
import { inMeetingUntil } from "@core/proactive/decide";
import {
  onConnectedAccount,
  onGoogleAccount,
} from "../google-workspace/client";
import { logFailure } from "../messaging/trace";

const readLimitMs = 8000;
const hourMs = 60 * 60_000;

type GatedStack = ReturnType<(typeof productionComposition)["stackFor"]>;

function background(market: string, subject: string): () => Ctl {
  return () => ({
    market,
    signal: AbortSignal.timeout(readLimitMs),
    correlationHash: subject,
  });
}

/**
 * When the meeting they are in ends, or undefined when they are free, have no calendar here, or it
 * could not be read.
 */
export async function inMeetingNow(input: {
  readonly userId: string;
  readonly market: string;
  readonly subject: string;
  readonly now: number;
}) {
  const stack = productionComposition.stackFor(input.market);
  const ctl = background(input.market, input.subject);
  try {
    if (!(await stack.available("calendar", ctl()))) return undefined;
    const events = await onGoogleAccount({
      userId: input.userId,
      stack,
      ability: "calendar.read",
      ctl,
      execute: (gated, access, callCtl) =>
        gated.calendar.listEvents(
          {
            access,
            calendarId: "primary",
            timeMin: new Date(input.now - 3 * hourMs).toISOString(),
            timeMax: new Date(input.now + hourMs).toISOString(),
            maxResults: 25,
          },
          callCtl
        ),
    });
    return inMeetingUntil(events, input.now);
  } catch (cause) {
    logFailure("busy check", cause);
    return undefined;
  }
}

/** Their own address, from the newest mail they sent, lower case. Undefined if it cannot be read. */
export async function ownAddressOf(input: {
  readonly stack: GatedStack;
  readonly userId: string;
  readonly ctl: () => Ctl;
  /** Their Gmail unless named; their Outlook where that is the mailbox they have (WA13). */
  readonly mailbox?: "google" | "microsoft" | undefined;
  /** A person is waiting on it; left out, background work (OLK5). */
  readonly asked?: boolean | undefined;
}) {
  try {
    const [sent] = await onConnectedAccount({
      userId: input.userId,
      provider: input.mailbox ?? "google",
      stack: input.stack,
      ability: "mail.read",
      ctl: input.ctl,
      asked: () => Promise.resolve(input.asked === true),
      execute: (gated, access, callCtl) =>
        gated.mail.search(
          { access, text: "", folder: "sent", maxResults: 1 },
          callCtl
        ),
    });
    return addressIn(sent?.from);
  } catch (cause) {
    logFailure("own address", cause);
    return undefined;
  }
}
