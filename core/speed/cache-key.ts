/**
 * Cache keys, with the discipline they need (decision SPD3). A key steers a call to the machine that
 * holds its prefix; it is no promise of a hit. The rules, from OpenAI's and Azure's guides read on
 * 2026-11-14 and our own promise:
 *
 * - **One key per cell, route and prefix version**, so every person's call of a route shares the
 *   warm prefix, and a new prompt version starts a new key rather than poisoning the old one. The
 *   version is the digest of the instructions and the tool list together. Not yet wired: no
 *   production key is made with `cacheKeyFor` yet.
 * - **Never a person, a session or a conversation**: a key is sent to the vendor, and one per person
 *   would tie their calls together there. `checkCacheKey` refuses any of those inside a key.
 * - **About 15 calls a minute a key**, past which the vendor spreads calls over machines and they
 *   miss. A busy route splits into shards by a stable hash of its conversation, so one
 *   conversation keeps one machine; the shard is a small index, which names no one.
 */
import { digestOf } from "./prefix";

/** OpenAI's guide: aim for about 15 requests a minute a key; we plan at 12 for headroom. */
const callsPerMinutePerKey = 12;
/** The longest key we send. */
const cacheKeyMaxLength = 64;

export function cacheKeyFor(input: {
  readonly cell: string;
  readonly route: string;
  /** `digestOf` the instructions and the tool list, as `warmablePrefix` reads them. */
  readonly prefixDigest: string;
  readonly shard?: number | undefined;
}) {
  const shard =
    input.shard === undefined || input.shard === 0
      ? ""
      : `-s${String(input.shard)}`;
  return `${input.cell}-${input.prefixDigest.slice(0, 16)}-${input.route}${shard}`;
}

/** How many shards a route needs at its measured pace, at least one. */
export function shardsFor(callsPerMinute: number) {
  if (!Number.isFinite(callsPerMinute) || callsPerMinute <= 0) return 1;
  return Math.max(1, Math.ceil(callsPerMinute / callsPerMinutePerKey));
}

/** A conversation's shard: the same every call, and a small index that names no one. */
export function shardOf(conversationRef: string, shards: number) {
  if (shards <= 1) return 0;
  return Number.parseInt(digestOf(conversationRef).slice(-8), 16) % shards;
}

export type CacheKeyProblem =
  | "too_long"
  | "not_plain"
  | "names_someone"
  | "empty";

/**
 * What is wrong with a key, if anything: too long, characters beyond letters, digits, dot, colon,
 * dash and underscore, or any of the identifiers it must never carry (a person's ref, a session id,
 * a conversation id, a phone number) found inside it.
 */
export function checkCacheKey(
  key: string,
  never: readonly string[]
): readonly CacheKeyProblem[] {
  const problems: CacheKeyProblem[] = [];
  if (key.length === 0) problems.push("empty");
  if (key.length > cacheKeyMaxLength) problems.push("too_long");
  if (!/^[\w.:-]*$/u.test(key)) problems.push("not_plain");
  if (never.some((value) => value.length >= 4 && key.includes(value))) {
    problems.push("names_someone");
  }
  return problems;
}
