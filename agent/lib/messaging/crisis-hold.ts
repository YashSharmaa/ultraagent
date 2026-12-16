/**
 * A crisis pause this process started and could not write down, until it ends or the row lands
 * (decision A2B4). Only ever a time, as the row is, keyed by the conversation and by every account
 * that is the person, so their other chat holds too, as the row would hold it (A2B3, A2V10).
 * Another replica reads the row alone. Its own module, so the crisis path and the proactive path
 * both read it with no cycle between them.
 */
const heldHere = new Map<string, number>();
const heldForAccount = new Map<string, number>();

/** Held here until then, on this chat and on each of these accounts, because the row could not be written. Epoch ms. */
export function holdCrisisHere(
  conversationId: string,
  until: number,
  userIds: readonly string[] = []
) {
  heldHere.set(
    conversationId,
    Math.max(until, heldHere.get(conversationId) ?? 0)
  );
  for (const userId of userIds) {
    heldForAccount.set(
      userId,
      Math.max(until, heldForAccount.get(userId) ?? 0)
    );
  }
}

/**
 * The row landed, and it holds the person on every chat, so the row speaks for it from now on.
 * A hold of theirs this process kept for longer than the row says stays.
 */
export function releaseCrisisHere(
  conversationId: string,
  until: number,
  userIds: readonly string[] = []
) {
  if ((heldHere.get(conversationId) ?? 0) <= until)
    heldHere.delete(conversationId);
  for (const userId of userIds) {
    if ((heldForAccount.get(userId) ?? 0) <= until)
      heldForAccount.delete(userId);
  }
}

/** Whether any account is held here, so a caller only looks up whose chat this is when it matters. */
export function crisisHeldForAnyAccountHere() {
  return heldForAccount.size > 0;
}

function liveUntil(map: Map<string, number>, key: string, now: number) {
  const until = map.get(key);
  if (until === undefined) return undefined;
  if (until <= now) {
    map.delete(key);
    return undefined;
  }
  return until;
}

/**
 * A pause this process holds for this conversation, or for any of these accounts that are the
 * person at it, and could not write down. Epoch ms.
 */
export function crisisHeldHere(
  conversationId: string,
  now = Date.now(),
  userIds: readonly string[] = []
) {
  const all = [
    liveUntil(heldHere, conversationId, now),
    ...userIds.map((userId) => liveUntil(heldForAccount, userId, now)),
  ].filter((until) => until !== undefined);
  return all.length === 0 ? undefined : Math.max(...all);
}
