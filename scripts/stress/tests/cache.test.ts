/**
 * The cold cache's arithmetic (decision LS10): a prompt's blocks chain on everything before them,
 * so two calls share a block only when they share everything up to its end; a cache with a life
 * reads the longest run of live blocks and writes the rest; OpenAI's 30-minute tier is kept alive
 * by each read and its 12-hour tier is not; and a sparser timeline turns warm calls cold.
 */
import { describe, expect, it } from "vitest";
import {
  canonicalPrompt,
  coldCacheLines,
  prefixStability,
  promptBlocks,
  promptCache,
  relativeInputCost,
  replayCache,
  sharedPrefix,
  stretchedTimeline,
} from "../cache";
import type { PromptCall } from "../cache";

const minute = 60_000;
/** A made-up prompt of about `tokens` tokens, the same for the same seed. */
const text = (seed: string, tokens: number) =>
  `${seed}:`
    .repeat(Math.ceil((tokens * 4) / (seed.length + 1)))
    .slice(0, tokens * 4);

const call = (
  prompt: string,
  at: number,
  extra: Partial<PromptCall> = {}
): PromptCall => ({
  person: 0,
  at,
  firstOfTurn: true,
  ...promptBlocks(prompt),
  ...extra,
});

describe("a prompt's blocks", () => {
  it("chain on everything before them, so a change early leaves nothing shared after it", () => {
    const shared = text("tools", 2000);
    const a = call(`${shared}${text("alice", 1000)}`, 0);
    const b = call(`${shared}${text("bob", 1000)}`, 0);
    // 2,000 shared tokens are 15 whole blocks of 128 (1,920 tokens).
    expect(sharedPrefix(a, b)).toBe(1920);
    const early = call(`x${shared}${text("alice", 1000)}`, 0);
    expect(sharedPrefix(a, early)).toBe(0);
  });

  it("puts the tool list first, then the instructions, then the conversation", () => {
    const prompt = canonicalPrompt({
      tools: [{ name: "t" }],
      instructions: "be kind",
      input: [{ role: "user", content: "hi" }],
    });
    expect(prompt.indexOf('"name":"t"')).toBeLessThan(
      prompt.indexOf("be kind")
    );
    expect(prompt.indexOf("be kind")).toBeLessThan(prompt.indexOf("hi"));
  });

  it("shares nothing across two cache keys", () => {
    const prompt = text("same", 3000);
    expect(
      sharedPrefix(
        { blocks: promptBlocks(prompt, "reply").blocks },
        { blocks: promptBlocks(prompt, "coordinator").blocks }
      )
    ).toBe(0);
  });
});

describe("a cache with a life", () => {
  it("reads what is still alive and writes the rest, and nothing under the floor of 1,024 tokens", () => {
    const cache = promptCache({ lifeMs: 30 * minute, refreshOnRead: true });
    const prompt = text("p", 3000);
    expect(cache.take(promptBlocks(prompt), 0)).toEqual({
      cached: 0,
      written: 2944,
    });
    expect(cache.take(promptBlocks(prompt), 10 * minute).cached).toBe(2944);
    // Thirty-one minutes after the last read, nothing is left.
    expect(cache.take(promptBlocks(prompt), 41 * minute).cached).toBe(0);
    expect(cache.take(promptBlocks(text("small", 900)), 0)).toEqual({
      cached: 0,
      written: 0,
    });
  });

  it("keeps OpenAI's 30-minute tier alive by reading it, and runs the 12-hour tier from its write", () => {
    const prompt = text("p", 3000);
    const calls = [0, 25, 50, 75].map((at) => call(prompt, at * minute));
    // Read every 25 minutes, the 30-minute tier never lapses.
    expect(
      replayCache(calls, { lifeMs: 30 * minute, refreshOnRead: true })
        .coldFirstCalls
    ).toBe(1);
    const late = [0, 11 * 60, 13 * 60].map((at) => call(prompt, at * minute));
    expect(
      replayCache(late, { lifeMs: 12 * 60 * minute, refreshOnRead: false })
        .coldFirstCalls
    ).toBe(2);
    expect(
      replayCache(late, { lifeMs: 12 * 60 * minute, refreshOnRead: true })
        .coldFirstCalls
    ).toBe(1);
  });

  it("prices input against no cache at all: writes dearer, reads cheaper", () => {
    const prompt = text("p", 3000);
    const replay = replayCache([call(prompt, 0), call(prompt, minute)], {
      lifeMs: 30 * minute,
      refreshOnRead: true,
    });
    const tier = { write: 1.25, read: 0.05 };
    // One write of 2,944 at 1.25, 56 plain, one read of 2,944 at 0.05, 56 plain, over 6,000.
    expect(
      relativeInputCost(replay, {
        ...tier,
        name: "",
        lifeMs: 0,
        refreshOnRead: true,
      })
    ).toBeCloseTo((2944 * 1.25 + 56 + 2944 * 0.05 + 56) / 6000, 6);
  });
});

describe("the pace a cache is read at", () => {
  it("stretches each person's gaps between turns, keeping a turn's own calls together", () => {
    const prompt = text("p", 3000);
    const calls = [
      call(prompt, 0),
      call(prompt, 2000, { firstOfTurn: false }),
      call(prompt, 60_000),
    ];
    const timeline = stretchedTimeline(calls, 60);
    expect(calls.map(timeline)).toEqual([0, 2000, 3_600_000]);
    // A minute apart, warm at 30 minutes; an hour apart, cold.
    expect(
      replayCache(calls, { lifeMs: 30 * minute, refreshOnRead: true })
        .coldFirstCalls
    ).toBe(1);
    expect(
      replayCache(calls, {
        lifeMs: 30 * minute,
        refreshOnRead: true,
        timeline,
      }).coldFirstCalls
    ).toBe(2);
  });

  it("says how much of a turn's prompt the same person's last turn and another person's share", () => {
    const tools = text("tools", 3000);
    const calls = [
      call(`${tools}${text("a1", 500)}`, 0, { person: 0 }),
      call(`${tools}${text("b1", 500)}`, 1000, { person: 1 }),
      call(`${tools}${text("a1", 500)}${text("a2", 500)}`, 2000, { person: 0 }),
    ];
    const stability = prefixStability(calls);
    expect(stability.firstCalls).toBe(3);
    expect(stability.ownShare).toHaveLength(1);
    expect(stability.ownShare[0]).toBeGreaterThan(0.8);
    expect(stability.othersShare.every((share) => share > 0.7)).toBe(true);
    expect(
      coldCacheLines(calls, { founderGapMinutes: [45] }).join("\n")
    ).toContain("OpenAI 30 min (today)");
  });
});
