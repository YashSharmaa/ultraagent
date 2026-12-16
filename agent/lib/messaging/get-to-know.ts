/**
 * The chat's get-to-know asks (the founder, 2026-11-26; decision SMS7): the sign-up page asks only a
 * mobile number now, so once someone new is in, the agent asks their name where nothing gives one,
 * and later, once, their email, in its own words and accepting a skip. Each is a note on one turn's
 * context, from the prompt registry (`system/get-to-know.name`, `system/get-to-know.email`); no line
 * of ours rides the reply. A note is marked asked as it is handed over, by one atomic write, so of
 * two turns at once only one carries it, and it never comes back. Never in a group, a crisis,
 * incognito or before their age is known, and never for anyone already in before this release
 * (`getToKnowFrom`, set at the door). What they answer is kept by the model's own
 * `personal_info__update`, after which the agent's own email address can be made from the name, as
 * it waits for one today (AMH13).
 */
import { getToKnow } from "@config/settings";
import { db } from "@db";
import { getToKnowOf, markAsked } from "@db/services/portal";
import { readUserProfile } from "@db/services/user-profile";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { turnPrompts } from "../registry/turn";
import { logFailure, traceMetric } from "./trace";

export interface GetToKnowTurn {
  readonly channel: string;
  readonly externalId: string;
  readonly userId: string;
  readonly market: string;
  readonly turnKey: string;
  /** A room the agent is in: never there. */
  readonly inGroup: boolean;
  /** A crisis turn, held or referred: never then. */
  readonly crisis: boolean;
  /** Their age is not known yet, so the persona is off: never then. */
  readonly withoutPersona: boolean;
  /** Their chat is in incognito, where nothing new is kept: never then. */
  readonly incognito: boolean;
  /** Epoch ms. */
  readonly now: number;
}

/** Which ask is due on this turn, if any: pure over what is held. */
export function askDue(input: {
  readonly from: Date;
  readonly knowsName: boolean;
  readonly hasEmail: boolean;
  readonly nameAskedAt: Date | null;
  readonly emailAskedAt: Date | null;
  readonly now: number;
  readonly emailAfterMs: number;
}): "name" | "email" | undefined {
  if (!input.knowsName && input.nameAskedAt === null) return "name";
  if (input.hasEmail || input.emailAskedAt !== null) return undefined;
  const since = input.nameAskedAt ?? input.from;
  return input.now - since.getTime() >= input.emailAfterMs
    ? "email"
    : undefined;
}

/**
 * This turn's note, where an ask is due and this turn won it. Undefined on every other turn. Never
 * throws: a step that fails gives no note, and a later turn may ask.
 */
export async function getToKnowNote(turn: GetToKnowTurn) {
  if (turn.inGroup || turn.crisis || turn.withoutPersona || turn.incognito) {
    return undefined;
  }
  try {
    const standing = await getToKnowOf(db, turn.channel, turn.externalId);
    if (standing === undefined) return undefined;
    // Both asks spent, or the name known and the email asked: nothing is ever due again, so every
    // later turn stops at one read.
    if (
      standing.emailAskedAt !== null &&
      (standing.nameAskedAt !== null || standing.callName !== null)
    ) {
      return undefined;
    }
    const profile = await readUserProfile(
      accessScopeForUser(`better-auth:${turn.userId}`)
    );
    const due = askDue({
      from: standing.from,
      knowsName: standing.callName !== null || profile.firstName !== null,
      hasEmail: profile.email !== null,
      nameAskedAt: standing.nameAskedAt,
      emailAskedAt: standing.emailAskedAt,
      now: turn.now,
      emailAfterMs: getToKnow.emailAfterMinutes * 60_000,
    });
    if (due === undefined) return undefined;
    const won = await markAsked(db, {
      channel: turn.channel,
      externalId: turn.externalId,
      what: due,
      now: new Date(turn.now),
    });
    if (!won) return undefined;
    traceMetric("get_to_know.asked", 1, { market: turn.market, kind: due });
    const prompts = await turnPrompts({
      turnKey: turn.turnKey,
      market: turn.market,
    });
    // The registry's own words, handed to the turn as registered text (the merge, PRG297).
    return prompts.text(
      due === "name" ? "system/get-to-know.name" : "system/get-to-know.email"
    );
  } catch (cause) {
    logFailure("get to know", cause);
    return undefined;
  }
}
