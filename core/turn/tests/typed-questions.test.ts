/**
 * BG-3's typed questions (decisions TQ1 to TQ3): a bill file's sums (MM-BILL-ASKED) and a health fact
 * (MEM-HEALTH-TYPED), each read in any wording by the decision layer, in the half of triage nothing
 * waits for, with the word list kept as the floor; and the route a bill file lifts. Each case marked
 * "(was not)" failed on v0.14.4: the questions were not asked, a bill photo kept the reply route,
 * and a scan never got the bill note. Made-up words.
 */
import { describe, expect, it } from "vitest";
import type { DecideAnswer, DecideResult } from "@core/ports/llm";
import { billFileAsked, asksAboutABill } from "../bills";
import {
  combinedThresholds,
  healthNoteQuestions,
  laterMessageBundle,
  laterTriageQuestions,
  messageBundle,
  quick,
  quickThresholds,
  racedMessageBundle,
  racedTriageQuestions,
  triageQuestions,
} from "../questions";
import {
  forwardedVerdict,
  healthRead,
  interpretTriage,
  turnRouteOf,
} from "../triage";
import type { NeedsTools } from "../triage";
import { seedPrompts } from "@tests/helpers/prompts";

const usage = { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 };
const trials = { crisis: true, age: true, stop: true, eq: true };
const ids = (questions: readonly { readonly id: string }[]) =>
  questions.map(({ id }) => id);

const yes = (id: string, probability: number): DecideAnswer => ({
  id,
  value: probability >= 0.5,
  probability,
});

/** The later half on Jev, with the route of the first, read as a turn reads the two together. */
const oneJudgment = (...answers: DecideAnswer[]): DecideResult => ({
  answers: [
    {
      id: quick.route,
      value: "general_knowledge",
      probability: 0.9,
      options: { general_knowledge: 0.9 },
    },
    ...answers,
  ],
  usage,
  asked: "one_judgment",
});

/** The same on the combined questions, as OpenAI Decisions answers them. */
const combined = (...answers: DecideAnswer[]): DecideResult => ({
  answers: [{ id: "route", value: "chat", probability: 0.95 }, ...answers],
  usage,
});

describe("the two questions (was not)", () => {
  it("are asked in both wordings, in the half nothing waits for, so the route waits no longer", () => {
    for (const id of [quick.billSums, quick.healthFact]) {
      expect(ids(triageQuestions(seedPrompts))).toContain(id);
      expect(ids(laterTriageQuestions(seedPrompts))).toContain(id);
      expect(ids(racedTriageQuestions(seedPrompts))).not.toContain(id);
      expect(ids(messageBundle(seedPrompts, trials))).toContain(id);
      expect(ids(laterMessageBundle(seedPrompts, trials))).toContain(id);
      expect(ids(racedMessageBundle(seedPrompts, trials))).not.toContain(id);
    }
  });

  it("asks a line to keep the same health question under the same id, in both wordings", () => {
    const { combined: asked, oneJudgment: judged } =
      healthNoteQuestions(seedPrompts);
    expect(ids(asked)).toEqual([quick.healthFact]);
    expect(ids(judged)).toEqual([quick.healthFact]);
  });

  it("reads at the lines the labelled sets left: the bill at asksFrom, health at 0.2 on Jev and 1/21 on Decisions (TQ4)", () => {
    expect(quickThresholds.billSumsFrom).toBe(quickThresholds.asksFrom);
    expect(combinedThresholds.billSumsFrom).toBe(0.5);
    expect(quickThresholds.healthFrom).toBe(0.2);
    expect(combinedThresholds.healthFrom).toBeCloseTo(1 / 21, 2);
  });
});

describe("a bill's sums, read in any wording (MM-BILL-ASKED)", () => {
  it("reads a yes from its line on Jev, and nothing under it (was not)", () => {
    const at = quickThresholds.billSumsFrom;
    expect(
      interpretTriage(oneJudgment(yes(quick.billSums, at))).asksBillSums
    ).toBe(true);
    expect(
      interpretTriage(oneJudgment(yes(quick.billSums, at - 0.01))).asksBillSums
    ).toBeUndefined();
    expect(interpretTriage(oneJudgment()).asksBillSums).toBeUndefined();
  });

  it("reads the same on Decisions, and never a bare true with no chance (QQ1) (was not)", () => {
    expect(
      interpretTriage(combined(yes(quick.billSums, 0.8))).asksBillSums
    ).toBe(true);
    expect(
      interpretTriage(combined({ id: quick.billSums, value: true }))
        .asksBillSums
    ).toBeUndefined();
    expect(
      interpretTriage(
        combined({
          id: quick.billSums,
          value: true,
          probability: 0.9,
          refused: true,
        })
      ).asksBillSums
    ).toBeUndefined();
  });

  it("is nothing a forward's words can claim", () => {
    const read = interpretTriage(combined(yes(quick.billSums, 0.95)));
    expect(forwardedVerdict(read, true).asksBillSums).toBeUndefined();
  });
});

describe("a health fact on the message (MEM-HEALTH-TYPED)", () => {
  it("is yes from its line, no under it, and unread where nobody answered, on Jev (was not)", () => {
    const at = quickThresholds.healthFrom;
    expect(interpretTriage(oneJudgment(yes(quick.healthFact, at))).health).toBe(
      "yes"
    );
    expect(
      interpretTriage(oneJudgment(yes(quick.healthFact, at / 2))).health
    ).toBe("no");
    expect(interpretTriage(oneJudgment()).health).toBeUndefined();
  });

  it("is the same on Decisions, and a refusal or a bare value is unread, never a no (was not)", () => {
    expect(interpretTriage(combined(yes(quick.healthFact, 0.6))).health).toBe(
      "yes"
    );
    expect(interpretTriage(combined(yes(quick.healthFact, 0.01))).health).toBe(
      "no"
    );
    expect(
      interpretTriage(combined({ id: quick.healthFact, value: false })).health
    ).toBeUndefined();
    expect(
      interpretTriage(
        combined({
          id: quick.healthFact,
          value: false,
          probability: 0.01,
          refused: true,
        })
      ).health
    ).toBeUndefined();
  });

  it("reads a chance against a line in one place", () => {
    expect(healthRead(undefined, 0.05)).toBeUndefined();
    expect(healthRead(0.05, 0.05)).toBe("yes");
    expect(healthRead(0.049, 0.05)).toBe("no");
  });

  it("leaves what a forward says about health unread, so the line itself is asked", () => {
    const read = interpretTriage(combined(yes(quick.healthFact, 0.9)));
    expect(forwardedVerdict(read, false).health).toBeUndefined();
  });
});

const photo = [
  { type: "text", text: "hisaab sahi hai?" },
  { type: "file", mediaType: "image/jpeg" },
] as const;
const scan = [
  { type: "text", text: "बिल सही है क्या?" },
  { type: "file", mediaType: "application/pdf" },
] as const;
const words = [{ type: "text", text: "hisaab sahi hai?" }] as const;

describe("a bill file with a question about its sums", () => {
  it("is a photo with a typed yes, in words the pattern does not read (was not)", () => {
    expect(asksAboutABill("hisaab sahi hai?")).toBe(false);
    expect(
      billFileAsked({ parts: photo, words: "hisaab sahi hai?", typed: true })
    ).toBe(true);
  });

  it("is a scan, a PDF that went as its pages, with a typed yes (was not)", () => {
    expect(
      billFileAsked({ parts: scan, words: "बिल सही है क्या?", typed: true })
    ).toBe(true);
  });

  it("keeps the pattern as the floor, with nobody's typed answer in", () => {
    expect(
      billFileAsked({
        parts: photo,
        words: "is this bill right?",
        typed: undefined,
      })
    ).toBe(true);
  });

  it("is nothing without a bill file, or with neither the pattern nor a typed yes", () => {
    expect(
      billFileAsked({
        parts: words,
        words: "hisaab sahi hai?",
        typed: true,
      })
    ).toBe(false);
    expect(
      billFileAsked({
        parts: photo,
        words: "what breed is this?",
        typed: false,
      })
    ).toBe(false);
  });
});

const nothing: NeedsTools = {
  depth: false,
  keepsSomething: false,
  yesToUs: false,
  resumes: false,
  demo: false,
  billFile: false,
};

describe("the route a turn takes", () => {
  const route = (
    triaged: "chat" | "tools" | "work",
    needs: Partial<NeedsTools> = {},
    rest: { lookedUp?: boolean; held?: boolean; offerWork?: boolean } = {}
  ) =>
    turnRouteOf({
      triaged,
      lookedUp: rest.lookedUp ?? false,
      held: rest.held ?? false,
      offerWork: rest.offerWork ?? false,
      needsTools: { ...nothing, ...needs },
    });

  it("lifts a chat triage with a bill file asked about to tools, where check_bill is (was not)", () => {
    expect(route("chat", { billFile: true })).toBe("tools");
    expect(route("chat")).toBe("chat");
  });

  it("lifts chat for each thing the reply route cannot do, and never lowers tools or work", () => {
    for (const need of Object.keys(nothing)) {
      expect(route("chat", { [need]: true })).toBe("tools");
      expect(route("tools", { [need]: true })).toBe("tools");
      expect(route("work", { [need]: true })).toBe("work");
    }
  });

  it("reads results in hand, and a pause, as chat, and a yes to our offer as work", () => {
    expect(route("tools", { billFile: true }, { lookedUp: true })).toBe("chat");
    expect(route("chat", { billFile: true }, { held: true })).toBe("chat");
    expect(route("chat", {}, { offerWork: true })).toBe("work");
    expect(route("chat", {}, { offerWork: true, held: true })).toBe("chat");
  });
});
