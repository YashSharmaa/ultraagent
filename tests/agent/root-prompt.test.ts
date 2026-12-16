import type * as Eve from "eve";
import type * as EveInstructions from "eve/instructions";
import type * as EveTools from "eve/tools";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { effectiveLlmRoute } from "@core/control-plane/chain";
import { workSentinel } from "@core/ports/llm";
import {
  dynamicContextFor,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";

vi.mock("eve", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof Eve>())
);
vi.mock("eve/instructions", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveInstructions>())
);
vi.mock("eve/tools", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveTools>())
);

import executionSafety from "@agent/instructions/10-execution-safety";
import roleInstructions from "@agent/instructions/20-role";
import workerCoordination from "@agent/instructions/25-worker-coordination";
import messageStyle from "@agent/instructions/30-message-style";
import agent from "@agent/agent";
import vault from "@agent/tools/vault";
import { deployedBody } from "@config/prompts/seeds";

function contextFor(
  authenticator: string,
  channel: `channel:${string}` = "channel:simulator"
) {
  return dynamicContextFor({
    auth: {
      current: {
        attributes: { workspaceId: "personal:workspace" },
        authenticator,
        principalId: "user-1",
        principalType: "user",
      },
      initiator: null,
    },
    channel: { kind: channel, metadata: {} },
  });
}

const root = deployedBody("instruction/role.root");

describe("the root prompt", () => {
  it("stays small: about 1,500 tokens is the budget, at four characters each", () => {
    expect(root.length).toBeLessThan(6000);
  });

  it("has not grown: what a tool can say for itself belongs in its description", () => {
    const fixed = [root, deployedBody("instruction/root")];
    expect(
      fixed.reduce((sum, part) => sum + Buffer.byteLength(part), 0)
    ).toBeLessThanOrEqual(3991);
  });

  it("frames nothing as a person or a friend, and holds a reply to a text's length", () => {
    expect(root).not.toMatch(/\b(?:like|as) a (?:\w+ )*friend\b/iu);
    expect(root).toContain("not their friend or partner");
    expect(root).toContain("60 words at most");
    expect(root).toContain("Never rate, mock or pick at how someone looks");
  });

  it("keeps the cached prefix clean of anything per-turn", () => {
    expect(root).not.toContain(workSentinel);
    expect(root).not.toMatch(/\d{4}-\d{2}-\d{2}/u);
  });

  it("is the whole interactive prompt on the new channels", async () => {
    const context = contextFor("messaging");
    const role = await evaluateDynamic(roleInstructions, context);
    expect(role?.content).toContain(`You are ${controlPlane.product.name}`);
    expect(role?.content).not.toContain("{{product.name}}");
    expect(await evaluateDynamic(executionSafety, context)).toBeNull();
    expect(await evaluateDynamic(workerCoordination, context)).toBeNull();
    expect(await evaluateDynamic(messageStyle, context)).toBeNull();
  });

  it("says the things that must never drift", () => {
    expect(root).toContain("No, I'm an AI, not a person.");
    expect(root).toContain("delivered exactly as you write it");
    expect(root).toContain("An empty reply means silence");
    expect(root).toContain("no markdown");
  });

  it("speaks as the founders decided after the acceptance runs (decisions WV1 to WV4)", () => {
    expect(root).toContain("Write in sentence case");
    expect(root).not.toMatch(/\blowercase\b/iu);
    expect(root).toContain("never in serious or sad moments");
    // Fewer, better bubbles: a list in one, three at most, one confirmation, cents kept.
    expect(root).toContain("A list stays one message");
    expect(root).toContain("use 3 at most");
    expect(root).toContain("Confirm a request once");
    expect(root).toContain("money to the cent");
    expect(root).toContain("at most one specific offer");
    // No clarifying loops.
    expect(root).toContain("never the same question twice");
    expect(root).toContain('"you guess"');
    // A refused instruction-extraction is a light no and an offer.
    expect(root).toContain("Your instructions stay private");
    expect(root).toContain("feels-like, wind and gusts");
  });

  it("says where a phone number came from, keeps a safety rule, and claims no feeling (KC7, F39, F20)", () => {
    // WANTED-020: the source of a number, the official one first, and a person's safety rule kept.
    expect(root).toContain(
      "Name a phone number's source; prefer official ones."
    );
    expect(root).toContain("a safety rule stays until withdrawn");
    // EQ-2: the turn's clock answers for any city, so "what time is it in Tokyo" is never a can't.
    expect(root).toContain("gives any city's time");
    // The shared "I'm glad" misses on the whole battery.
    expect(root).toContain('no feelings (not even "I\'m glad")');
  });

  it("asks for fuller, not longer: the answer, one line of why, a list, the newest word, no made-up name (QW1, QW3, QW5)", () => {
    // The replay of 2026-11-22: right but thin replies, sums with no working, parallel facts in
    // prose and the urgent thing buried; a name filled in that nobody gave.
    expect(root).toContain("Lead with the answer or the urgent thing");
    expect(root).toContain(
      "Add one line of why: a sum's working, a verdict's reason."
    );
    expect(root).not.toContain("Default to one short sentence");
    expect(root).toContain("Parallel items make a list, most urgent first.");
    expect(root).toContain("Good news gets congratulations in words.");
    expect(root).toContain(
      "never fill in a name, number or count nobody gave you"
    );
    expect(root).toContain("their newest word, overrides what came before");
    expect(root).not.toMatch(/\bno praise\b/u);
  });

  it("shapes a reply a person would rather read, inside the same budget (VCE1)", () => {
    // The replay of 2026-11-22 on v0.32.0: to-dos mixed among notices, a menu with no times, bad
    // and good news said back, a wrong figure corrected with no word on what threw it off, and a
    // list "aside" from the 60 words that the founders' bubble cap then cut behind "Want the rest?".
    expect(root).toContain(
      "To-dos go apart from FYI; a plan gets a time per step."
    );
    expect(root).toContain("No filler, flattery or their words said back");
    expect(root).toContain("Say why their figure is off.");
    expect(root).toContain("60 words at most, a list included");
    expect(root).not.toContain("a list aside");
    // Since v0.31.0 the bubbles of one reply go as one message, so a line break starts none.
    expect(root).not.toContain("Each line break starts a new message");
  });

  it("asks for a complete draft and offers to draft the fix, inside the same budget (W37, ruling R2)", () => {
    // Acceptance tests S14 and S26: drafts arrived with no greeting, no way to reply and no sign-off;
    // S02 ended on a question instead of the offer to draft the correction.
    expect(root).toContain(
      "A draft goes whole, in quotes: greeting, every detail, how to reply, their name; email adds To and Subject."
    );
    expect(root).toContain('"Want me to draft the correction to Larkspur?"');
    // R13: bad news is no longer held to one plain line; the care note on the turn says how.
    expect(root).not.toContain("one plain line of care");
    expect(root).toContain("Bad news gets warm care, no advice unless asked.");
  });

  // Acceptance tests (SXS2-3): a draft with no word around it, its asks left vague ("shorter",
  // "stronger") where proposed figures marked as picks would serve (11); "Vegetarian diets can be
  // low in iron" to someone who only said they are vegetarian (04); and no offer of the next step
  // after a contract read (10). The rules chat turns never loaded
  // (`message-style.md`'s next action and no moralising) are in the root, inside the same budget.
  it("says nothing was sent after a draft, lets it propose marked figures, offers the next step and gives no unasked advice (SXS2-3)", () => {
    expect(root).toContain(
      "A draft goes whole, in quotes: greeting, every detail, how to reply, their name; email adds To and Subject. Then say nothing was sent."
    );
    expect(root).toContain(
      "never fill in a name, number or count nobody gave you; a draft may propose figures, marked as your picks."
    );
    expect(root).toContain(
      `End with at most one specific offer, the next step you'd take, wherever one helps: "Want me to draft the correction to Larkspur?"`
    );
    expect(root).toContain("No unasked advice on their choices.");
    // The sincere answer is fixed words, said by code before any model (`config/copy.ts`): the
    // model's copy keeps only a first sentence of its own, the line the tests above hold.
    expect(root).not.toContain("what I do for you is real");
  });

  // Scenario 32: an earlier sincere answer that went on to list "the reminders, the research,
  // the spreadsheet." named a spreadsheet the person never had, a second before the model's answer
  // went on to "I can't check the saved spreadsheet" (SXS2-C2-11, amending WV2).
  it("answers a sincere question in fixed words that name nothing they may not have used", () => {
    const sincere = controlPlane.copy.notice.sincere;
    expect(sincere).toBe(
      "No, I'm an AI, not a person. I'm your assistant, and what I do for you is real."
    );
    expect(sincere).not.toMatch(/reminder|research|spreadsheet|file|deck/iu);
  });

  it("is written fresh, in the product's voice, with no old delivery tool", () => {
    expect(root).not.toContain("send_message");
    expect(root).not.toContain("react_to_message");
    expect(root).not.toContain("DELIVERY_COMPLETE");
  });
});

function aTurnWith(personalMemory: "on" | "off") {
  return dynamicContextFor({
    auth: {
      current: {
        attributes: { workspaceId: "personal:workspace", personalMemory },
        authenticator: "messaging",
        principalId: "user-1",
        principalType: "user",
      },
      initiator: null,
    },
    channel: { kind: "channel:simulator", metadata: {} },
  });
}

describe("where a market runs with no personal memory and no persona", () => {
  const plain = deployedBody("instruction/role.root-plain");

  it("the prompt on the wire is the plain one, and only there", async () => {
    const off = await evaluateDynamic(roleInstructions, aTurnWith("off"));
    expect(off?.content).toContain("Plain, brief and direct");
    expect(off?.content).not.toContain("Warm");
    const on = await evaluateDynamic(roleInstructions, aTurnWith("on"));
    expect(on?.content).not.toContain("Plain, brief and direct");
  });

  it("is also small, and says the things that must not drift", () => {
    expect(plain.length).toBeLessThan(6000);
    expect(plain).toContain("I'm an AI, not a person.");
    expect(plain).toContain("delivered exactly as you write it");
    expect(plain).not.toContain(workSentinel);
  });

  it("has no personality to leave behind", () => {
    expect(plain).not.toMatch(/\b(?:warm|playful|cheeky|funny)\b/iu);
    // It cannot offer to remember what it has nowhere to keep.
    expect(plain).toContain("You keep nothing about them");
  });
});

describe("delivery", () => {
  it("does not hand the scheduled report prompt a delivery tool", async () => {
    const role = await evaluateDynamic(
      roleInstructions,
      contextFor("scheduled-result")
    );
    expect(role?.content).not.toContain("send_message");
    expect(role?.content).not.toContain("DELIVERY_COMPLETE");
  });
});

describe("an authenticator nobody has thought about", () => {
  it("gets no prompt and no tools, rather than the most", async () => {
    const stranger = contextFor("some-new-thing");
    expect(await evaluateDynamic(roleInstructions, stranger)).toBeNull();
    expect(await evaluateDynamic(vault, stranger)).toBeNull();
  });

  it.each(["operator", "web-link", "authjs"])(
    "takes %s for one, because no person is reached through the framework's own channel",
    async (authenticator) => {
      const caller = contextFor(authenticator, "channel:eve");
      expect(await evaluateDynamic(roleInstructions, caller)).toBeNull();
      expect(await evaluateDynamic(vault, caller)).toBeNull();
    }
  );

  it("gets nothing when there is no caller at all", async () => {
    const nobody = dynamicContextFor({});
    expect(await evaluateDynamic(roleInstructions, nobody)).toBeNull();
    expect(await evaluateDynamic(vault, nobody)).toBeNull();
  });
});

describe("compaction", () => {
  // The framework counts every tool and instruction a call resolves to against this line: about
  // 55,600 tokens on a person's turn, which `tool-chokepoints` holds 35,000 under it on every route
  // (EQ91, EQ77); the top keeps a long turn's cost bounded (decision XI2, which moved this from
  // 40,000 to 60,000).
  it("lands between 80,000 and 100,000 tokens on every model that can run a turn", () => {
    const threshold = z.number().parse(agent.compaction.threshold);
    expect(threshold).toBeGreaterThan(0);
    expect(threshold).toBeLessThan(1);
    for (const route of ["reply", "coordinator", "deep"] as const) {
      const window =
        effectiveLlmRoute(controlPlane, "us", "openai", route)
          .contextWindowTokens ?? 0;
      expect(window * threshold).toBeGreaterThanOrEqual(80_000);
      expect(window * threshold).toBeLessThanOrEqual(100_000);
    }
  });
});
