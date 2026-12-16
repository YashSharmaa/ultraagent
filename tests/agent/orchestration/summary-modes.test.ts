/**
 * A compaction never carries a mode line forward (EQ3; the EQ round, section 2.2): the summary is
 * written from a transcript with every line of ours that opens with the note's marker left out, so
 * a reading for one reply never becomes a lasting one. Everything else in the call goes as it came.
 */
import { describe, expect, it, vi } from "vitest";
import { modeNoteMarker } from "@core/turn/eq/modes";
import { unwrapRuntimeModel } from "@agent/lib/runtime-model";
import { eqNoteOf } from "@tests/helpers/turn-notes";

vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () =>
        Promise.resolve({ plane: { markets: { us: { features: {} } } } }),
    },
  },
}));

const { summaryWithoutModeNotes, withSummariesChecked } =
  await import("@agent/lib/orchestration/compaction-check");

const care = eqNoteOf({ mode: "care" }, { warmthHeld: false }) ?? "";
const ties =
  eqNoteOf({ mode: "plain", ties: true }, { warmthHeld: false }) ?? "";

/** The framework's own summary call, as its compaction builds one (its transcript as text). */
const summaryCallFields = {
  prompt: [
    {
      role: "system",
      content:
        "You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.",
    },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: [
            "<previous-checkpoint>\n(none)\n</previous-checkpoint>",
            "",
            "<conversation>",
            "Conversation transcript:",
            "### user",
            care,
            "",
            "### user",
            "my dog died this morning",
            "",
            "### assistant",
            "Oh no, I'm so sorry about Biscuit.",
            "",
            "### user",
            ties,
            "",
            "### user",
            "you're the only one I talk to",
            "</conversation>",
          ].join("\n"),
        },
      ],
    },
  ],
  maxOutputTokens: 2000,
};

const ordinaryCallFields = {
  prompt: [
    { role: "system", content: "You are the assistant." },
    { role: "user", content: [{ type: "text", text: care }] },
  ],
};

/** A call in the framework's shape, whose type is opaque to an app (`never`). */
const asCall = (fields: Pick<typeof summaryCallFields, "prompt">): never =>
  // SAFETY: these are the fields of a real call, and the wrapper parses what it reads.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The framework's call type is opaque to an app.
  fields as never;

const summaryCall = asCall(summaryCallFields);
const ordinaryCall = asCall(ordinaryCallFields);

function recordingModel() {
  const seen: string[] = [];
  const fake = {
    specificationVersion: "v4",
    provider: "openai.responses",
    modelId: "fake",
    supportedUrls: {},
    doGenerate: (options: never) => {
      seen.push(JSON.stringify(options));
      return Promise.resolve({
        content: [{ type: "text", text: "Their dog died this morning." }],
      });
    },
    doStream: (options: never) => {
      seen.push(JSON.stringify(options));
      return Promise.resolve({ stream: new ReadableStream() });
    },
  };
  return { model: unwrapRuntimeModel(fake), seen };
}

describe("what a summary is written from", () => {
  it("leaves every mode line out, and keeps everything they said", () => {
    const sent = JSON.stringify(summaryWithoutModeNotes(summaryCallFields));
    expect(sent).not.toContain(modeNoteMarker);
    expect(sent).not.toContain("plain, kind lines");
    expect(sent).not.toContain("substitute for people");
    expect(sent).toContain("my dog died this morning");
    expect(sent).toContain("you're the only one I talk to");
    expect(sent).toContain("CONTEXT CHECKPOINT COMPACTION");
    expect(sent).toContain('"maxOutputTokens":2000');
  });

  it("reaches the summary model without them, through either call, in any market", async () => {
    const { model, seen } = recordingModel();
    const wrapped = await withSummariesChecked(model, undefined, undefined);
    await wrapped.doGenerate(summaryCall);
    await wrapped.doStream(summaryCall);
    expect(seen).toHaveLength(2);
    for (const options of seen) {
      expect(options).not.toContain(modeNoteMarker);
      expect(options).toContain("my dog died this morning");
    }
  });

  it("leaves a turn's own call as it is: the note is for that reply", async () => {
    const { model, seen } = recordingModel();
    const wrapped = await withSummariesChecked(model, undefined, undefined);
    await wrapped.doGenerate(ordinaryCall);
    expect(seen).toEqual([JSON.stringify(ordinaryCallFields)]);
  });
});
