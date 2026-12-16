/**
 * A picture's detail reaches the vision request (B3, decision MVQ4): a tool's still named
 * "….detail-high.jpg" and a port caller's image with `detail` go on the wire as `detail` on
 * `input_image`, and a picture that names none goes as before, for the vendor to decide.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { LlmRouteSpec } from "@core/control-plane/types";
import { dataHandlingSchema } from "@core/control-plane/types";
import type { AdapterDeps } from "@core/ports/common";
import { nameWithDetail } from "@core/ports/llm";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai } from "@tests/helpers/fake-openai";
import { openaiDefinition } from "../definition";
import { withImageDetail } from "../image-detail";
import { createOpenaiPort } from "../port";
import type { ModelCallOptions, ResponsesModel } from "../runtime-model";

const handling = dataHandlingSchema.parse(openaiDefinition.handling);

const route: LlmRouteSpec = {
  model: "tools-model",
  reasoning: "low",
  contextWindowTokens: 100_000,
  fallbacks: [],
  budgetMs: 3000,
  firstOutputMs: 1000,
};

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

function testPort() {
  const deps: AdapterDeps = {
    env: { OPENAI_API_KEY: "test-key" },
    fetch: fake.fetch,
    now: Date.now,
    routeFor: () => route,
  };
  return createOpenaiPort(handling, deps);
}

const ctl = () => ({ market: "us", signal: new AbortController().signal });

/** A one-pixel JPEG's worth of base64: the wire carries it, nobody decodes it. */
const pixel = "/9j/4AAQSkZJRgABAQ==";

const lookResult = (names: readonly string[]): ModelCallOptions["prompt"] => [
  {
    role: "user",
    content: [{ type: "text", text: "When does the card show?" }],
  },
  {
    role: "assistant",
    content: [
      {
        type: "tool-call",
        toolCallId: "call_1",
        toolName: "look_at_video",
        input: { file: "clip.mp4", at: ["3:42"] },
      },
    ],
  },
  {
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId: "call_1",
        toolName: "look_at_video",
        output: {
          type: "content",
          value: [
            { type: "text", text: '{"looked":true}' },
            ...names.map((filename) => ({
              type: "file" as const,
              data: { type: "data" as const, data: pixel },
              mediaType: "image/jpeg",
              filename,
            })),
          ],
        },
      },
    ],
  },
];

const imageSchema = z.looseObject({ detail: z.string().optional() });

/** The detail of every `input_image` the request carried, in order, wherever it sat. */
function detailsIn(body: string) {
  return [...body.matchAll(/\{"type":"input_image"[^{}]*\}/gu)].map(
    (match) => imageSchema.parse(JSON.parse(match[0])).detail
  );
}

describe("a picture's detail on the vision request (MVQ4)", () => {
  it("sends a tool's still at the detail its name carries, and leaves an unnamed one alone", async () => {
    fake.script({ kind: "text", text: "At 3:42." });
    const binding = await testPort().runtimeModel(
      { route: "coordinator" },
      ctl()
    );
    // SAFETY: This test holds the adapter's own port, whose handle is this adapter's model.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only the owner can look inside.
    const model = binding.model as ResponsesModel;
    const { stream } = await model.doStream({
      prompt: lookResult([
        nameWithDetail("still-3m42s", "jpg", "high"),
        nameWithDetail("index", "jpg", "low"),
        "chart.jpg",
      ]),
    });
    // Read to the end, so the request is whole.
    await stream.pipeTo(new WritableStream());
    expect(detailsIn(JSON.stringify(fake.requests[0]?.body))).toEqual([
      "high",
      "low",
      undefined,
    ]);
  });

  it("sends a port caller's image at the detail it asked for", async () => {
    fake.script({ kind: "text", text: "A red card." });
    await testPort().complete(
      {
        route: "coordinator",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "What is this?" },
              {
                type: "image",
                mediaType: "image/jpeg",
                bytes: new Uint8Array([255, 216, 255]),
                detail: "high",
              },
            ],
          },
        ],
      },
      ctl()
    );
    expect(detailsIn(JSON.stringify(fake.requests[0]?.body))).toEqual(["high"]);
  });

  it("marks only pictures, and keeps any option already on the part", () => {
    const [marked] = withImageDetail([
      {
        role: "user",
        content: [
          {
            type: "file",
            mediaType: "image/jpeg",
            filename: "a.detail-low.jpg",
            providerOptions: { openai: { other: 1 } },
          },
          {
            type: "file",
            mediaType: "application/pdf",
            filename: "b.detail-high.pdf",
          },
        ],
      },
    ]);
    expect(marked?.content).toEqual([
      {
        type: "file",
        mediaType: "image/jpeg",
        filename: "a.detail-low.jpg",
        providerOptions: { openai: { other: 1, imageDetail: "low" } },
      },
      {
        type: "file",
        mediaType: "application/pdf",
        filename: "b.detail-high.pdf",
      },
    ]);
  });
});
