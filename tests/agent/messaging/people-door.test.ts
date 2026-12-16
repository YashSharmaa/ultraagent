/**
 * People messaging's door steps never run in a group chat (plan 4, PX2, PX7): "my handle is ...",
 * "who am I connected to" and a reply routed back to its sender are a person's own, in their own
 * chat. This reads `agent/lib/messaging/inbound.ts`, where the steps are wired beside
 * `passCircleWords`: every call of either step sits behind the same guard the circle words have,
 * `wordsOnly`, which holds the room's `inGroup` and, since EMC9, a mail's `byMail`, so a mail they
 * wrote to their agent address never answers a relayed line either. `passPeopleReply` is the relay
 * builder's (`agent/lib/circles/reply.ts`), wired here by the receiving builder after the people
 * words.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync("agent/lib/messaging/inbound.ts", "utf8");

/** Every call of a step, with the code just before it. */
function callsOf(step: string) {
  return [...source.matchAll(new RegExp(`\\b${step}\\(`, "gu"))].map((match) =>
    source.slice(Math.max(0, match.index - 60), match.index)
  );
}

/** The guard the steps sit behind. */
const guard = /wordsOnly\s*\?\s*undefined\s*:\s*await\s*$/u;

describe("people messaging at the door", () => {
  it("holds the room's guard, and a mail's, in the one guard the steps sit behind", () => {
    expect(source.match(/const wordsOnly = [^;]+;/gu)).toEqual([
      "const wordsOnly = inGroup || byMail;",
    ]);
    expect(source).toMatch(/const inGroup = input\.inGroup === true;/u);
    expect(source).toMatch(/const byMail = input\.byMail === true;/u);
  });

  it("wires the people words, and only behind the group guard", () => {
    const calls = callsOf("passPeopleWords");
    expect(calls).toHaveLength(1);
    for (const before of calls) {
      expect(before).toMatch(guard);
    }
  });

  it("wires a reply routed back to its sender, behind the same guard", () => {
    const calls = callsOf("passPeopleReply");
    expect(calls).toHaveLength(1);
    for (const before of calls) {
      expect(before).toMatch(guard);
    }
  });

  it("runs the people words after the circle words, as the plan wires them", () => {
    expect(source.indexOf("passPeopleWords(step)")).toBeGreaterThan(
      source.indexOf("passCircleWords(step)")
    );
  });
});
