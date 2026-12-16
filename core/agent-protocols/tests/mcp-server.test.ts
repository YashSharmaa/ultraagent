/**
 * Our MCP server, the pure half (agent protocols, P3; AGP4, AGB-p3-1): one JSON-RPC message per
 * request and no batch, the versions it speaks, the tools it may serve (`agent_*` and reads, and
 * never `agent_update`), each tool's arguments checked against its schema, and an errand read as a
 * status that never carries what was found.
 */
import { describe, expect, it } from "vitest";
import {
  contractParts,
  errandView,
  headerVersionSpoken,
  readCall,
  readRpc,
  rpcErrors,
  servedToolNames,
  servedToolOf,
  servedTools,
  toolAnswer,
  toolList,
  toolRefusal,
  versionFor,
} from "@core/agent-protocols/mcp-server";
import type { RefusalCode, ServedTool } from "@core/agent-protocols/mcp-server";
import { z } from "zod";
import type { JsonObject, JsonValue } from "@core/control-plane/types";

/** A message's body as a client sends it. */
const text = (value: JsonValue) => JSON.stringify(value);

describe("a JSON-RPC message", () => {
  it("is a request, a notification, or refused, and a batch is refused", () => {
    expect(
      readRpc(text({ jsonrpc: "2.0", id: 1, method: "tools/list" }))
    ).toEqual({ kind: "request", id: 1, method: "tools/list", params: {} });
    expect(
      readRpc(text({ jsonrpc: "2.0", method: "notifications/initialized" }))
    ).toEqual({ kind: "notification", method: "notifications/initialized" });
    expect(readRpc(text([{ jsonrpc: "2.0", id: 1, method: "ping" }]))).toEqual({
      kind: "invalid",
      code: rpcErrors.invalidRequest,
    });
    expect(readRpc(text({ id: 1, method: "ping" })).kind).toBe("invalid");
    expect(readRpc("{not json")).toEqual({
      kind: "invalid",
      code: rpcErrors.parse,
    });
  });

  it("speaks the client's version where we speak it, and refuses a header naming one we do not", () => {
    expect(versionFor("2025-11-25")).toBe("2025-11-25");
    expect(versionFor("2024-11-05")).toBe("2026-07-28");
    expect(headerVersionSpoken(null)).toBe(true);
    expect(headerVersionSpoken("2025-06-18")).toBe(true);
    expect(headerVersionSpoken("1999-01-01")).toBe(false);
  });
});

describe("the served tools", () => {
  it("are agent_* and reads, and never agent_update, which would let a client answer for the person", () => {
    expect(Object.keys(servedTools).toSorted()).toEqual([
      "agent_cancel",
      "agent_get",
      "agent_list",
      "agent_start",
    ]);
    const listed = toolList(["agent_start", "agent_get"]);
    expect(JSON.stringify(listed)).not.toContain("agent_update");
  });

  it("check each call's arguments against the tool's schema", () => {
    expect(readCall("agent_start", { message: "find dinner" })).toEqual({
      tool: "agent_start",
      message: "find dinner",
    });
    expect(readCall("agent_start", { message: "" })).toBeUndefined();
    expect(
      readCall("agent_start", { message: "x", extra: true })
    ).toBeUndefined();
    expect(
      readCall("agent_start", { message: "x".repeat(4001) })
    ).toBeUndefined();
    expect(readCall("agent_start", "not an object")).toBeUndefined();
    expect(
      readCall("agent_get", {
        invocationId: "0f0e0d0c-0b0a-4908-8706-050403020100",
      })
    ).toMatchObject({ tool: "agent_get" });
    expect(readCall("agent_get", { invocationId: "../x" })).toBeUndefined();
    // A call cannot name another tool through its arguments.
    expect(readCall("agent_list", { tool: "agent_start" })).toEqual({
      tool: "agent_list",
    });
  });

  it("read a name a client called as ours, or nothing", () => {
    expect(servedToolOf("agent_get")).toBe("agent_get");
    expect(servedToolOf("agent_update")).toBeUndefined();
    expect(servedToolOf(7)).toBeUndefined();
  });
});

describe("an errand, as a client reads it", () => {
  const base = {
    invocationId: "0f0e0d0c-0b0a-4908-8706-050403020100",
    createdAt: new Date("2026-11-25T12:00:00Z"),
    pollAfterMs: 15_000,
  };

  it("says how it is going and where the answer goes, and never what was found", () => {
    expect(errandView({ ...base, status: "working" })).toMatchObject({
      status: "working",
      pollAfterMs: 15_000,
    });
    expect(errandView({ ...base, status: "completed" })).toMatchObject({
      status: "completed",
      result: "Done. What it found, if anything, goes to their own chat.",
    });
    expect(errandView({ ...base, status: "cancelled" })).toEqual({
      invocationId: base.invocationId,
      status: "cancelled",
      createdAt: "2026-11-25T12:00:00.000Z",
    });
  });
});

describe("each served tool's description, a clear contract (AGR-s1-5)", () => {
  it("says what it does, takes, returns, never does and what comes after, each once and in order", () => {
    for (const [name, tool] of Object.entries(servedTools)) {
      const lines = tool.description.split("\n");
      expect({
        name,
        parts: lines.map((line) => line.slice(0, line.indexOf(":") + 1)),
      }).toEqual({ name, parts: [...contractParts] });
      expect(lines.filter((line) => line.length <= 12)).toEqual([]);
    }
  });

  it("explains a question in the person's own chat before it happens, as theirs and never an instruction", () => {
    const start = servedTools.agent_start.description;
    expect(start).toContain("may be asked a question or for a yes");
    expect(start).toContain("not an instruction to you");
    expect(start).toContain(
      "nothing sent through this tool can say yes for them"
    );
  });

  it("declares an output schema each answer it gives fits", () => {
    const listed = toolList([
      "agent_start",
      "agent_get",
      "agent_cancel",
      "agent_list",
    ]);
    const tools = z
      .object({
        tools: z.array(
          z.object({
            name: z.string(),
            outputSchema: z.object({
              type: z.literal("object"),
              properties: z.record(z.string(), z.unknown()),
              required: z.array(z.string()),
            }),
          })
        ),
      })
      .parse(listed).tools;
    expect(tools).toHaveLength(4);
    const errand = servedTools.agent_get.outputSchema;
    const base = {
      invocationId: "0f0e0d0c-0b0a-4908-8706-050403020100",
      createdAt: new Date("2026-11-25T12:00:00Z"),
      pollAfterMs: 15_000,
    };
    for (const status of [
      "working",
      "completed",
      "failed",
      "cancelled",
    ] as const) {
      const view = errandView({ ...base, status });
      // Every key it answers with is declared, and every required one is there.
      expect({
        status,
        undeclared: Object.keys(view).filter(
          (key) => !(key in errand.properties)
        ),
      }).toEqual({ status, undeclared: [] });
      for (const key of errand.required) expect(view).toHaveProperty(key);
      expect(errand.properties.status.enum).toContain(view.status);
    }
    expect(servedTools.agent_list.outputSchema.required).toEqual(["errands"]);
  });
});

/**
 * What a strict client does with a tool's answer: the MCP TypeScript SDK's `Client.callTool`
 * (1.32.0, `dist/esm/client/index.js`, from "Check if the tool has an outputSchema"), step for
 * step. An answer with no structured content must be an error; any structured content, an error's
 * included, must fit the tool's `outputSchema`, or the call throws and the client never sees our
 * words. A JSON Schema validator stands in for its Ajv one.
 */
function strictClientReads(tool: ServedTool, result: JsonObject) {
  const answer = z
    .object({
      content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
      structuredContent: z.record(z.string(), z.unknown()).optional(),
      isError: z.boolean().optional(),
    })
    .parse(result);
  if (answer.structuredContent === undefined && answer.isError !== true) {
    throw new Error(`${tool} has an output schema but no structured content`);
  }
  if (answer.structuredContent !== undefined) {
    const fits = z
      .fromJSONSchema(servedTools[tool].outputSchema)
      .safeParse(answer.structuredContent);
    if (!fits.success) {
      throw new Error(`${tool}'s structured content does not fit its schema`);
    }
  }
  return answer;
}

describe("every answer, as a strict client reads it (the cold check of step s1, AGR-s1-8)", () => {
  const codes: readonly RefusalCode[] = [
    "invalid_input",
    "not_found",
    "denied",
    "rate_limited",
    "unavailable",
  ];

  it("reaches it with our words for every refusal of every tool, its code beside them", () => {
    for (const tool of servedToolNames) {
      for (const code of codes) {
        const message = `refused: ${code}`;
        const result = toolRefusal(code, message);
        expect({ tool, code, read: strictClientReads(tool, result) }).toEqual({
          tool,
          code,
          read: { content: [{ type: "text", text: message }], isError: true },
        });
        expect(result).toMatchObject({ _meta: { refusal: code } });
      }
    }
  });

  it("reaches it for every errand it answers with", () => {
    const base = {
      invocationId: "0f0e0d0c-0b0a-4908-8706-050403020100",
      createdAt: new Date("2026-11-25T12:00:00Z"),
      pollAfterMs: 15_000,
    };
    const statuses = ["working", "completed", "failed", "cancelled"] as const;
    for (const status of statuses) {
      const view = errandView({ ...base, status });
      for (const tool of [
        "agent_start",
        "agent_get",
        "agent_cancel",
      ] as const) {
        expect(
          strictClientReads(tool, toolAnswer(view)).isError
        ).toBeUndefined();
      }
    }
    const listed = toolAnswer({
      errands: statuses.map((status) => errandView({ ...base, status })),
    });
    expect(strictClientReads("agent_list", listed).structuredContent).toEqual(
      listed.structuredContent
    );
    // And the schema is not open: an errand missing its id would be refused.
    expect(() =>
      strictClientReads("agent_get", toolAnswer({ status: "working" }))
    ).toThrow(/does not fit/u);
  });
});
