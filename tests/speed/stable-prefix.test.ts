/**
 * The guard on our own prompt beginning (decision SPD2): the
 * instructions every chat starts with are the same, byte for byte, for any two people, and hold no
 * value that changes call to call, so a vendor's cache can serve one person's call from another's.
 * A per-person or per-market part goes in as a later `user` message, after this beginning.
 */
import type * as EveInstructions from "eve/instructions";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  dynamicContextFor,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";

vi.mock("eve/instructions", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveInstructions>())
);

import executionSafety from "@agent/instructions/10-execution-safety";
import roleInstructions from "@agent/instructions/20-role";
import workerCoordination from "@agent/instructions/25-worker-coordination";
import messageStyle from "@agent/instructions/30-message-style";
import {
  findCacheBreakers,
  guardStablePrefix,
  warmablePrefix,
} from "@core/speed/prefix";
import type { PromptPart } from "@core/speed/prefix";

const sharedModules = [
  executionSafety,
  roleInstructions,
  workerCoordination,
  messageStyle,
];

function contextFor(person: string, session: string, authenticator: string) {
  return dynamicContextFor({
    auth: {
      current: {
        attributes: {},
        authenticator,
        principalId: person,
        principalType: "user",
      },
      initiator: null,
    },
    channel: { kind: "channel:imessage", metadata: {} },
    sessionId: session,
  });
}

async function beginningFor(
  person: string,
  session: string,
  authenticator: string,
  words: string
): Promise<PromptPart[]> {
  const rendered = await Promise.all(
    sharedModules.map((instructions) =>
      evaluateDynamic(instructions, contextFor(person, session, authenticator))
    )
  );
  // eve's brand is the instructions' own string at run time (registry batch 7b, PRG230).
  const parts: PromptPart[] = rendered.flatMap((one) => {
    const text = z.string().parse(one?.content ?? "");
    return text === "" ? [] : [{ kind: "instructions" as const, text }];
  });
  return [...parts, { kind: "message", text: words }];
}

describe("our own prompt beginning is the same for everyone (SPD2)", () => {
  it.each(["messaging", "scheduled-worker", "scheduled-result"])(
    "holds for two people in %s mode, and carries no per-call value",
    async (mode) => {
      const ana = await beginningFor("user-ana", "session-a", mode, "hi");
      const ben = await beginningFor("user-ben", "session-b", mode, "hello");
      expect(ana.length).toBeGreaterThan(1);
      expect(guardStablePrefix(ana, ben)).toMatchObject({ stable: true });
      expect(findCacheBreakers(ana)).toEqual([]);
    }
  );

  it("is a beginning a warmer may send: shared by two people, holding none of their words", async () => {
    const reading = warmablePrefix(
      [
        {
          person: "user-ana",
          parts: await beginningFor(
            "user-ana",
            "session-a",
            "messaging",
            "Ana's words"
          ),
        },
        {
          person: "user-ben",
          parts: await beginningFor(
            "user-ben",
            "session-b",
            "messaging",
            "Ben's words"
          ),
        },
      ],
      // The instructions alone sit near OpenAI's 1,024-token floor; the tool list comes before them
      // on the wire, so the floor is checked on the call, not here.
      0
    );
    expect(reading.warmable).toBe(true);
    if (!reading.warmable) return;
    const text = reading.prefix.parts.map(({ text: part }) => part).join("\n");
    expect(text).not.toContain("Ana's words");
    expect(text).not.toContain("user-ana");
    expect(text).not.toContain("session-a");
  });
});
