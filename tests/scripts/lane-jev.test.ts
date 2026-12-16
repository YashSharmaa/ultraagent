/**
 * A scripted lane's Jev (decision RTD1): a call asking a question `armsCounted` names is answered
 * by the lane's own Decisions answers and counts as Jev's, read through the product's own wires
 * and `countedReading`; any other call is Jev down, so the chain goes on as before.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { decisionBody } from "@adapters/llm/openai/decisions";
import {
  systemOneRequest,
  systemOneResponseSchema,
  systemOneResult,
} from "@adapters/llm/typesafe/wire";
import { armsCounted } from "@config/settings";
import { promptSeeds } from "@config/prompts/seeds";
import { countedReading } from "@core/control-plane/arms-counted";
import {
  asDecideQuestion,
  seedSnapshot,
} from "@core/control-plane/registry/snapshot";
import type { DecideQuestion, LlmMessage } from "@core/ports/llm";
import { isCountedQuestion, laneJevAnswer } from "../../scripts/lib/lane-jev";

const view = seedSnapshot(promptSeeds).view();
const working = asDecideQuestion(
  view.question("question/work-out.working-holds", { number: 1 }),
  { id: "working_holds_1" }
);
const oneOption = asDecideQuestion(
  view.question("question/lead.asks-one-option")
);
const evidence: readonly LlmMessage[] = [
  {
    role: "user",
    content: [
      {
        type: "text",
        text: "<workings>\n1. <working>2 x 3 = 6</working>\n</workings>",
      },
    ],
  },
];

/** What the lane's Decisions wire was handed, as far as these tests read it. */
const handedSchema = z.object({
  questions: z.array(z.unknown()),
  input: z.array(
    z.object({ content: z.array(z.object({ text: z.string() })) })
  ),
});

async function jevBodyOf(questions: readonly DecideQuestion[]) {
  const request = await systemOneRequest({
    model: "jev-1.14.0",
    messages: evidence,
    questions,
  });
  return new TextEncoder().encode(request.text);
}

async function asked(questions: readonly DecideQuestion[]) {
  const seen: string[] = [];
  const decisions = vi.fn<(text: string) => Promise<Response>>((text) => {
    seen.push(text);
    return Promise.resolve(
      Response.json({
        answers: questions.map(({ id }) => ({
          type: "predicate",
          name: id,
          probability: 0.95,
        })),
      })
    );
  });
  const answer = await laneJevAnswer({
    body: await jevBodyOf(questions),
    contentType: "application/json",
    decisions,
  });
  return { answer, seen, decisions };
}

describe("a scripted lane's Jev", () => {
  it("knows the wire names of the questions the table names, numbered ones included", () => {
    expect(isCountedQuestion("working_holds_1")).toBe(true);
    expect(isCountedQuestion("says_file_here_3")).toBe(true);
    expect(isCountedQuestion("reason_rests_on_facts_0")).toBe(true);
    expect(isCountedQuestion("asks_change")).toBe(true);
    expect(isCountedQuestion("names_given")).toBe(true);
    expect(isCountedQuestion("leaves_out_item")).toBe(true);
    expect(isCountedQuestion("working_holds_")).toBe(false);
    expect(isCountedQuestion("working_holds_x")).toBe(false);
    expect(isCountedQuestion("asks_for_one_option")).toBe(false);
    expect(isCountedQuestion("route")).toBe(false);
  });

  it("answers a counted question by the lane's Decisions answers, read as Jev's and counted", async () => {
    const { answer, seen } = await asked([working, oneOption]);
    expect(answer.status).toBe(200);
    // The lane's Decisions wire reads what the product's Decisions adapter would send it.
    const handed = handedSchema.parse(JSON.parse(seen[0] ?? "{}"));
    expect(handed.questions).toEqual(
      decisionBody(
        { route: "triage", input: evidence, questions: [working, oneOption] },
        "jev-1.14.0"
      ).questions
    );
    expect(handed.input.at(-1)?.content[0]?.text).toContain("2 x 3 = 6");
    const result = systemOneResult(
      systemOneResponseSchema.parse(await answer.json())
    );
    expect(result.answers).toEqual([
      { id: "working_holds_1", value: true, probability: 0.95 },
      { id: "asks_for_one_option", value: true, probability: 0.95 },
    ]);
    // As production reads an answer the gate says Jev gave (`answeredBy`), the table counts it.
    expect(
      countedReading(
        armsCounted,
        view,
        "question/work-out.working-holds",
        "typesafe"
      )?.line("holdsFrom")
    ).toBe(0.8);
  });

  it("is down for a call that asks nothing the table names, so the chain goes on", async () => {
    const { answer, decisions } = await asked([oneOption]);
    expect(answer.status).toBe(503);
    expect(decisions).not.toHaveBeenCalled();
  });

  it("is down where the lane's Decisions wire fails, as the layer is down there", async () => {
    const answer = await laneJevAnswer({
      body: await jevBodyOf([working]),
      contentType: "application/json",
      decisions: () => Promise.resolve(new Response("down", { status: 500 })),
    });
    expect(answer.status).toBe(503);
  });
});
