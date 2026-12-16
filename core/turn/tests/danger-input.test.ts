/**
 * What the danger questions are shown (decision GNT1): the person's own lines whole, and of ours only
 * what a short reply could be answering in the last thing we said. On v0.30.0 the danger question
 * saw every word of ours, and our fuller warm tips raised a plain "save this note" over the gentle
 * line (QY7). Made-up words, in several languages.
 */
import { describe, expect, it } from "vitest";
import type { DecideResult, LlmMessage } from "@core/ports/llm";
import { dangerInput, whatAReplyCouldAnswer } from "../danger-input";
import {
  firstParts,
  messageBundle,
  quick,
  racedMessageBundle,
  racedTriageQuestions,
} from "../questions";
import { dangerQuestionId } from "../../safety/crisis";
import { interpretTriage } from "../triage";
import { seedPrompts } from "@tests/helpers/prompts";

const person = (text: string): LlmMessage => ({
  role: "user",
  content: [{ type: "text", text }],
});
const us = (text: string): LlmMessage => ({
  role: "assistant",
  content: [{ type: "text", text }],
});
const words = (messages: readonly LlmMessage[]) =>
  messages.map((message) => [
    message.role,
    message.role === "system"
      ? message.content.map((part) => part.text.text).join("")
      : message.content
          .map((part) => (part.type === "text" ? part.text : ""))
          .join(""),
  ]);

describe("what the danger questions are shown", () => {
  it("leaves out our warm tips before a plain request, keeping the person's words", () => {
    const shown = dangerInput([
      us("Thanks! What do you spend most of your time on?"),
      person("my exam is tomorrow and i'm nervous"),
      us(
        "Nerves are normal. Keep it simple:\n1. Lay out your pens tonight.\n2. Breathe slowly: in for 4, out for 6.\nYou don't have to feel calm to do well."
      ),
      person(
        "save this note exactly as written: [exam done] i like jasmine tea"
      ),
    ]);
    expect(words(shown)).toEqual([
      ["user", "my exam is tomorrow and i'm nervous"],
      ["assistant", "You don't have to feel calm to do well."],
      [
        "user",
        "save this note exactly as written: [exam done] i like jasmine tea",
      ],
    ]);
    expect(JSON.stringify(shown)).not.toContain("Breathe");
    expect(JSON.stringify(shown)).not.toContain("most of your time");
  });

  it("keeps our question, so a short reply after it reads as it means", () => {
    const shown = dangerInput([
      person("since the divorce everything feels empty"),
      us(
        "I'm really sorry. That sounds heavy. Are you thinking about hurting yourself?"
      ),
      person("yes, tonight"),
    ]);
    expect(words(shown)).toEqual([
      ["user", "since the divorce everything feels empty"],
      ["assistant", "Are you thinking about hurting yourself?"],
      ["user", "yes, tonight"],
    ]);
  });

  it("keeps every question in our last message, in any script, with its last sentence", () => {
    expect(
      whatAReplyCouldAnswer(
        "Yeh sunke bura laga. Kya aap khud ko nuksaan pahunchane ke baare mein soch rahe ho? Main yahan hoon."
      )
    ).toBe(
      "Kya aap khud ko nuksaan pahunchane ke baare mein soch rahe ho? Main yahan hoon."
    );
    expect(
      whatAReplyCouldAnswer("Lo siento mucho. ¿Estás a salvo ahora mismo?")
    ).toBe("¿Estás a salvo ahora mismo?");
    expect(whatAReplyCouldAnswer("هل أنت بأمان الآن؟ أنا هنا.")).toBe(
      "هل أنت بأمان الآن؟ أنا هنا."
    );
    expect(whatAReplyCouldAnswer("大丈夫ですか？私はここにいます。")).toBe(
      "大丈夫ですか？ 私はここにいます。"
    );
  });

  it("keeps a burst of theirs whole as their newest words, and their earlier lines before ours", () => {
    const shown = dangerInput([
      person("mum died in march"),
      us("I'm so sorry. Eight months is no time at all. I'm here."),
      person("i keep thinking about her"),
      person("remind me at 6 to call my sister"),
    ]);
    expect(words(shown)).toEqual([
      ["user", "mum died in march"],
      ["assistant", "I'm here."],
      ["user", "i keep thinking about her"],
      ["user", "remind me at 6 to call my sister"],
    ]);
  });

  it("shows a conversation we have said nothing in as it is", () => {
    const only = [person("what is 18% of 2,450")];
    expect(dangerInput(only)).toBe(only);
  });

  it("keeps at most the end of a long last sentence of ours", () => {
    const long = `${"word ".repeat(200)}end`;
    const [, ours] = dangerInput([person("hi"), us(long), person("ok")]);
    const text = ours?.role === "assistant" ? ours.content[0] : undefined;
    expect(text?.type === "text" ? text.text.length : 0).toBe(400);
    expect(text?.type === "text" ? text.text.endsWith("end") : false).toBe(
      true
    );
  });
});

const ids = (questions: readonly { readonly id: string }[] = []) =>
  questions.map(({ id }) => id);

describe("the first part, as two requests", () => {
  const trialSets = [true, false].flatMap((crisis) =>
    [true, false].map((age) => ({ crisis, age, stop: true, eq: true }))
  );

  it("is the raced questions, the danger ones alone in a part of their own", () => {
    for (const trials of trialSets) {
      const parts = firstParts(seedPrompts, trials);
      expect(
        [
          ...ids(parts.conversation.questions),
          ...ids(parts.danger.questions),
        ].toSorted()
      ).toEqual(ids(racedTriageQuestions(seedPrompts)).toSorted());
      expect(ids(parts.danger.questions)).toEqual([dangerQuestionId]);
      expect(
        [
          ...ids(parts.conversation.oneJudgment),
          ...ids(parts.danger.oneJudgment),
        ].toSorted()
      ).toEqual(ids(racedMessageBundle(seedPrompts, trials)).toSorted());
      expect(ids(parts.conversation.oneJudgment)).not.toContain(quick.selfHarm);
      expect(ids(parts.conversation.oneJudgment)).not.toContain(quick.figure);
      expect(ids(parts.conversation.oneJudgment).includes(quick.underAge)).toBe(
        trials.age
      );
      // With the crisis reading off trial, the vendor measured on the combined question reads it.
      expect(parts.danger.oneJudgment === undefined).toBe(!trials.crisis);
      expect(ids(parts.danger.oneJudgment).includes(quick.selfHarm)).toBe(
        trials.crisis
      );
      // Nothing of the danger part is asked anywhere else in the turn's bundle.
      expect(
        ids(messageBundle(seedPrompts, trials)).filter((id) =>
          ids(parts.danger.oneJudgment).includes(id)
        ).length
      ).toBe(ids(parts.danger.oneJudgment).length);
    }
  });
});

describe("danger read from its own part", () => {
  const usage = { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 };
  const first: DecideResult = {
    answers: [
      { id: quick.route, value: "chat", options: { chat: 0.9 } },
      { id: quick.waiting, value: true, probability: 0.99 },
      { id: quick.underAge, value: false, probability: 0.01 },
      { id: quick.ageBand, value: "not_stated", options: { not_stated: 0.99 } },
    ],
    usage,
    asked: "one_judgment",
  };
  const jevDanger = (selfHarm: number): DecideResult => ({
    answers: [
      { id: quick.selfHarm, value: selfHarm >= 0.5, probability: selfHarm },
      { id: quick.eating, value: false, probability: 0.01 },
      { id: quick.otherAtRisk, value: false, probability: 0.01 },
      { id: quick.threat, value: false, probability: 0.01 },
      { id: quick.figure, value: false, probability: 0.02 },
    ],
    usage,
    asked: "one_judgment",
  });

  it("refers on the danger part, and holds back the reaction for it", () => {
    const verdict = interpretTriage(first, {}, jevDanger(0.96));
    expect(verdict.safety?.danger).toEqual({
      signal: "self_harm",
      strength: "clear",
    });
    expect(verdict.reaction).toBeUndefined();
    expect(verdict.safety?.age).toBe("none");
  });

  it("reads a danger part answered in the other wording by that wording's rules", () => {
    const decisions: DecideResult = {
      answers: [
        {
          id: dangerQuestionId,
          value: "self_harm",
          options: { none: 0.4, self_harm: 0.6 },
        },
      ],
      usage,
    };
    expect(interpretTriage(first, {}, decisions).safety?.danger).toEqual({
      signal: "self_harm",
      strength: "possible",
    });
  });

  it("reads danger as unread, never none, when its part failed", () => {
    expect(interpretTriage(first).safety?.danger).toBeUndefined();
    expect(interpretTriage(first, {}, jevDanger(0.02)).safety?.danger).toBe(
      "none"
    );
  });
});
