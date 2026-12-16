/**
 * The tool boundary refuses by name (SEC-SCHEDULED-DENY's (h), decision FC7). A tool a market's
 * control plane refuses (here: its port has nothing this market may use) comes off the request,
 * and a model that names it anyway is stopped before the framework can run it, as a tool outside a
 * call's grant already is. Before this, leaving it off the wire was the only stop, and the framework
 * runs an inline call against its whole catalogue. Real gate, real route model, the real OpenAI
 * adapter over HTTP to a fake that speaks its wire format, and real SQL for the ledger.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import type { RouteLanguageModel } from "@core/ports/llm-route/model";
import { readAuditKeyring, rotatingRef } from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { readSpendWindow, recordCost } from "@db/services/cost";
import {
  recordDeliveredMessages,
  recordMessageSources,
  writeMetricPoints,
  writeSpans,
} from "@db/services/telemetry";
import { readEverySignoff } from "@tests/helpers/compliance";
import { testHandling } from "@tests/helpers/control-plane";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai } from "@tests/helpers/fake-openai";

const client = new PGlite();
const database = drizzle(client);
const { keyring } = readAuditKeyring(() => undefined, false);
let fake: FakeOpenai;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  fake = await startFakeOpenai();
});

afterAll(async () => {
  await fake.close();
  await client.close();
});

/** Every route the test stack's model table needs, as the audit tests set it. */
const openaiTable = {
  triage: { model: "gpt-6-luna" },
  reply: {
    model: "gpt-6.1-terra",
    reasoning: "none",
    toolChoice: "none",
    contextWindowTokens: 1_000_000,
    fallbacks: ["gpt-6-luna"],
    budgetMs: 4000,
    firstOutputMs: 1500,
  },
  coordinator: {
    model: "gpt-6.1-sol",
    reasoning: "low",
    contextWindowTokens: 1_000_000,
    budgetMs: 4000,
    firstOutputMs: 1500,
  },
  deep: {
    model: "gpt-6.1-sol",
    reasoning: "low",
    contextWindowTokens: 1_000_000,
    budgetMs: 4000,
    firstOutputMs: 1500,
  },
  browserWorker: {
    model: "gpt-6.1-sol",
    reasoning: "low",
    contextWindowTokens: 1_000_000,
  },
  vision: {
    model: "gpt-6.1-terra",
    reasoning: "none",
    toolChoice: "none",
    contextWindowTokens: 1_000_000,
  },
  transcribe: { model: "gpt-transcribe" },
  compaction: {
    model: "gpt-6-luna",
    reasoning: "none",
    contextWindowTokens: 1_000_000,
  },
  memory: {
    model: "gpt-6-luna",
    reasoning: "none",
    contextWindowTokens: 1_000_000,
  },
  judge: { model: "gpt-6-luna", reasoning: "none" },
};

/** A test stack, with or without a mail adapter for `gmail-send`'s port to use. */
function plane(mail: readonly string[]) {
  const entries = {
    "stacks.test": {
      llm: { adapters: ["openai"], routes: { openai: openaiTable } },
      channel: {},
      search: [],
      mail: [...mail],
      payments: [],
      telemetry: ["db"],
      anchor: [],
    },
    "markets.us.stack": "test",
    "markets.us.status": "live",
    "markets.us.dataPolicy": {
      allowProcessingIn: ["US", "GLOBAL"],
      allowAtRestIn: ["US", "GLOBAL"],
      allowMetadataIn: ["US", "GLOBAL"],
      requireNoTraining: true,
      requireZdrFor: [],
      minEnforcement: "none",
      namedExceptions: ["public-web", "abuse-carveout"],
    },
  };
  const tree = Object.entries(entries).reduce<JsonValue>(
    (current, [path, value]) => setAtPath(current, path, value),
    controlPlaneTree(controlPlane)
  );
  const result = validateControlPlane(tree);
  if (!result.ok) throw new Error(result.issues.join("\n"));
  return result.plane;
}

const mailAdapter: AdapterFor<"mail"> = defineAdapter({
  handling: testHandling("test-mail", "mail"),
  create: () => ({
    search: () => Promise.resolve([]),
    readThread: () => Promise.reject(new Error("not in this test")),
    organize: () => Promise.reject(new Error("not in this test")),
    draft: () => Promise.reject(new Error("not in this test")),
    send: () => Promise.reject(new Error("not in this test")),
  }),
});

function stackWith(mail: readonly string[]) {
  const composition = createComposition({
    file: plane(mail),
    registry: [...adapterRegistry, mailAdapter],
    production: false,
    now: Date.now,
    fetch: (input, init) => fake.fetch(input, init),
    readSignoffs: readEverySignoff,
    readEnv: (name) => (name === "OPENAI_API_KEY" ? "test-key" : undefined),
    onObservabilityError: () => undefined,
    ledgerWriter: {
      append: async (event) => {
        await appendAuditEvent(database, event, { keyring, now: Date.now });
      },
      traceRef: (kind, value) =>
        keyring ? rotatingRef(keyring, kind, value, Date.now()) : undefined,
    },
    telemetrySink: {
      writeSpans: (spans) => writeSpans(database, spans),
      writeMetrics: (points) => writeMetricPoints(database, points),
    },
    writeCost: (row) => recordCost(database, row),
    readSpend: (input) => readSpendWindow(database, input),
    writeDelivered: (rows) => recordDeliveredMessages(database, rows),
    writeSources: (rows) => recordMessageSources(database, rows),
  });
  return { composition, stack: composition.stackFor("us") };
}

const errorPart = z.looseObject({
  type: z.literal("error"),
  error: z.looseObject({ code: z.string() }),
});

/** One coordinator call that offers `gmail-send`, with the fake model calling it. */
async function aModelCalling(tool: string, mail: readonly string[]) {
  const { stack, composition } = stackWith(mail);
  fake.script({ kind: "tool", name: tool, args: '{"to":"a@b.example"}' });
  const binding = await stack.llm.runtimeModel(
    { route: "coordinator" },
    {
      market: "us",
      signal: new AbortController().signal,
      correlationHash: "c".repeat(32),
      trace: { traceId: "d".repeat(32), turnKey: "turn-1" },
    }
  );
  // SAFETY: This test holds a real port, whose handle is a full language model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design.
  const model = binding.model as RouteLanguageModel;
  const { stream } = await model.doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "send it" }] }],
    tools: [
      {
        type: "function",
        name: tool,
        inputSchema: { type: "object", properties: {} },
      },
    ],
  });
  const parts: { readonly type: string }[] = [];
  const errors: string[] = [];
  for await (const part of stream) {
    parts.push(part);
    const failure = errorPart.safeParse(part);
    if (failure.success) errors.push(failure.data.error.code);
  }
  await composition.flushObservability();
  return {
    reached: parts.some((part) => part.type === "tool-call"),
    errors,
    offered: fake.requests.at(-1),
  };
}

describe("a tool the market refuses, named by a model anyway", () => {
  it("9. never reaches the framework, though the request did not offer it", async () => {
    const refused = await aModelCalling("gmail-send", []);
    // It came off the request, as before.
    expect(JSON.stringify(refused.offered ?? {})).not.toContain("gmail-send");
    expect(refused.reached).toBe(false);
    expect(refused.errors.length).toBeGreaterThan(0);
  });

  it("still reaches it where the market has the tool's port, with its row first", async () => {
    const allowed = await aModelCalling("gmail-send", ["test-mail"]);
    expect(allowed.errors).toEqual([]);
    expect(allowed.reached).toBe(true);
  });
});
