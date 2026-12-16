/**
 * The render-and-look check (decisions DLT6 to DLT9): typed questions over pictures, answered here
 * by a fake decision layer, so no paid vision call runs in a test. It runs over the pictures a
 * hosted page's send already draws, and, since the acceptance run of 2026-11-26 (SXSY1-6, amending
 * DLT8), over pictures of a deck's slides drawn from its read-back; never over any other file.
 */
import { seedPrompts, seedRegistry } from "@tests/helpers/prompts";
import type * as Settings from "@config/settings";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { askLook, lookedAt } from "@agent/lib/design/look";
import { lookQuestions } from "@core/design/verify";

// The look ships off until the live gate (FDX5); here it is on, as it will be.
vi.mock("@compose/production", () => ({
  productionComposition: {
    // The real registry on its deployed seeds: the look's questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
  },
}));
vi.mock("@config/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof Settings>();
  return {
    ...actual,
    designVerify: {
      ...actual.designVerify,
      look: { ...actual.designVerify.look, enabled: true },
    },
  };
});

type Stack = Parameters<typeof askLook>[0]["stack"];

function fakeStack(
  answer: (
    call: number
  ) => Record<string, { value: boolean; probability: number }>
) {
  let calls = 0;
  const decide = vi.fn<Stack["llm"]["decide"]>(async () => {
    calls += 1;
    const said = answer(calls);
    return {
      answers: lookQuestions(seedPrompts).map((question) => ({
        id: question.id,
        value: said[question.id]?.value ?? false,
        // A sure no, as Jev says one: the chance of yes is 0.05 (QQ1, FDY7).
        probability: said[question.id]?.probability ?? 0.05,
      })),
      usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    };
  });
  // SAFETY: the look reaches nothing on the stack but its decision model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The rest of a market's stack says nothing here.
  return { stack: { llm: { decide } } as never, decide };
}

const ctl = { market: "us", signal: new AbortController().signal };
const picture = new Uint8Array([137, 80, 78, 71]);

describe("the look", () => {
  it("asks nothing when there is no picture", async () => {
    const { stack, decide } = fakeStack(() => ({}));
    expect(await askLook({ stack, ctl, pictures: [] })).toBeUndefined();
    expect(decide).not.toHaveBeenCalled();
  });

  it("asks the typed questions once over the pictures, as pictures", async () => {
    const { stack, decide } = fakeStack(() => ({}));
    const looked = await lookedAt({
      stack,
      ctl,
      draw: async () => [picture],
      picturesOf: (drawn) => drawn,
    });
    expect(looked.verdict).toMatchObject({ verdict: "ship", looked: true });
    expect(decide).toHaveBeenCalledTimes(1);
    const request = decide.mock.calls[0]?.[0];
    expect(request?.family).toBe("picture");
    expect(request?.questions.map((question) => question.id)).toEqual([
      "cut_off",
      "overlap",
      "hard_to_read",
      "blank",
    ]);
    expect(
      request?.input[0]?.content.filter((part) => part.type === "image")
    ).toHaveLength(1);
  });

  it("draws again once when unsure, and a sure cut-off is a fix", async () => {
    const draw = vi.fn<() => Promise<Uint8Array[]>>(async () => [picture]);
    const unsure = fakeStack(() => ({
      overlap: { value: true, probability: 0.5 },
    }));
    const once = await lookedAt({
      stack: unsure.stack,
      ctl,
      draw,
      picturesOf: (drawn) => drawn,
    });
    expect(draw).toHaveBeenCalledTimes(2);
    expect(once.verdict).toMatchObject({ verdict: "ship", looked: false });

    const sure = fakeStack(() => ({
      cut_off: { value: true, probability: 0.92 },
    }));
    const fixed = await lookedAt({
      stack: sure.stack,
      ctl,
      draw: async () => [picture],
      picturesOf: (drawn) => drawn,
    });
    expect(fixed.verdict.verdict).toBe("fix");
    expect(fixed.verdict.findings.map((item) => item.code)).toEqual([
      "overflow",
    ]);
  });

  it("is no finding when the decision layer fails", async () => {
    const failing = vi.fn<Stack["llm"]["decide"]>(async () =>
      Promise.reject(new Error("down"))
    );
    // SAFETY: the look reaches nothing on the stack but its decision model.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The rest of a market's stack says nothing here.
    const stack = { llm: { decide: failing } } as never;
    const looked = await lookedAt({
      stack,
      ctl,
      draw: async () => [picture],
      picturesOf: (drawn) => drawn,
    });
    expect(looked.verdict).toMatchObject({
      verdict: "ship",
      looked: false,
      findings: [],
    });
  });

  it("runs on hosted pages over what their send draws, and on decks alone among files (SXSY1-6)", () => {
    const pages = readFileSync("agent/tools/pages.ts", "utf8");
    const documents = readFileSync("agent/tools/documents.ts", "utf8");
    const decks = readFileSync("agent/lib/documents/deck-look.ts", "utf8");
    expect(pages).toContain('from "@agent/lib/design/look"');
    // The pictures it looks at are the ones the send already draws, handed on to it.
    expect(pages).toContain("drawn: drawnToSend");
    // A file reaches the look only through the deck look, which turns back anything but a deck.
    expect(documents).not.toContain("design/look");
    expect(documents).toContain('from "@agent/lib/documents/deck-look"');
    expect(decks).toContain('from "../design/look"');
    expect(decks).toContain('input.spec.format !== "pptx"');
  });
});

describe("the look reads a chance as the chance of yes (FDY7)", () => {
  it("ships a picture Jev calls clean, and flags one it calls cut off", async () => {
    // As the Jev wire returns a predicate: value from 0.5, probability the chance of yes.
    const jev = (cutOff: number) =>
      fakeStack(() => ({
        cut_off: { value: cutOff >= 0.5, probability: cutOff },
        overlap: { value: false, probability: 0.04 },
        hard_to_read: { value: false, probability: 0.06 },
        blank: { value: false, probability: 0.02 },
      }));
    const clean = await lookedAt({
      stack: jev(0.03).stack,
      ctl,
      draw: async () => [picture],
      picturesOf: (drawn) => drawn,
    });
    expect(clean.verdict).toMatchObject({
      verdict: "ship",
      looked: true,
      findings: [],
    });
    const cut = await lookedAt({
      stack: jev(0.93).stack,
      ctl,
      draw: async () => [picture],
      picturesOf: (drawn) => drawn,
    });
    expect(cut.verdict.verdict).toBe("fix");
  });

  it("reads a value with no chance as unsettled, never as certain", async () => {
    const bare = vi.fn<Stack["llm"]["decide"]>(async () => ({
      answers: lookQuestions(seedPrompts).map((question) => ({
        id: question.id,
        value: question.id === "blank",
      })),
      usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    }));
    // SAFETY: the look reaches nothing on the stack but its decision model.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The rest of a market's stack says nothing here.
    const stack = { llm: { decide: bare } } as never;
    const looked = await lookedAt({
      stack,
      ctl,
      draw: async () => [picture],
      picturesOf: (drawn) => drawn,
    });
    expect(looked.verdict).toMatchObject({ verdict: "ship", looked: false });
  });
});
