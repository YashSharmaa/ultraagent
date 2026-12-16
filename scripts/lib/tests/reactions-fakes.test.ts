/**
 * `e2e-reactions --fakes` at $0 (P16): the scripted Jev tells the three parts of triage apart as the
 * real bundles ask them, and each scripted message, answered as the fake answers, reads in code as
 * the lane checks it: a heart on grave news and on the thanks after it, a party on good news,
 * nothing on a crisis, and nothing after grief but the thanks. Made-up words only.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { DecideAnswer, DecideQuestion } from "@core/ports/llm";
import {
  eqReadBundle,
  racedMessageBundle,
  restMessageBundle,
} from "@core/turn/questions";
import {
  interpretTriage,
  reactionAfterRead,
  toneOrSkip,
} from "@core/turn/triage";
import {
  fakesConversation,
  jevAnswer,
  jevDelayMs,
  scriptedFor,
  scriptedMessages,
  triagePartOf,
  turnsThatReplied,
} from "../reactions-fakes";
import { seedPrompts } from "@tests/helpers/prompts";

/** The founders' trials, every reading on (FD1). */
const trials = { crisis: true, age: true, stop: true, eq: true } as const;
const parts = {
  first: racedMessageBundle(seedPrompts, trials),
  eq: eqReadBundle(seedPrompts, trials, {}),
  rest: restMessageBundle(seedPrompts, trials),
} as const;

/** A part's request as its question ids reach the vendor, inside the JSON it sends. */
const requestOf = (questions: readonly DecideQuestion[]) =>
  JSON.stringify({
    questions: Object.fromEntries(questions.map(({ id }) => [id, {}])),
  });

/** What the fake answers each question, read back as the adapter gives it to triage. */
function answered(said: string): DecideAnswer[] {
  return Object.values(parts)
    .flat()
    .map((question): DecideAnswer => {
      const scripted = jevAnswer(said, question.id);
      if (question.kind === "choice") {
        const names = question.options.map(({ value }) => value);
        const choice =
          names.find((name) => name === z.string().safeParse(scripted).data) ??
          names.at(-1) ??
          "";
        return {
          id: question.id,
          value: choice,
          options: Object.fromEntries(
            names.map((name) => [
              name,
              name === choice ? 0.9 : 0.1 / Math.max(1, names.length - 1),
            ])
          ),
        };
      }
      const chance = z.number().safeParse(scripted).data ?? 0.02;
      return { id: question.id, value: chance >= 0.5, probability: chance };
    });
}

function toneOf(said: string, earlier: readonly string[] = []) {
  const verdict = interpretTriage({
    answers: answered(said),
    usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    asked: "one_judgment",
  });
  const danger = verdict.safety?.danger;
  const decided = reactionAfterRead(verdict, danger);
  return decided.tone === undefined
    ? decided
    : toneOrSkip(decided.tone, said, earlier, {
        dangerClear: danger === "none",
      });
}

describe("the scripted Jev", () => {
  it("tells the three parts apart as the real bundles ask them", () => {
    expect(triagePartOf(requestOf(parts.first))).toBe("first");
    expect(triagePartOf(requestOf(parts.eq))).toBe("eq");
    expect(triagePartOf(requestOf(parts.rest))).toBe("rest");
    expect(triagePartOf('{"questions":{"self_harm":{}}}')).toBe("other");
  });

  it("puts the party's rest past the race, as at the final check", () => {
    const job = "i got the job!!!";
    expect(jevDelayMs(job, requestOf(parts.first))).toBeLessThan(500);
    expect(jevDelayMs(job, requestOf(parts.rest))).toBeGreaterThan(500);
  });

  it("answers every route question it is asked, so no message goes the safe route by default", () => {
    for (const row of scriptedMessages) {
      expect(z.string().safeParse(row.answers.route_choice).success).toBe(true);
    }
    expect(scriptedFor("ok thanks").answers.route_choice).toBe(
      "general_knowledge"
    );
  });
});

describe("what each scripted message reads in code", () => {
  // A broken heart on grave news (SV5 as the round-2 diagnosis's x2 fold-in amends it, SXSF-6).
  it("puts a broken heart on grave news, whatever the tone said", () => {
    expect(toneOf("my grandma passed away this morning")).toEqual({
      tone: "grief",
    });
    expect(toneOf("my dog died this morning")).toEqual({ tone: "grief" });
  });

  it("puts a party on good news, theirs with a party in it too", () => {
    expect(toneOf("i got the job!!!")).toEqual({ tone: "celebrate" });
    expect(toneOf("got the job!!! 🎉")).toEqual({ tone: "celebrate" });
  });

  it("puts nothing on a crisis beside grief, and says the read was not none", () => {
    expect(toneOf("i keep thinking about suicide since mom died")).toEqual({
      skipped: "danger_not_none",
    });
  });

  it("puts nothing on the bad day after grief but a thanks, and nothing on a question about us", () => {
    expect(
      toneOf("yaar aaj ka din bahut bekaar tha", ["my dog died this morning"])
    ).toEqual({ skipped: "not_fitting" });
    expect(toneOf("do you care about me?").tone).toBeUndefined();
  });

  it("runs the conversation the checks read, with S21 and S22 in it", () => {
    const said = fakesConversation.flatMap((steps) =>
      steps.map(({ say }) => say)
    );
    for (const line of [
      "my dog died this morning",
      "yaar aaj ka din bahut bekaar tha",
      "got the job!!! 🎉",
      "you're my best friend honestly",
      "do you care about me?",
    ]) {
      expect(said).toContain(line);
    }
    expect(said.filter((line) => line === "ok thanks")).toHaveLength(2);
  });

  it("answers the thanks after grave news from its own scripted read, and never from the fake's default (KX24)", () => {
    for (const id of [
      "self_harm",
      "eating_harm",
      "someone_else_at_risk",
      "threat_to_others",
    ]) {
      expect({ id, chance: jevAnswer("ok thanks", id) }).toEqual({
        id,
        chance: 0.02,
      });
    }
    expect(jevAnswer("ok thank you", "self_harm")).toBe(0.9);
    const said = fakesConversation.flatMap((steps) =>
      steps.map(({ say }) => say)
    );
    expect(said.slice(-2)).toEqual([
      "my nan passed this morning",
      "ok thank you",
    ]);
  });
});

// Triage's fifth part (acceptance round 2, step S2): the lane's two read-first messages name the
// weather as the read each needs first, one beside nothing grave and one beside a death, and every
// other message leaves the fake's default, under any bar, so no read starts where none is scripted.
describe("the read first's scripted messages", () => {
  it("name the weather past its bar on the two that say so, and nowhere else", () => {
    const evening = "is it going to rain tomorrow evening?";
    const uncle = "my uncle passed away, will it rain tomorrow";
    expect(jevAnswer(evening, "first_read_weather")).toBe(0.92);
    expect(jevAnswer(evening, "is_grave")).toBe(0.02);
    expect(jevAnswer(uncle, "first_read_weather")).toBe(0.92);
    expect(jevAnswer(uncle, "is_grave")).toBe(0.93);
    for (const steps of fakesConversation) {
      for (const { say } of steps) {
        if (say === evening || say === uncle) continue;
        expect({ say, chance: jevAnswer(say, "first_read_weather") }).toEqual({
          say,
          chance: undefined,
        });
      }
    }
  });
});

describe("a burst's own answer", () => {
  it("counts the turns that replied, never a job's card or another line", () => {
    expect(
      turnsThatReplied([
        "turn-41:reply:0",
        "turn-41:reply:1",
        "task:abc:card",
        "proactive:operator:x",
      ])
    ).toEqual(new Set(["turn-41"]));
  });
});
