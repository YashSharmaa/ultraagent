/**
 * What the model is told when an app's call is refused, by its code alone: fixed words, never the
 * service's (moved from `agent/tools/apps.ts` so the app tools and an Outlook the connection
 * service holds say the same, OLK8). Written to move into the prompt registry unchanged.
 */
import { appErrorCodes } from "@core/ports/apps";
import type { Ctl } from "@core/ports/common";
import { logFailure } from "@agent/lib/messaging/trace";
import { turnPrompts } from "@agent/lib/registry/turn";

/** What the model is told about a refusal, by its code alone: fixed words, never the service's. */
export function refusalNote(code: string, name: string, change: boolean) {
  switch (code) {
    case appErrorCodes.retentionUnproven:
      return `${name} can't be reached safely right now, so nothing was run. Tell them in one line, and that you'll be able to try again later.`;
    // Found after the call, so a change may have gone through (the adapter has stopped the rest).
    case appErrorCodes.retentionBreach:
      return change
        ? `${name} can't be reached safely right now. That change may or may not have gone through: tell them in one line to check in ${name}. Do not run it again.`
        : `${name} can't be reached safely right now, so nothing came back. Tell them in one line.`;
    case appErrorCodes.notRead:
      return "That action is not a plain read, so nothing was run. Use app-do, which asks them first.";
    case appErrorCodes.schemaChanged:
      return "That action changed at the app since it was listed, so nothing was run. Find it again with app-find.";
    case appErrorCodes.reconnect:
      return `Their ${name} sign-in no longer works, so nothing was run. Offer to connect it again with app-connect.`;
    // A staged file came back: the call ran, and nothing of the file is handed over.
    case appErrorCodes.fileRefused:
      return change
        ? `That change ran in ${name}, but what came back carried a file, which is not handed over. Tell them in one line to check it in ${name}.`
        : `What came back from ${name} carried a file, which is not handed over. Tell them in one line.`;
    // A file in or out, refused before anything was sent: nothing ran (OLK10, OLK15).
    case appErrorCodes.fileWithheld:
      return `That would move a file, which can't go through ${name} here, so nothing was run. Tell them in one line.`;
    case appErrorCodes.appFailed:
      return `${name} said that failed${change ? ", so nothing should have changed" : ""}. Tell them in one line.`;
    case appErrorCodes.policyRefused:
      return `That was refused before it reached ${name}, so nothing was run. Tell them in one line.`;
    case appErrorCodes.rate:
      return `${name} is busy right now, so nothing was run. Tell them in one line, and try again in a minute if they want.`;
    // A change sent with no answer, or an answer that said neither done nor failed (LAH2).
    case appErrorCodes.unavailable:
      return change
        ? `${name} gave no clear answer, so it may or may not have gone through. Tell them in one line to check in ${name} before trying again. Do not run it again yourself.`
        : `${name} did not answer, so nothing came back. Tell them in one line.`;
    default:
      return `That could not be run in ${name}, so nothing was done. Tell them in one line.`;
  }
}

/**
 * The registry's line for an answer past the read cap (`apps.too_large`, RLY9, RLY51): the call
 * ran and was billed, and nothing of what came back is handed over. A read says it was too much
 * to read at once and to ask for less; a change says it may have gone through and not to run it
 * again, since a send or a create whose answer was too large did reach the app. Read from the
 * turn's view of the registry by the call's own control; where the registry cannot be read, the
 * line for an app that did not answer, which promises the same two things.
 */
export async function tooLargeNote(ctl: Ctl, name: string, change: boolean) {
  try {
    const prompts = await turnPrompts({
      turnKey: ctl.trace?.turnKey,
      market: ctl.market,
      population: ctl.trace?.population,
    });
    return prompts.text(
      change ? "note/apps.too-large-change" : "note/apps.too-large"
    ).text;
  } catch (cause) {
    logFailure("too large note", cause);
    return refusalNote(appErrorCodes.unavailable, name, change);
  }
}

/**
 * The fixed lines for an Outlook the app-connection service holds (OLK8), by what refused it: each
 * says nothing was done, or that a change may have gone through, and names no service. Used by
 * `onConnectedAccount` (`agent/lib/google-workspace/client.ts`); a code not here falls back to
 * `refusalNote` with the app's name. Written to move into the prompt registry unchanged.
 */
export const heldOutlookWords = {
  /** Outlook answered that this account does not allow it (a 403): connecting again won't help. */
  forbidden:
    "Their Outlook account doesn't allow this through its connection here, so nothing was read or done. Tell them in one line; connecting it again won't change that.",
  /**
   * Not served here now: our own Outlook sign-in came back, or Outlook through this connection is
   * switched off here. Connecting again says which, so the line promises neither.
   */
  notOffered:
    'Their Outlook connection can\'t be used here now, so nothing was read or done. Tell them in one line, and if they want Outlook here, call connect-account for "microsoft", which says whether it can be connected here.',
  /** The relay is paused: refused, rate-limited or not answering. Reads only. */
  paused:
    "Outlook can't be reached right now, so nothing came back. Tell them in one line that it should work again later.",
  /** A change that was sent and got no answer. */
  unanswered:
    "Outlook did not answer, so that change may or may not have gone through. Tell them in one line to check in Outlook before asking again. Do not run it again yourself.",
  /**
   * A change that was sent and answered with something that is not handed over (a file in the
   * answer): it may have gone through, so it is never said as a file not sent, and never run again.
   */
  answerUnread:
    "Outlook's answer to that change can't be read here, so it may or may not have gone through. Tell them in one line to check in Outlook before asking again. Do not run it again yourself.",
  /** A file in or out, refused before anything went: the mail or the read waits on them. */
  file: "Files can't go through this Outlook connection yet. Tell them in one line: send it without the file, or share the file here in the chat.",
  /** One change over too many messages. */
  tooMany:
    "One change here can carry up to 20 messages, so nothing was changed. Offer to do it 20 at a time.",
  /** The month's allowance, ours or the plan's. */
  month:
    "That is this month's limit for reading and changing Outlook through this connection, so nothing was done. Tell them in one line.",
  /** Anywhere above the founders' testing. */
  notHere:
    "Outlook through this connection isn't available here yet, so nothing was read or done. Tell them in one line.",
} as const;

/** Codes that mean the relay is paused, not that their connection broke (OLK8). */
const pausedCodes: ReadonlySet<string> = new Set([
  appErrorCodes.proxyRefused,
  appErrorCodes.rate,
  appErrorCodes.retentionBreach,
  appErrorCodes.sessionMismatch,
  appErrorCodes.routeRefused,
  appErrorCodes.policyRefused,
  appErrorCodes.ownerMismatch,
  appErrorCodes.badRequest,
]);

/**
 * The line for a refused Outlook call the connection service holds, by its code (OLK8). A file
 * refused before anything went is the file line; a file in what came back is a call that ran, so
 * a change may have gone through and a read handed nothing over (OLK15).
 */
export function heldOutlookNote(code: string, change: boolean): string {
  if (code === appErrorCodes.notOffered) return heldOutlookWords.notOffered;
  if (code === appErrorCodes.fileWithheld) return heldOutlookWords.file;
  if (code === appErrorCodes.fileRefused) {
    return change
      ? heldOutlookWords.answerUnread
      : refusalNote(code, "Outlook", false);
  }
  if (code === appErrorCodes.tooMany) return heldOutlookWords.tooMany;
  if (code === appErrorCodes.retentionUnproven) return heldOutlookWords.notHere;
  if (code === appErrorCodes.planLimit || code === appErrorCodes.spendCeiling) {
    return heldOutlookWords.month;
  }
  // A change sent and not answered, or stopped by a check on its answer: it may have gone through.
  if (
    code === appErrorCodes.unavailable ||
    code === appErrorCodes.policyRefused
  ) {
    return change ? heldOutlookWords.unanswered : heldOutlookWords.paused;
  }
  if (pausedCodes.has(code) && !change) return heldOutlookWords.paused;
  return refusalNote(code, "Outlook", change);
}
