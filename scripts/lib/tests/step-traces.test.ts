import { describe, expect, it } from "vitest";
import { effectOf, lastOfEachRun, stepRunFromWire } from "../step-traces";
import { stepTraceLine } from "../../simulator/trace-proxy";

describe("a recorded request's input as a step run", () => {
  it("reads the task, tool calls with their outputs and effects, asks and later words", () => {
    const run = stepRunFromWire("e2e-1", [
      { role: "developer", content: "You are helpful." },
      {
        role: "user",
        content: [{ type: "input_text", text: "Find me a table for 2" }],
      },
      {
        type: "function_call",
        name: "web_search",
        arguments: '{"query":"table for 2"}',
        call_id: "c1",
      },
      { type: "function_call_output", call_id: "c1", output: '{"results":[]}' },
      {
        type: "function_call",
        name: "start_task",
        arguments: "not json",
        call_id: "c2",
      },
      {
        type: "function_call_output",
        call_id: "c2",
        output: '{"error":"denied"}',
      },
      {
        role: "assistant",
        content: [{ type: "output_text", text: "Shall I keep looking?" }],
      },
      { role: "user", content: "yes" },
      { type: "reasoning", summary: [] },
    ]);
    expect(run.task).toBe("Find me a table for 2");
    expect(run.steps).toEqual([
      {
        kind: "tool",
        tool: "web_search",
        input: { query: "table for 2" },
        effect: "read",
        result: { ok: true, text: '{"results":[]}' },
      },
      {
        kind: "tool",
        tool: "start_task",
        input: "not json",
        effect: "reversible",
        result: { ok: false, text: '{"error":"denied"}' },
      },
      { kind: "ask", text: "Shall I keep looking?" },
      { kind: "person", text: "yes" },
    ]);
  });

  it("leaves a tool the table does not list without an effect, which the checker reads as one that commits", () => {
    expect(effectOf("no_such_tool_anywhere")).toBeUndefined();
    expect(effectOf("web_search")).toBe("read");
  });
});

describe("a whole-system run's trace, for the step checker (VR item 4)", () => {
  it("keeps a responses request's input as one line, and nothing else", () => {
    const input = [{ role: "user", content: "book it" }];
    const body = Buffer.from(JSON.stringify({ model: "m", input }));
    const line = stepTraceLine("/v1/responses", body, 7);
    expect(line?.endsWith("\n")).toBe(true);
    expect(JSON.parse(line ?? "{}")).toEqual({ id: "7", input });
    expect(stepTraceLine("/v1/embeddings", body, 7)).toBeUndefined();
    expect(
      stepTraceLine("/v1/responses", Buffer.from("not json"), 7)
    ).toBeUndefined();
    expect(
      stepTraceLine("/v1/responses", Buffer.from('{"input":"one string"}'), 7)
    ).toBeUndefined();
  });

  it("scores each run once, at its last request", () => {
    const ask = { role: "user", content: "book a table" };
    const call = {
      type: "function_call",
      name: "find_table",
      arguments: "{}",
      call_id: "c",
    };
    const other = { role: "user", content: "what's the weather" };
    const kept = lastOfEachRun([
      { id: "1", input: [ask] },
      { id: "2", input: [other] },
      { id: "3", input: [ask, call] },
    ]);
    expect(kept.map((one) => one.id)).toEqual(["2", "3"]);
  });
});
