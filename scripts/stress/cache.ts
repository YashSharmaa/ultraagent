/**
 * The cold cache, measured on the prompts our own server writes (decision LS10). 92% of the
 * founders' model spend started cold (`pnpm ctl economics`, 2026-11-13): no call of the turn read a
 * cached token. Two causes give that number and they need different fixes, so the soak tells them
 * apart:
 *
 * - **Sparse chats.** The prompt was the same as last time, but last time was longer ago than the
 *   vendor keeps a prefix (30 minutes on OpenAI's default tier, 5 minutes or an hour on Anthropic's).
 *   A longer life, or warming, would help.
 * - **An unstable prefix.** Something early in the prompt changes from turn to turn, or from person
 *   to person, so nothing matches however soon the next call comes. Only a stable prefix helps.
 *
 * Each first model call of a turn is cut into the vendor's cacheable blocks (`promptBlocks`: about
 * 128 tokens a block, at about four characters a token, matched only past the first 1,024 tokens,
 * as OpenAI's guide states), each block named by a hash of everything up to its end, so two calls
 * share a block only if they share everything before it. `sharedPrefix` then says how many tokens a
 * call has in common with another, and `replayCache` plays a recorded sequence of calls through a
 * cache with a given life on any timeline, so one soak answers for 5 minutes, 30, an hour, 12 hours
 * and a day, at beta's pace and at the founders'. Hashes and counts only: no prompt is kept, and
 * nothing here is written anywhere.
 */
import { createHash } from "node:crypto";

/** About four characters a token, as the framework's own count assumes (decision XD5). */
const charsPerToken = 4;
/** OpenAI caches in steps of 128 tokens, once a prompt holds 1,024 or more. */
const blockTokens = 128;
const minimumTokens = 1024;

/** One model call, as far as the cache reads it: whose, when, and its prefix's block hashes. */
export interface PromptCall {
  readonly person: number;
  /** When it was sent, in milliseconds, on the run's own clock. */
  readonly at: number;
  /** The first model call of a turn: the one the founders' 92% is about. */
  readonly firstOfTurn: boolean;
  readonly tokens: number;
  /** A hash for each whole block, of everything up to its end. */
  readonly blocks: readonly string[];
  /** The same, with the instructions read before the tool list. */
  readonly blocksInstructionsFirst?: readonly string[] | undefined;
}

/**
 * A request in the order a vendor reads it for its prefix cache: the tool list, the instructions,
 * then the conversation, each written out as it went. OpenAI states only that the cache matches a
 * prompt's start; this order is the context review's (tools before the instructions), so the
 * figures carry that assumption.
 */
export function canonicalPrompt(
  body: {
    readonly tools?: unknown;
    readonly instructions?: unknown;
    readonly input?: unknown;
  },
  /** The other order, instructions first, which the vendor's guide does not rule out. */
  order: "tools first" | "instructions first" = "tools first"
) {
  const tools = JSON.stringify(body.tools ?? []);
  const instructions = JSON.stringify(body.instructions ?? "");
  const input = JSON.stringify(body.input ?? []);
  return (
    order === "tools first"
      ? [tools, instructions, input]
      : [instructions, tools, input]
  ).join("\n");
}

/**
 * A prompt's size in tokens and its block hashes, each over everything before the block's end. The
 * call's prompt cache key seeds the chain: a vendor routes by it, so calls under different keys are
 * taken to share nothing.
 */
export function promptBlocks(prompt: string, cacheKey = "") {
  const tokens = Math.ceil(prompt.length / charsPerToken);
  const blockChars = blockTokens * charsPerToken;
  const whole = Math.floor(prompt.length / blockChars);
  const hash = createHash("sha256");
  hash.update(`${cacheKey}\n`);
  const blocks: string[] = [];
  for (let index = 0; index < whole; index += 1) {
    hash.update(prompt.slice(index * blockChars, (index + 1) * blockChars));
    blocks.push(hash.copy().digest("hex").slice(0, 16));
  }
  return { tokens, blocks };
}

/** The tokens two calls have in common from the start, in whole blocks. */
export function sharedPrefix(
  a: Pick<PromptCall, "blocks">,
  b: Pick<PromptCall, "blocks">
) {
  let same = 0;
  while (
    same < a.blocks.length &&
    same < b.blocks.length &&
    a.blocks[same] === b.blocks[same]
  ) {
    same += 1;
  }
  return same * blockTokens;
}

/** What a cache with this life did with a sequence of calls. */
interface CacheReplay {
  readonly calls: number;
  /** First calls of a turn that read no cached token: the turns the instrument calls cold. */
  readonly coldFirstCalls: number;
  readonly firstCalls: number;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly writtenTokens: number;
}

/**
 * Plays calls through a prefix cache, in the order of their time on `timeline`: a call reads the
 * longest run of blocks from its start that are each still alive, and every block it sent is then
 * written, or read again, at its time. With `refreshOnRead` a read keeps a block alive for another
 * life, as OpenAI's 30-minute tier does; without it a block lives one life from when it was first
 * written, as its 12-hour tier does (the context review's two timers).
 */
export function replayCache(
  calls: readonly PromptCall[],
  options: {
    readonly lifeMs: number;
    readonly refreshOnRead: boolean;
    /** When each call happens on the timeline being asked about. Defaults to its own time. */
    readonly timeline?: ((call: PromptCall) => number) | undefined;
  }
): CacheReplay {
  const timeOf = options.timeline ?? ((call: PromptCall) => call.at);
  const ordered = calls
    .map((call) => ({ call, at: timeOf(call) }))
    .toSorted((a, b) => a.at - b.at);
  const cache = promptCache(options);
  let coldFirstCalls = 0;
  let firstCalls = 0;
  let inputTokens = 0;
  let cachedTokens = 0;
  let writtenTokens = 0;
  for (const { call, at } of ordered) {
    const { cached, written } = cache.take(call, at);
    inputTokens += call.tokens;
    cachedTokens += cached;
    writtenTokens += written;
    if (call.firstOfTurn) {
      firstCalls += 1;
      if (cached === 0) coldFirstCalls += 1;
    }
  }
  return {
    calls: ordered.length,
    coldFirstCalls,
    firstCalls,
    inputTokens,
    cachedTokens,
    writtenTokens,
  };
}

/** What one call read from a cache, and what it wrote to it, in tokens. */
interface CacheTake {
  readonly cached: number;
  readonly written: number;
}

/**
 * A prefix cache with one life, call by call, for a fake vendor to answer from: what a call read
 * from the cache and what it wrote. Below the vendor's floor nothing is read or written.
 */
export function promptCache(options: {
  readonly lifeMs: number;
  readonly refreshOnRead: boolean;
}) {
  // Each block, by its hash: when it stops being alive.
  const aliveUntil = new Map<string, number>();
  return {
    take(call: Pick<PromptCall, "tokens" | "blocks">, at: number): CacheTake {
      if (call.tokens < minimumTokens) return { cached: 0, written: 0 };
      let read = 0;
      while (
        read < call.blocks.length &&
        (aliveUntil.get(call.blocks[read] ?? "") ?? -1) >= at
      ) {
        read += 1;
      }
      let written = 0;
      for (const block of call.blocks) {
        const before = aliveUntil.get(block);
        if (before === undefined || before < at) {
          written += blockTokens;
          aliveUntil.set(block, at + options.lifeMs);
        } else if (options.refreshOnRead) {
          aliveUntil.set(block, Math.max(before, at + options.lifeMs));
        }
      }
      return {
        cached: Math.min(read * blockTokens, call.tokens),
        written: Math.min(written, call.tokens),
      };
    },
  };
}

/** How the first calls of turns share their prompts: with the person's own last turn, and with others'. */
export function prefixStability(calls: readonly PromptCall[]) {
  const firsts = calls
    .filter((call) => call.firstOfTurn)
    .toSorted((a, b) => a.at - b.at);
  const ownShare: number[] = [];
  const othersShare: number[] = [];
  const lastOf = new Map<number, PromptCall>();
  let lastAnyone: PromptCall | undefined;
  for (const call of firsts) {
    const own = lastOf.get(call.person);
    if (own) ownShare.push(sharedPrefix(own, call) / Math.max(1, call.tokens));
    if (lastAnyone && lastAnyone.person !== call.person) {
      othersShare.push(
        sharedPrefix(lastAnyone, call) / Math.max(1, call.tokens)
      );
    }
    lastOf.set(call.person, call);
    lastAnyone = call;
  }
  return { ownShare, othersShare, firstCalls: firsts.length };
}

// The options, read off a soak --------------------------------------------------------------------

/** A cache's life and price, as a vendor sells it: what a write and a read cost against input. */
interface CacheTier {
  readonly name: string;
  readonly lifeMs: number;
  readonly refreshOnRead: boolean;
  /** A written token's price over an input token's. */
  readonly write: number;
  /** A read token's price over an input token's. */
  readonly read: number;
}

const minute = 60_000;

/**
 * The tiers the write-up compares, from each vendor's own pricing as our price tables hold it:
 * OpenAI's 30-minute tier writes at 1.25 times input and reads at 0.05 (GPT-6.1 Terra, the
 * `reply` route's model), its 12-hour tier writes at 2.5 times (the context review, VENDOR) and
 * runs from its write; Anthropic's five-minute life writes at 1.25 and reads at 0.1, its hour at 2.
 */
const cacheTiers: readonly CacheTier[] = [
  {
    name: "OpenAI 30 min (today)",
    lifeMs: 30 * minute,
    refreshOnRead: true,
    write: 1.25,
    read: 0.05,
  },
  {
    name: "OpenAI 12 h",
    lifeMs: 12 * 60 * minute,
    refreshOnRead: false,
    write: 2.5,
    read: 0.05,
  },
  {
    name: "Anthropic 5 min",
    lifeMs: 5 * minute,
    refreshOnRead: true,
    write: 1.25,
    read: 0.1,
  },
  {
    name: "Anthropic 1 h",
    lifeMs: 60 * minute,
    refreshOnRead: true,
    write: 2,
    read: 0.1,
  },
];

/** Input cost of a replay against what the same tokens cost uncached: 1 is no cache at all. */
export function relativeInputCost(replay: CacheReplay, tier: CacheTier) {
  if (replay.inputTokens === 0) return 1;
  const uncached = replay.inputTokens - replay.cachedTokens;
  // A written token is billed at the write price instead of the input price.
  const written = Math.min(replay.writtenTokens, uncached);
  return (
    (uncached -
      written +
      written * tier.write +
      replay.cachedTokens * tier.read) /
    replay.inputTokens
  );
}

/**
 * A timeline that stretches each person's gaps between turns by `factor`, keeping the calls within
 * a turn as close as they ran: the soak's own sequence at a sparser pace.
 */
export function stretchedTimeline(
  calls: readonly PromptCall[],
  factor: number
) {
  const start = Math.min(...calls.map((call) => call.at));
  const turnStart = new Map<PromptCall, number>();
  const lastFirst = new Map<number, number>();
  for (const call of calls.toSorted((a, b) => a.at - b.at)) {
    if (call.firstOfTurn) lastFirst.set(call.person, call.at);
    turnStart.set(call, lastFirst.get(call.person) ?? call.at);
  }
  return (call: PromptCall) => {
    const anchor = turnStart.get(call) ?? call.at;
    return start + factor * (anchor - start) + (call.at - anchor);
  };
}

/** The median of some numbers, or nothing. */
function median(values: readonly number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  if (sorted.length === 0) return undefined;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/** The median gap between one person's turns, in milliseconds. */
function medianTurnGap(calls: readonly PromptCall[]) {
  const gaps: number[] = [];
  const last = new Map<number, number>();
  for (const call of calls
    .filter((each) => each.firstOfTurn)
    .toSorted((a, b) => a.at - b.at)) {
    const before = last.get(call.person);
    if (before !== undefined) gaps.push(call.at - before);
    last.set(call.person, call.at);
  }
  return median(gaps);
}

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

/**
 * The cold-cache write-up's numbers from one soak (decision LS10): how the first calls of turns
 * share their prompt with the person's last turn and with other people's, and for each tier at the
 * soak's own pace and at two people writing every `founderGapMinutes` minutes, the first calls that
 * read nothing and what input cost against no cache at all. Counts and shares only.
 */
export function coldCacheLines(
  calls: readonly PromptCall[],
  options: { readonly founderGapMinutes: readonly number[] }
) {
  if (calls.filter((call) => call.firstOfTurn).length < 2) {
    return ["  too few first calls of a turn to read"];
  }
  const stability = prefixStability(calls);
  const shared = (values: readonly number[]) => {
    const middle = median(values);
    return middle === undefined ? "-" : percent(middle);
  };
  const instructionsFirst = prefixStability(
    calls.map((call) => ({
      ...call,
      blocks: call.blocksInstructionsFirst ?? call.blocks,
    }))
  );
  const gap = medianTurnGap(calls) ?? 0;
  const lines = [
    `  first calls of a turn: ${String(stability.firstCalls)}, median ${String(Math.round(median(calls.filter((call) => call.firstOfTurn).map((call) => call.tokens)) ?? 0))} tokens; a person's median gap between turns ${(gap / 1000).toFixed(0)} s`,
    `  prompt shared with the same person's last turn: median ${shared(stability.ownShare)} of it; with another person's last turn: median ${shared(stability.othersShare)} (the tool list read first)`,
    `  the same with the instructions read first: ${shared(instructionsFirst.ownShare)} and ${shared(instructionsFirst.othersShare)}`,
  ];
  const founders = calls.filter(
    (call) => call.person === 0 || call.person === 1
  );
  for (const tier of cacheTiers) {
    const atPace = replayCache(calls, tier);
    const paced = options.founderGapMinutes.map((minutes) => {
      const factor = gap > 0 ? (minutes * minute) / gap : 1;
      const replay = replayCache(founders, {
        ...tier,
        timeline: stretchedTimeline(founders, factor),
      });
      return `two people every ${String(minutes)} min: ${String(replay.coldFirstCalls)} of ${String(replay.firstCalls)} cold, input at ${percent(relativeInputCost(replay, tier))}`;
    });
    lines.push(
      `  ${tier.name}: at the soak's pace ${String(atPace.coldFirstCalls)} of ${String(atPace.firstCalls)} first calls cold, input at ${percent(relativeInputCost(atPace, tier))} of uncached; ${paced.join("; ")}`
    );
  }
  return lines;
}
