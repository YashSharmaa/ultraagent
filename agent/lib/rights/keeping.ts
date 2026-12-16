/**
 * What may be kept of what someone sends, beyond what a turn needs, read by everything that keeps
 * (decisions RR13 and RR14): nothing at all while their chat is in incognito, and no recording once
 * they said not to keep their voice notes. Light on purpose, since the turn's own path reads it: the
 * rows and nothing else. A read that fails keeps nothing, because it only ever keeps less.
 */
import { db } from "@db";
import { incognitoOpenFor, incognitoWindowOf } from "@db/services/incognito";
import { voiceAudioChoiceInConversation } from "@db/services/privacy-choices";
import { logFailure } from "@agent/lib/messaging/trace";

/**
 * Whether this chat is in incognito now. The inbound turn reads it to keep nothing new in memory
 * (nothing new written to memory; reading and forgetting still work). A read that fails says yes.
 */
export async function incognitoHere(conversationId: string) {
  try {
    const window = await incognitoWindowOf(db, conversationId);
    return window?.endedAt === null;
  } catch (cause) {
    logFailure("incognito read", cause);
    return true;
  }
}

/**
 * A reply still in flight from a turn that ran in incognito goes only while the window is open
 * (F48): once "end incognito" or the lapse has deleted what it kept, a reply arriving after would
 * be kept anew and remember what was asked to go. A read that fails says it ended, so it drops.
 */
export async function incognitoEndedSinceTurn(turn: {
  readonly conversationId: string;
  readonly incognito?: boolean | undefined;
}) {
  if (turn.incognito !== true) return false;
  try {
    const window = await incognitoWindowOf(db, turn.conversationId);
    return window === undefined || window.endedAt !== null;
  } catch (cause) {
    logFailure("incognito read", cause);
    return true;
  }
}

/**
 * Whether any chat of theirs is in incognito now, for what runs on their behalf with no chat of its
 * own: the inbox look files nothing for them meanwhile. A read that fails says yes.
 */
export async function incognitoAnywhere(userId: string) {
  return incognitoOpenFor(db, userId).catch((cause: unknown) => {
    logFailure("incognito read", cause);
    return true;
  });
}

export interface Keeping {
  /** Anything at all: no, in incognito. */
  readonly anything: boolean;
  /** A voice note's or an audio file's sound. */
  readonly recordings: boolean;
}

const keepsNothing: Keeping = { anything: false, recordings: false };

/** What may be kept of what this conversation's person sends, for a code job or anything else. */
export async function whatTheyKeep(conversationId: string): Promise<Keeping> {
  try {
    const [incognito, choice] = await Promise.all([
      incognitoHere(conversationId),
      voiceAudioChoiceInConversation(db, conversationId),
    ]);
    if (incognito) return keepsNothing;
    return { anything: true, recordings: choice !== "drop" };
  } catch (cause) {
    logFailure("keeping choices", cause);
    return keepsNothing;
  }
}
