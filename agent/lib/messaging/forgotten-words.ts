/**
 * What this turn has just been told to forget, so that the reply it goes on to write does not
 * say it, and so nothing it stores holds it. It stays in this process and only for the turn: a
 * reply on another replica after a crash is not covered, and that is a stated limit.
 *
 * And what this person was told to forget, by when (OH12), for a line of code's that a turn in
 * flight had already begun before the forget came, such as a reminder's confirmation written in
 * their language: a forget in their other chat can land while it waits, and the line then goes
 * without those words. The same limits: this process, and a few minutes.
 */
import { withoutTerms } from "@core/memory/edits";

const forgottenByTurn = new Map<string, readonly string[]>();
const limit = 200;

/** A line begun this long before it goes is not one a turn in flight is still writing. */
const inFlightMs = 10 * 60_000;

const forgottenByPerson = new Map<
  string,
  readonly { readonly at: number; readonly terms: readonly string[] }[]
>();

export function noteForgottenWords(
  turnKey: string,
  terms: readonly string[],
  workspaceId?: string
) {
  forgottenByTurn.set(turnKey, [
    ...(forgottenByTurn.get(turnKey) ?? []),
    ...terms,
  ]);
  const oldest = forgottenByTurn.keys().next().value;
  if (forgottenByTurn.size > limit && oldest !== undefined) {
    forgottenByTurn.delete(oldest);
  }
  if (workspaceId === undefined) return;
  const now = Date.now();
  const before = forgottenByPerson.get(workspaceId) ?? [];
  // Taken out and put back, so the newest is last and the oldest goes first past the limit.
  forgottenByPerson.delete(workspaceId);
  forgottenByPerson.set(workspaceId, [
    ...before.filter(({ at }) => now - at < inFlightMs),
    { at: now, terms },
  ]);
  const first = forgottenByPerson.keys().next().value;
  if (forgottenByPerson.size > limit && first !== undefined) {
    forgottenByPerson.delete(first);
  }
}

/** A reply that repeats it says "that" instead, which still reads. */
export function withoutForgottenWords(turnKey: string, text: string) {
  const terms = forgottenByTurn.get(turnKey);
  return terms ? withoutTerms(text, terms, "that") : text;
}

/** A line of code's begun at `since`, without whatever they were told to forget after that. */
export function withoutWordsForgottenSince(
  workspaceId: string,
  since: number,
  text: string
) {
  const terms = (forgottenByPerson.get(workspaceId) ?? [])
    .filter(({ at }) => at >= since)
    .flatMap((each) => each.terms);
  return terms.length === 0 ? text : withoutTerms(text, terms, "that");
}

export function clearForgottenWords(turnKey: string) {
  forgottenByTurn.delete(turnKey);
}
