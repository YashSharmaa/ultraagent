/**
 * The stable beginning's guard (SPD2), the cache breakers it flags, and the prefix a warmer may
 * send (SPD4): our own parts only, shared by two or more people, above the floor.
 */
import { describe, expect, it } from "vitest";
import {
  digestOf,
  findCacheBreakers,
  guardStablePrefix,
  sharedPrefix,
  warmablePrefix,
} from "../prefix";
import type { PromptPart } from "../prefix";

const tools: PromptPart = {
  kind: "tools",
  text: "tool: search(query)\n".repeat(300),
};
const instructions: PromptPart = {
  kind: "instructions",
  text: "Be brief and warm. Answer like a person.\n".repeat(200),
};
const say = (text: string): PromptPart => ({ kind: "message", text });

describe("the stable beginning (SPD2)", () => {
  it("holds when two people's calls share every one of our parts, before their messages", () => {
    const reading = guardStablePrefix(
      [tools, instructions, say("hi, it's Ana")],
      [tools, instructions, say("hello from Ben")]
    );
    expect(reading).toEqual({
      stable: true,
      sharedTokens: Math.ceil(
        (tools.text.length + instructions.text.length) / 4
      ),
    });
  });

  it("names the part and the character where a per-call value broke it, never the words", () => {
    const stamped = (time: string): PromptPart => ({
      kind: "instructions",
      text: `${instructions.text}Now: ${time}\n`,
    });
    const reading = guardStablePrefix(
      [tools, stamped("10:02"), say("hi")],
      [tools, stamped("10:07"), say("hi")]
    );
    expect(reading).toMatchObject({
      stable: false,
      reason: "own_parts_differ",
      divergence: {
        partIndex: 1,
        partKind: "instructions",
        offset: instructions.text.length + "Now: 10:0".length,
      },
    });
    expect(JSON.stringify(reading)).not.toContain("10:0");
  });

  it("fails when a message comes before our own parts", () => {
    const reading = guardStablePrefix(
      [tools, say("hi"), instructions],
      [tools, say("hi"), instructions]
    );
    expect(reading).toMatchObject({
      stable: false,
      reason: "message_before_own_parts",
    });
  });

  it("measures a shared prefix inside a part", () => {
    const divergence = sharedPrefix(
      [{ kind: "instructions", text: "abcdef" }],
      [{ kind: "instructions", text: "abcxyz" }]
    );
    expect(divergence).toMatchObject({
      sharedChars: 3,
      partIndex: 0,
      offset: 3,
    });
  });
});

describe("cache breakers", () => {
  it("flags times, dates, ids and long numbers in our parts, and reads no message", () => {
    const found = findCacheBreakers([
      {
        kind: "instructions",
        text: "Today is 2026-11-14T09:30. Trace 0b0f3e6c-2a6e-4d56-9a8e-1f0e4c1d2b3a. At 18:45 call 4155550123.",
      },
      say("my number is 4155550199 and it is 10:00"),
    ]);
    expect(found.map(({ pattern }) => pattern)).toEqual([
      "timestamp",
      "uuid",
      "clock_time",
      "long_number",
    ]);
    expect(found.every(({ partIndex }) => partIndex === 0)).toBe(true);
  });

  it("finds nothing in plain instructions", () => {
    expect(findCacheBreakers([tools, instructions])).toEqual([]);
  });
});

describe("the warmable prefix (SPD4)", () => {
  const ana = { person: "a", parts: [tools, instructions, say("Ana's words")] };
  const ben = { person: "b", parts: [tools, instructions, say("Ben's words")] };

  it("is our own parts that two people share, and no message", () => {
    const reading = warmablePrefix([ana, ben], 1024);
    expect(reading.warmable).toBe(true);
    if (!reading.warmable) return;
    expect(reading.prefix.parts).toEqual([tools, instructions]);
    expect(reading.prefix.parts.some(({ kind }) => kind === "message")).toBe(
      false
    );
    expect(reading.prefix.digest).toMatch(/^[\da-f]{16}$/u);
  });

  it("is refused on one person's calls alone, however many", () => {
    expect(warmablePrefix([ana, { ...ana }], 1024)).toEqual({
      warmable: false,
      reason: "too_few_people",
    });
  });

  it("is refused below the vendor's cache floor", () => {
    const small = { kind: "instructions" as const, text: "Be brief." };
    expect(
      warmablePrefix(
        [
          { person: "a", parts: [small, say("x")] },
          { person: "b", parts: [small, say("y")] },
        ],
        1024
      )
    ).toEqual({ warmable: false, reason: "below_cache_floor" });
  });

  it("stops at the first part the people do not share", () => {
    const personal = {
      kind: "instructions" as const,
      text: "Ana lives in Pune.",
    };
    const reading = warmablePrefix(
      [
        { person: "a", parts: [tools, instructions, personal, say("x")] },
        {
          person: "b",
          parts: [
            tools,
            instructions,
            { ...personal, text: "Ben lives in Goa." },
            say("y"),
          ],
        },
      ],
      1024
    );
    expect(reading.warmable && reading.prefix.parts.length).toBe(2);
  });

  it("is refused when a per-call value sits inside it", () => {
    const stamped = {
      kind: "instructions" as const,
      text: `${instructions.text}Date 2026-11-14`,
    };
    expect(
      warmablePrefix(
        [
          { person: "a", parts: [tools, stamped, say("x")] },
          { person: "b", parts: [tools, stamped, say("y")] },
        ],
        1024
      )
    ).toEqual({ warmable: false, reason: "breaker_inside" });
  });

  it("gives the same digest for the same prefix and another for any change", () => {
    expect(digestOf("abc")).toBe(digestOf("abc"));
    expect(digestOf("abc")).not.toBe(digestOf("abd"));
  });
});
