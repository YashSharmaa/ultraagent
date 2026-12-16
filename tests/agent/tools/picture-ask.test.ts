/**
 * A code job that is a picture (OM-1, rulings E2 and E13). The typed question at a job's start is
 * read on a clear yes only, so a chart, a no, a late or a refused answer starts the job as before;
 * and the refusal `start_task` gives back for a picture brings both picture tools onto the
 * coordinator's next call, which held neither before it, so no turn carries their words before
 * that. Scripted answers, never a live model; made-up asks in other languages and orders.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import type * as EveEvents from "eve/events";
// A test's own stand-in tools, by the registry's raw definition: eve takes a description only as
// the door's brand (registry batch 7b, PRG232).
import { rawDefineTool as defineTool } from "@agent/lib/registry/define";
import type { DynamicToolSet } from "eve/tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { DecideAnswer } from "@core/ports/llm";
import {
  asksForPicture,
  pictureQuestion,
  pictureQuestionId,
  pictureRefusal,
  pictureTools,
} from "@core/orchestration/picture-ask";
import { broughtBack, deferredTools } from "@core/turn/deferred-tools";
import { withRareToolsDeferred } from "@agent/lib/deferred-tools";

interface State {
  calls: { name: string; output?: unknown }[];
}
const state = vi.hoisted((): State => ({ calls: [] }));

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () =>
        Promise.resolve({
          plane: { markets: { us: { status: "internal" } } },
        }),
    },
  },
}));
vi.mock("eve/events", async (importOriginal) => ({
  ...(await importOriginal<typeof EveEvents>()),
  calls: () => state.calls,
}));

const tool = (name: string) =>
  defineTool({
    description: `The ${name} tool.`,
    inputSchema: z.object({}),
    execute: () => ({ done: true }),
  });

const tools: DynamicToolSet = {
  make_image: tool("make_image"),
  edit_image: tool("edit_image"),
  start_task: tool("start_task"),
  "money-note": tool("money-note"),
};

const markedDeferred = z.looseObject({ deferred: z.literal(true) });

/** The tools left to the catalog on this call; the second read sees the market's switch. */
async function deferredOn() {
  const input = {
    market: "us",
    // SAFETY: `calls` from eve/events is mocked above and never reads the view.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A stand-in the mock ignores.
    view: { session: {} } as never,
  };
  withRareToolsDeferred(tools, input);
  await new Promise((resolve) => {
    setTimeout(resolve, 5);
  });
  const resolved = withRareToolsDeferred(tools, input);
  return Object.entries(resolved)
    .filter(([, entry]) => markedDeferred.safeParse(entry).success)
    .map(([name]) => name)
    .toSorted();
}

/** A scripted answer to the picture question, as the decision layer reports one. */
const answered = (value: boolean, probability?: number): DecideAnswer[] => [
  { id: pictureQuestionId, value, probability },
];

beforeEach(() => {
  state.calls = [];
});

describe("the picture question at a job's start (OM-1)", () => {
  it("is one predicate over the job's own state, with charts and diagrams on its no side", () => {
    const question = pictureQuestion(seedPrompts);
    expect(question.kind).toBe("predicate");
    expect(question.prompt.text).toContain("`person_asked`");
    expect(question.prompt.text).toContain("`job`");
    expect(question.kind === "predicate" && question.whenFalse?.text).toMatch(
      /chart.*diagram/u
    );
  });

  it.each([
    // "Paint our street at dusk for my mother's birthday card", in Hindi.
    ["a card's picture asked in Hindi", answered(true, 0.93)],
    // "The same one, but at night": a change to a picture made here.
    ["a change to a picture made here", answered(true, 0.88)],
  ])("takes a clear yes: %s", (_, answers) => {
    expect(asksForPicture(answers)).toBe(true);
  });

  it.each([
    ["a bar chart of their sales file", answered(false, 0.04)],
    ["an unsure answer", answered(true, 0.55)],
    ["a yes with no chance on it (QQ1)", answered(true)],
    [
      "a refusal",
      [{ id: pictureQuestionId, value: true, refused: true as const }],
    ],
    ["no answer at all, as when it came too late", []],
  ])("starts the job as before on %s", (_, answers) => {
    expect(asksForPicture(answers)).toBe(false);
  });
});

describe("a refused picture job brings the picture tools back (OM-1, E13)", () => {
  it("are both deferred on a turn that has reached for neither", async () => {
    expect(pictureTools.every((name) => deferredTools.includes(name))).toBe(
      true
    );
    expect(await deferredOn()).toEqual(
      ["edit_image", "make_image", "money-note"].toSorted()
    );
  });

  it("puts both on the next call after start_task refused a picture", async () => {
    state.calls = [{ name: "start_task", output: pictureRefusal() }];
    expect(await deferredOn()).toEqual(["money-note"]);
  });

  it("leaves them deferred after a code job that started, such as a chart", async () => {
    state.calls = [
      { name: "start_task", output: { started: true, label: "sales chart" } },
    ];
    expect(await deferredOn()).toEqual(
      ["edit_image", "make_image", "money-note"].toSorted()
    );
  });

  it("reads a list only in start_task's own result, never another tool's (OX12)", async () => {
    // A tool that passes outside words through, a page read or a connector, could carry the field.
    state.calls = [{ name: "web_fetch", output: pictureRefusal() }];
    expect(await deferredOn()).toEqual(
      ["edit_image", "make_image", "money-note"].toSorted()
    );
  });

  it("brings back only names on the deferred list, never anything else", () => {
    expect(broughtBack(["make_image", "gmail-send", "buy"])).toEqual([
      "make_image",
    ]);
  });

  it.each([
    ["a result with no list", { started: false, note: "no list" }],
    ["a result that is only words", "make_image"],
    ["a list under another name", { loads: ["make_image", "edit_image"] }],
  ])("leaves them deferred after %s", async (_, output) => {
    state.calls = [{ name: "start_task", output }];
    expect(await deferredOn()).toEqual(
      ["edit_image", "make_image", "money-note"].toSorted()
    );
  });

  it("refuses with no job and words for the model in the result alone", () => {
    const refusal = pictureRefusal();
    expect(refusal.started).toBe(false);
    expect(refusal.brings_back).toEqual(["make_image", "edit_image"]);
    expect(refusal.note).toContain("make_image");
    expect(refusal.note).toContain("edit_image");
  });
});
