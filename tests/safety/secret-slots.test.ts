/**
 * A locked file's password goes to a vendor once, on the call that reads the person's message and
 * passes it to `start_task`, and on no call after it (F68, WS-02, decision KE2). The framework
 * replays the conversation on every call, so without this each later call carried it twice: in the
 * person's message and in the model's own call. The password here is made up.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { llmRouteSpecSchema } from "@core/control-plane/types";
import { createRouteModel } from "@core/ports/llm-route/model";
import type { RouteCall } from "@core/ports/llm-route/model";
import {
  secretRemoved,
  secretSlots,
  withoutSecrets,
} from "@core/safety/secret-slots";

const password = "Tr0ub4dor&3";
const asked = `Here's my bank statement, the password is ${password}. Can you total the fees?`;

function capturing() {
  const seen: RouteCall[] = [];
  const spec = llmRouteSpecSchema.parse({ model: "fake" });
  const inner = {
    specificationVersion: "v3",
    provider: "fake",
    modelId: "fake",
    supportedUrls: {},
    doGenerate: (call: RouteCall) => {
      seen.push(call);
      return Promise.resolve({
        content: [{ type: "text", text: "On it." }],
        finishReason: { unified: "stop" },
        usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
      });
    },
  };
  const model = createRouteModel({
    vendor: {
      // SAFETY: a fake vendor at the route's edge, keeping what it was sent.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- One fake vendor's model.
      open: () => inner as never,
      prepare: ({ call }) => ({ call, degraded: [] }),
      bindingOptions: () => ({}),
    },
    market: "us",
    spec,
    // The registry's words for the route's own notes (registry batch 6, PRG190).
    words: seedPrompts,
    toolsSpec: () => spec,
    now: Date.now,
  });
  return { seen, model };
}

const system = { role: "system", content: "You are the coordinator." };
const theirMessage = {
  role: "user",
  content: [{ type: "text", text: asked }],
};
/** The model's call to start the job, its input as an object or as its JSON text. */
type StartInput = string | Readonly<Record<string, string>>;

const startCall = (input: StartInput) => ({
  role: "assistant",
  content: [
    { type: "text", text: `I'll open it with ${password} in a code job.` },
    {
      type: "tool-call",
      toolCallId: "call-1",
      toolName: "start_task",
      input,
    },
  ],
});
const started = {
  role: "tool",
  content: [
    {
      type: "tool-result",
      toolCallId: "call-1",
      toolName: "start_task",
      output: { type: "json", value: { started: true, said: password } },
    },
  ],
};
const input = {
  kind: "code",
  assignment: "Total the fees in the attached statement.",
  file_password: password,
};

describe("a locked file's password on later model calls", () => {
  it("goes on the call that has to read it", async () => {
    const { seen, model } = capturing();
    await model.doGenerate({ prompt: [system, theirMessage] });
    expect(JSON.stringify(seen[0]?.prompt)).toContain(password);
  });

  it("goes on no call after the model passed it to start_task", async () => {
    const { seen, model } = capturing();
    // The same turn, once the job started; then the next turn, with the history replayed.
    await model.doGenerate({
      prompt: [system, theirMessage, startCall(input), started],
    });
    await model.doGenerate({
      prompt: [
        system,
        theirMessage,
        startCall(JSON.stringify(input)),
        started,
        { role: "assistant", content: [{ type: "text", text: "Started." }] },
        { role: "user", content: [{ type: "text", text: "any news?" }] },
      ],
    });
    expect(seen).toHaveLength(2);
    for (const call of seen) {
      const sent = JSON.stringify(call.prompt);
      expect(sent).not.toContain(password);
      expect(sent).toContain(secretRemoved);
      // The rest of what they said still goes, so the model knows what was asked.
      expect(sent).toContain("Can you total the fees?");
    }
  });

  it("leaves a prompt with no secret slot filled as the very same prompt", () => {
    const prompt = [system, theirMessage, startCall({ kind: "research" })];
    expect(withoutSecrets(prompt)).toBe(prompt);
  });

  it("takes it out only where it stands on its own, never out of a longer word", () => {
    const short = "4471";
    const prompt = [
      {
        role: "user",
        content: [{ type: "text", text: `pin is ${short}, order 944712` }],
      },
      startCall({ kind: "code", file_password: short }),
    ];
    const sent = JSON.stringify(withoutSecrets(prompt));
    expect(sent).toContain(`pin is ${secretRemoved}, order 944712`);
  });

  it("names only fields the tool really takes", () => {
    const tasks = readFileSync("agent/tools/tasks.ts", "utf8");
    expect(Object.keys(secretSlots)).toEqual(["start_task"]);
    for (const field of secretSlots.start_task) {
      expect(tasks).toMatch(new RegExp(`\\b${field}: z\\b`, "u"));
    }
  });
});
