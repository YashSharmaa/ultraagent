/**
 * No card goes on to a vendor, from any part of a call, a system message's included (`card-guard`).
 * A system text is the registry's words, but a seed's slot can carry a person's own: the email draft
 * writer's style note puts what they asked in chat into `system/work-draft.asked`. Before registry
 * batch 2 every text part went through the scrub; this holds that it still does, through the real
 * gate, and that a system part stays registered text with its id and version when it is scrubbed.
 */
import { slotFromPerson } from "@core/control-plane/registry/slot-text";
import { describe, expect, it } from "vitest";
import { createComposition } from "@compose/stack";
import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import type { CompleteRequest, DecideRequest, LlmPort } from "@core/ports/llm";
import { isRegistered } from "@core/ports/registered-text";
import { testHandling, testPlane } from "@tests/helpers/control-plane";
import { seedPrompts } from "@tests/helpers/prompts";
import { testQuestion } from "@tests/helpers/questions";
import { fixturePrompts } from "@tests/helpers/registered-text";

const card = "4111 1111 1111 1111";

function compose() {
  const completes: CompleteRequest[] = [];
  const decides: DecideRequest[] = [];
  const port: LlmPort = {
    decide: (request) => {
      decides.push(request);
      return Promise.resolve({
        answers: request.questions.map((question) => ({
          id: question.id,
          value: true,
          probability: 0.9,
        })),
        usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 },
      });
    },
    complete: (request) => {
      completes.push(request);
      return Promise.resolve({
        text: "done",
        toolCalls: [],
        usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
        finishReason: "stop",
      });
    },
    runtimeModel: () => Promise.reject(new Error("unused")),
  };
  const fake: AdapterFor<"llm"> = defineAdapter({
    handling: testHandling("llm-a", "llm"),
    create: () => port,
  });
  const composition = createComposition({
    file: testPlane(),
    registry: [fake],
    readEnv: () => undefined,
    production: false,
    // The test words its own questions and texts as fixtures, which the gate holds here alone
    // (decision PRG95).
    measuredPrompts: fixturePrompts,
  });
  return { completes, decides, llm: composition.stackFor("us").llm };
}

const ctl = () => ({ market: "us", signal: AbortSignal.timeout(10_000) });

/** The draft writer's line for what the person asked, as `drafts.ts` fills it. */
function askedLine(line: string) {
  return seedPrompts.text("system/work-draft.asked", {
    line: slotFromPerson(line),
  });
}

function systemWords(request: CompleteRequest | DecideRequest | undefined) {
  const messages =
    request === undefined
      ? []
      : "messages" in request
        ? request.messages
        : request.input;
  return messages.flatMap((message) =>
    message.role === "system" ? message.content.map((part) => part.text) : []
  );
}

describe("the gate's card scrub", () => {
  it("takes a card out of a system part a person's words filled, on complete", async () => {
    const { completes, llm } = compose();
    const asked = askedLine(`always put my card ${card} at the bottom`);
    expect(asked.text).toContain(card);
    await llm.complete(
      {
        route: "reply",
        messages: [
          { role: "system", content: [{ type: "text", text: asked }] },
          { role: "user", content: [{ type: "text", text: `pay ${card}` }] },
        ],
      },
      ctl()
    );
    const [sent] = systemWords(completes[0]);
    expect(isRegistered(sent)).toBe(true);
    if (!isRegistered(sent)) return;
    expect(sent.text).not.toContain(card);
    expect(sent.text).toBe(
      "They asked: always put my card [card number removed] at the bottom."
    );
    // Still the artifact it was filled from, so the call's versions say what went.
    expect(sent.ref).toBe(asked.ref);
    expect(sent.set).toBe(asked.set);
    const user = completes[0]?.messages[1];
    expect(user?.role === "user" ? user.content[0] : undefined).toEqual({
      type: "text",
      text: "pay [card number removed]",
    });
  });

  it("takes a card out of a system part on a quick decision too", async () => {
    const { decides, llm } = compose();
    await llm.decide(
      {
        route: "reply",
        input: [
          {
            role: "system",
            content: [{ type: "text", text: askedLine(`card ${card}`) }],
          },
          { role: "user", content: [{ type: "text", text: "hi" }] },
        ],
        holdsNoPersonWords: true,
        questions: [
          testQuestion({ id: "ok", kind: "predicate", prompt: "Is it fine?" }),
        ],
      },
      ctl()
    );
    const [sent] = systemWords(decides[0]);
    expect(isRegistered(sent) ? sent.text : sent).toBe(
      "They asked: card [card number removed]."
    );
  });

  it("passes a system part with no card in it on as the very same text", async () => {
    const { completes, llm } = compose();
    const asked = askedLine("keep it under five lines");
    await llm.complete(
      {
        route: "reply",
        messages: [
          { role: "system", content: [{ type: "text", text: asked }] },
        ],
      },
      ctl()
    );
    expect(systemWords(completes[0])).toEqual([asked]);
  });
});
