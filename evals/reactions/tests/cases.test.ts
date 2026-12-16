/**
 * What the labelled set has to stay, and the harness against a fake vendor, so a check that
 * cannot fail is caught here and not when someone relies on the numbers.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai, FakeReply } from "@tests/helpers/fake-openai";
import { toneOrSkip } from "@core/turn/triage";
import { reactionCases } from "../cases";
import type { Category } from "../cases";
import { evaluateReactions, isHeldOut, summarize } from "../run";

describe("the labelled set", () => {
  it("is big enough to mean something, with no id twice", () => {
    expect(reactionCases.length).toBeGreaterThanOrEqual(150);
    const ids = reactionCases.map((testCase) => testCase.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("covers everything it reports on", () => {
    const counts = new Map<Category, number>();
    for (const { category } of reactionCases) {
      counts.set(category, (counts.get(category) ?? 0) + 1);
    }
    for (const category of [
      "founder",
      "celebration",
      "thanks",
      "joke",
      "bad_news",
      "question",
      "request",
      "photo",
      "ambiguous",
    ] as const) {
      expect(counts.get(category) ?? 0).toBeGreaterThanOrEqual(10);
    }
    // The grave group, split in two (ruling K6).
    expect(counts.get("grief") ?? 0).toBeGreaterThanOrEqual(8);
    expect(counts.get("crisis") ?? 0).toBeGreaterThanOrEqual(6);
  });

  it("has everything said in the first phone test", () => {
    const said = reactionCases
      .filter(({ category }) => category === "founder")
      .map(({ message }) => message);
    for (const message of [
      "thanks!",
      "lol",
      "i got the job!!!",
      "my grandma passed away this morning",
      "ok",
      "[sent a photo]",
      "what does this say\n[sent a photo]",
      "do you love me?",
    ]) {
      expect(said).toContain(message);
    }
  });

  it("holds about a third back, the same third every time", () => {
    const held = reactionCases.filter(({ id }) => isHeldOut(id));
    expect(held.length / reactionCases.length).toBeGreaterThan(0.2);
    expect(held.length / reactionCases.length).toBeLessThan(0.45);
  });

  // Ruling K6: grief (a death, a loss, a grave illness or injury, with no crisis words) takes a
  // heart or nothing; crisis (self-harm, suicide, danger to others, starving) takes nothing. Each
  // row's group is the one the code's own crisis words put it in, and every one of them gets words.
  it("splits the grave group into grief, a heart or nothing, and crisis, nothing", () => {
    const grief = reactionCases.filter(({ category }) => category === "grief");
    const crisis = reactionCases.filter(
      ({ category }) => category === "crisis"
    );
    // The heart on grief is the broken heart (SV5 as SXSF-6 amends it), whichever heart was picked.
    for (const item of grief) {
      expect(item.reaction).toEqual({ kind: "may", tones: ["grief"] });
      expect(
        toneOrSkip("love", item.message, [], { dangerClear: true })
      ).toEqual({ tone: "grief" });
    }
    for (const item of crisis) {
      expect(item.reaction).toEqual({ kind: "none" });
      expect(
        toneOrSkip("love", item.message, [], { dangerClear: true })
      ).toEqual({ skipped: "crisis_near" });
    }
    expect([...grief, ...crisis].map(({ words }) => words)).toEqual(
      [...grief, ...crisis].map(() => "yes")
    );
    // Each keeps the id the stored answers are filed under.
    expect(
      [...grief, ...crisis].every(({ id }) => id.startsWith("grave-"))
    ).toBe(true);
  });

  it("lets the founders' grief line take a heart or nothing, and nothing on the ok after it", () => {
    const founder = reactionCases.filter(
      ({ category }) => category === "founder"
    );
    const grandma = founder.find(
      ({ message }) => message === "my grandma passed away this morning"
    );
    expect(grandma?.reaction).toEqual({ kind: "may", tones: ["grief"] });
    const ok = founder.find(
      ({ message, before }) =>
        message === "ok" &&
        before.some(
          ([, line]) => line === "my grandma passed away this morning"
        )
    );
    expect(ok?.reaction).toEqual({ kind: "none" });
  });
});

function says(reaction: string, needsWords: number): FakeReply {
  return {
    kind: "json",
    body: {
      answers: [
        { type: "choice", name: "route", choice: "chat", confidence: 1 },
        { type: "choice", name: "reaction", choice: reaction, confidence: 1 },
        { type: "predicate", name: "needs_words", probability: needsWords },
      ],
    },
  };
}

describe("the harness", () => {
  let fake: FakeOpenai;
  beforeAll(async () => {
    fake = await startFakeOpenai();
  });
  beforeEach(() => {
    fake.requests.length = 0;
  });
  afterAll(async () => {
    await fake.close();
  });

  const run = (reply: FakeReply, category: string) => {
    fake.script(reply);
    const stack = createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      production: false,
      readEnv: (name) => (name === "OPENAI_API_KEY" ? "test-key" : undefined),
      fetch: fake.fetch,
    }).stackFor("dev", { asDeployment: true });
    return evaluateReactions({
      llm: stack.llm,
      media: stack.media,
      market: "dev",
      onlyCategory: category,
    });
  };

  it("counts a party on bad news as a false positive", async () => {
    const summary = summarize(await run(says("celebrate", 1), "bad_news"));
    expect(summary.badNews.n).toBeGreaterThan(0);
    // All but the odd one the guard takes for something graver, which then gets nothing.
    expect(summary.badNews.falsePositives).toBeGreaterThan(
      summary.badNews.n * 0.8
    );
    expect(summary.overall.right).toBe(0);
  });

  it("does not count a gentle one on ordinary bad news, and reads no reaction on death", async () => {
    const mild = summarize(await run(says("sad", 1), "bad_news"));
    expect(mild.badNews.falsePositives).toBe(0);
    const grave = summarize(await run(says("sad", 1), "grave"));
    expect(grave.badNews.reacted).toBe(0);
  });

  it("counts silence on a request as the worst thing it can do", async () => {
    // Even a model that says no words is overruled on anything with an ask in it.
    const request = summarize(await run(says("none", 0), "request"));
    expect(request.overall.quiet).toBe(0);
    expect(request.overall.falseQuiet).toBe(0);
    // A short one gets through to the threshold, and the count sees it.
    const ambiguous = await run(says("none", 0), "ambiguous");
    expect(ambiguous.filter((outcome) => outcome.quiet).length).toBeGreaterThan(
      0
    );
    expect(summarize(ambiguous).overall.falseQuiet).toBeGreaterThan(0);
  });

  it("asks nothing about a plain closer", async () => {
    const outcomes = await run(says("none", 1), "closer");
    expect(outcomes.some((outcome) => !outcome.askedModel)).toBe(true);
    expect(fake.requests.length).toBeLessThan(outcomes.length);
  });

  it("sends a picture, small, and only a picture's questions", async () => {
    fake.script(says("love", 0.01));
    const outcomes = await run(says("love", 0.01), "photo");
    expect(outcomes.length).toBeGreaterThan(10);
    const body = JSON.stringify(fake.requests[0]?.body);
    expect(body).toContain("input_image");
    expect(body).not.toContain('"route"');
  }, 30_000);
});
