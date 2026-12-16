/**
 * How many times a made thing of one kind in one chat was sent back for a design fix, so the
 * third failure gets an honest message instead of a fourth try (decision DLT7). In this process
 * only: on another replica a file starts its rounds afresh, which means more tries, never fewer
 * checks. Bounded, and every entry lapses after `designVerify.roundsMinutes`.
 */
import { designVerify } from "@config/settings";

const rounds = new Map<string, { rounds: number; at: number }>();
const most = 2000;

function lapsed(at: number, now: number) {
  return now - at > designVerify.roundsMinutes * 60_000;
}

export function fixRoundsSoFar(key: string, now = Date.now()) {
  const held = rounds.get(key);
  return !held || lapsed(held.at, now) ? 0 : held.rounds;
}

export function noteFixRound(key: string, round: number, now = Date.now()) {
  if (rounds.size >= most) {
    for (const [old, held] of rounds) {
      if (lapsed(held.at, now)) rounds.delete(old);
    }
    if (rounds.size >= most) rounds.clear();
  }
  rounds.set(key, { rounds: round, at: now });
}

export function clearFixRounds(key: string) {
  rounds.delete(key);
}
