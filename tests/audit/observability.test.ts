/**
 * What the gate and the route model do about the ledger, cost and traces. Real gate, real
 * route model, the real OpenAI adapter over HTTP to a fake that speaks its real wire format,
 * and real SQL. These are written against the failure: each says what must not happen.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { asc, sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import { createTelemetryHub } from "@compose/telemetry";
import type { CompositionOptions } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { AuditUnavailableError } from "@core/audit/events";
import type { PolicyWorld } from "@core/control-plane/decide";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import { defineAdapter, PortDeniedError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { AdapterFor, AnyAdapterDefinition } from "@core/ports/catalog";
import type { RuntimeModel } from "@core/ports/llm";
import type { RouteLanguageModel } from "@core/ports/llm-route/model";
import type { SoundDescription } from "@core/ports/sound";
import {
  auditEventDetails,
  auditEvents,
  costLedger,
  costSpendWindows,
  messageSources,
  telemetryPoints,
  telemetrySpans,
  deliveredMessages,
} from "@db/schema/audit";
import { readAuditKeyring, rotatingRef } from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { readSpendWindow, recordCost } from "@db/services/cost";
import {
  recordDeliveredMessages,
  recordMessageSources,
  writeMetricPoints,
  writeSpans,
} from "@db/services/telemetry";
import { startFakeLinq } from "@tests/helpers/fake-linq";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import { startFakeTelegram } from "@tests/helpers/fake-telegram";
import type { FakeOpenai } from "@tests/helpers/fake-openai";
import { readEverySignoff } from "@tests/helpers/compliance";
import { testHandling } from "@tests/helpers/control-plane";
import { testQuestion } from "@tests/helpers/questions";
import { fixturePrompts } from "@tests/helpers/registered-text";

const client = new PGlite();
const database = drizzle(client);
const { keyring } = readAuditKeyring(() => undefined, false);
const subject = "c".repeat(32);
const traceId = "d".repeat(32);

let fake: FakeOpenai;
const logged: string[] = [];
/** Each one's timer can still fire, so a test does not leave records for the next to find. */
const alive: { flushObservability(): Promise<void> }[] = [];
const secrets = new Map([["OPENAI_API_KEY", "test-key"]]);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  fake = await startFakeOpenai();
});

afterAll(async () => {
  await fake.close();
  await client.close();
});

beforeEach(async () => {
  await Promise.all(alive.splice(0).map((one) => one.flushObservability()));
  fake.requests.length = 0;
  logged.length = 0;
  await client.exec(`
    ALTER TABLE audit_events DISABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads DISABLE TRIGGER USER;
    TRUNCATE audit_events, audit_chain_heads, audit_event_details, audit_subjects,
      audit_subject_keys, cost_ledger, cost_spend_windows, delivered_messages,
      message_sources, telemetry_spans, telemetry_points CASCADE;
    ALTER TABLE audit_events ENABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads ENABLE TRIGGER USER;
  `);
});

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

/** Made up, at a store that does not exist. */
const samplePurchase = {
  merchant: { name: "Sample Bistro", origin: "https://bistro.example" },
  items: [{ name: "Dinner voucher", quantity: 1, unitMinor: 4200 }],
  total: { amountMinor: 4200, currency: "USD" },
  context:
    "A dinner voucher from Sample Bistro, which the person chose after comparing two.",
  approvalHash: "a".repeat(64),
  idempotencyKey: "a".repeat(64),
  checkout: { checkoutUrl: "https://bistro.example/checkout" },
};

function plane(edits: Readonly<Record<string, JsonValue>> = {}) {
  const entries = {
    "stacks.test": {
      llm: { adapters: ["openai"], routes: { openai: openaiTable } },
      channel: {},
      search: ["test-search"],
      mail: ["test-mail"],
      payments: ["test-payments"],
      telemetry: ["db", "otlp"],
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
    ...edits,
  };
  const tree = Object.entries(entries).reduce<JsonValue>(
    (current, [path, value]) => setAtPath(current, path, value),
    controlPlaneTree(controlPlane)
  );
  const result = validateControlPlane(tree);
  if (!result.ok) throw new Error(result.issues.join("\n"));
  return result.plane;
}

interface TestAdapters {
  readonly mailCalls: { count: number };
  readonly paymentCalls: { count: number };
}

function testAdapters(counts: TestAdapters) {
  const search: AdapterFor<"search"> = defineAdapter({
    handling: testHandling("test-search", "search"),
    create: (deps) => ({
      async search(query, callCtl) {
        const response = await deps.fetch("https://search.example/q", {
          method: "POST",
          body: query.text,
          signal: callCtl.signal,
        });
        await response.body?.cancel();
        if (query.text === "a live feed") {
          return { hits: [], answer: "hazy, 18 to 30 C", latencyMs: 1 };
        }
        return {
          hits: [
            {
              url: "https://clinic.example/oncology?patient=1",
              title: query.text,
              snippet: query.text,
            },
          ],
          latencyMs: 1,
        };
      },
    }),
  });
  const mail: AdapterFor<"mail"> = defineAdapter({
    handling: testHandling("test-mail", "mail"),
    create: () => ({
      search(query) {
        counts.mailCalls.count += 1;
        const message = (id: string) => ({
          id,
          threadId: id,
          from: undefined,
          to: undefined,
          subject: query.text,
          date: undefined,
          messageId: undefined,
          snippet: query.text,
          labels: [],
        });
        return Promise.resolve([message("m1"), message("m2")]);
      },
      readThread: () => Promise.reject(new Error("not in this test")),
      organize: () => Promise.reject(new Error("not in this test")),
      draft: () => Promise.reject(new Error("not in this test")),
      send: () => Promise.reject(new Error("not in this test")),
    }),
  });
  const payments: AdapterFor<"payments"> = defineAdapter({
    handling: testHandling("test-payments", "payments"),
    paymentMode: "handoff",
    create: () => ({
      accepts: () => true,
      start() {
        counts.paymentCalls.count += 1;
        return Promise.resolve({
          kind: "pay_on_device" as const,
          url: "https://pay.example/1",
          what: "checkout" as const,
        });
      },
      status: () => Promise.reject(new Error("not in this test")),
      finish: () => Promise.reject(new Error("not in this test")),
      cancel: () => Promise.resolve(),
    }),
  });
  return [search, mail, payments];
}

/** The fake answers for the real vendor, and a search vendor is an empty 200. */
const toVendors = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname === "api.openai.com") return fake.fetch(input, init);
  return Promise.resolve(new Response("{}", { status: 200 }));
};

function composed(
  options: Partial<CompositionOptions> & {
    readonly edits?: Readonly<Record<string, JsonValue>>;
    readonly ledgerDown?: boolean;
    readonly registryExtra?: readonly AnyAdapterDefinition[];
  } = {}
) {
  const counts: TestAdapters = {
    mailCalls: { count: 0 },
    paymentCalls: { count: 0 },
  };
  const { edits, ledgerDown, registryExtra, ...rest } = options;
  const composition = createComposition({
    file: plane(edits),
    registry: [
      ...adapterRegistry,
      ...testAdapters(counts),
      ...(registryExtra ?? []),
    ],
    production: false,
    // The test words its own questions and texts as fixtures, which the gate holds here alone
    // (decision PRG95).
    measuredPrompts: fixturePrompts,
    now: Date.now,
    fetch: toVendors,
    readSignoffs: readEverySignoff,
    readEnv: (name) => secrets.get(name),
    onObservabilityError: (line) => logged.push(line),
    ledgerWriter: {
      append: async (event) => {
        if (ledgerDown) throw new Error("The ledger is down.");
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
    ...rest,
  });
  alive.push(composition);
  return { composition, counts, stack: composition.stackFor("us") };
}

function ctl(extra: Partial<Ctl> = {}): Ctl {
  return {
    market: "us",
    signal: new AbortController().signal,
    correlationHash: subject,
    trace: { traceId, turnKey: "turn-1" },
    ...extra,
  };
}

function driven(model: RuntimeModel) {
  // SAFETY: This test holds a real port, whose handle is a full language model.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design.
  return model as RouteLanguageModel;
}

const prompt = [{ role: "user", content: [{ type: "text", text: "hello" }] }];
const errorPart = z.looseObject({
  type: z.literal("error"),
  error: z.looseObject({ code: z.string() }),
});

async function streamOf(
  stack: ReturnType<typeof composed>["stack"],
  options: {
    readonly route?: "reply" | "coordinator";
    readonly call?: object;
    readonly ctl?: Ctl;
  } = {}
) {
  const binding = await stack.llm.runtimeModel(
    { route: options.route ?? "reply" },
    options.ctl ?? ctl()
  );
  const { stream } = await driven(binding.model).doStream({
    prompt,
    ...options.call,
  });
  const parts: { readonly type: string }[] = [];
  const errors: string[] = [];
  for await (const part of stream) {
    parts.push(part);
    const failure = errorPart.safeParse(part);
    if (failure.success) errors.push(failure.data.error.code);
  }
  return { parts, errors };
}

const offeringTool = {
  tools: [
    {
      type: "function",
      name: "gmail-send",
      description: "Send",
      inputSchema: { type: "object", properties: {} },
    },
    {
      type: "function",
      name: "web_search",
      description: "Search",
      inputSchema: { type: "object", properties: {} },
    },
  ],
};

/** A checked description, as a test may make one: the port's own type, never a cast. */
function described(text: string): text is SoundDescription {
  return text.length > 0;
}

const ledgerRows = () =>
  database.select().from(auditEvents).orderBy(asc(auditEvents.at));

describe("no row, no irreversible action", () => {
  const irreversibleTools = Object.entries(controlPlane.tools)
    .filter(([, entry]) => entry.effectClass === "irreversible")
    .map(([name]) => name);

  it("is about something", () => {
    expect(irreversibleTools).toEqual(
      expect.arrayContaining([
        "gmail-send",
        "calendar-create-event",
        "confirm_commitment",
        "delete_everything",
        "fill_from_vault",
        "fill_from_link",
      ])
    );
  });

  // Where this market has nothing behind a tool, the gate takes it off the request, and a model
  // that names it anyway is refused by name before the framework, with no intent row (FC7): it
  // never reaches the framework at all. Every tool the request did carry gets its row first.
  it.each(irreversibleTools)(
    "%s gets its row first, and reaches the framework only with one",
    async (name) => {
      const offering = {
        tools: [
          {
            type: "function",
            name,
            description: "Something that cannot be undone",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      };
      const up = composed();
      fake.script({ kind: "tool", name, args: "{}" });
      const written = await streamOf(up.stack, {
        route: "coordinator",
        call: offering,
      });
      const offered = JSON.stringify(
        fake.requests.at(-1)?.body.tools ?? []
      ).includes(`"${name}"`);
      await up.composition.flushObservability();
      const intent = (await ledgerRows()).find(
        (row) =>
          row.type === "action.irreversible_intent" && row.reasonCode === name
      );
      expect({
        reached: written.parts.some((part) => part.type === "tool-call"),
        errors: written.errors,
        traceId: intent?.traceId,
        subjectRef:
          intent === undefined ? undefined : intent.subjectRef !== null,
      }).toEqual(
        offered
          ? { reached: true, errors: [], traceId, subjectRef: true }
          : {
              reached: false,
              errors: ["llm.stream_broken"],
              traceId: undefined,
              subjectRef: undefined,
            }
      );

      const down = composed({ ledgerDown: true });
      fake.script({ kind: "tool", name, args: "{}" });
      const refused = await streamOf(down.stack, {
        route: "coordinator",
        call: offering,
      });
      expect(refused.parts.some((part) => part.type === "tool-call")).toBe(
        false
      );
      expect(refused.errors).toEqual(["llm.stream_broken"]);
    }
  );

  it("gives a new action a row of its own, even if a vendor uses its call id again", async () => {
    const { stack, composition } = composed();
    const twice = async (onTrace: string) => {
      // The same call id every time, as a vendor is free to send.
      fake.script({
        kind: "tool",
        name: "gmail-send",
        args: "{}",
        callId: "call_same",
      });
      await streamOf(stack, {
        route: "coordinator",
        call: offeringTool,
        ctl: ctl({ trace: { traceId: onTrace, turnKey: onTrace } }),
      });
    };
    await twice("c".repeat(32));
    await twice("d".repeat(32));
    await twice("d".repeat(32));
    await composition.flushObservability();
    const rows = (await ledgerRows()).filter(
      (row) => row.type === "action.irreversible_intent"
    );
    expect(
      rows
        .map((row) => String(row.traceId))
        .toSorted((a, b) => a.localeCompare(b))
    ).toEqual(["c".repeat(32), "d".repeat(32)]);
  });

  it("writes the row before the framework sees the tool call", async () => {
    const { stack, composition } = composed();
    fake.script({ kind: "tool", name: "gmail-send", args: '{"to":"a@b.c"}' });
    const { parts, errors } = await streamOf(stack, {
      route: "coordinator",
      call: offeringTool,
    });
    expect(errors).toEqual([]);
    expect(parts.some((part) => part.type === "tool-call")).toBe(true);
    await composition.flushObservability();
    const rows = await ledgerRows();
    expect(rows.map((row) => row.type)).toContain("action.irreversible_intent");
    const intent = rows.find(
      (row) => row.type === "action.irreversible_intent"
    );
    expect(intent?.reasonCode).toBe("gmail-send");
    expect(intent?.traceId).toBe(traceId);
    expect(intent?.effectClass).toBe("irreversible");
    expect(JSON.stringify(rows)).not.toContain("a@b.c");
  });

  it("a ledger that is down stops the call from ever reaching the framework", async () => {
    const { stack } = composed({ ledgerDown: true });
    fake.script({ kind: "tool", name: "gmail-send", args: '{"to":"a@b.c"}' });
    const { parts, errors } = await streamOf(stack, {
      route: "coordinator",
      call: offeringTool,
    });
    expect(parts.some((part) => part.type === "tool-call")).toBe(false);
    expect(errors).toEqual(["llm.stream_broken"]);
    expect(logged.join("\n")).toContain("action.irreversible_intent");
  });

  it("the same on a call that does not stream", async () => {
    const { stack } = composed({ ledgerDown: true });
    fake.script({
      kind: "json",
      body: {
        id: "resp_tool",
        object: "response",
        created_at: 1_793_796_392,
        status: "completed",
        error: null,
        incomplete_details: null,
        model: "gpt-6.1-sol",
        output: [
          {
            type: "function_call",
            id: "fc_1",
            call_id: "call_1",
            name: "gmail-send",
            arguments: "{}",
            status: "completed",
          },
        ],
        usage: {
          input_tokens: 5,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 2,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 7,
        },
      },
    });
    const binding = await stack.llm.runtimeModel(
      { route: "coordinator" },
      ctl()
    );
    await expect(
      driven(binding.model).doGenerate({ prompt, ...offeringTool })
    ).rejects.toBeInstanceOf(AuditUnavailableError);
  });

  it("a tool that only reads goes on with the ledger down", async () => {
    const { stack } = composed({ ledgerDown: true });
    fake.script({ kind: "tool", name: "web_search", args: '{"query":"x"}' });
    const { parts, errors } = await streamOf(stack, {
      route: "coordinator",
      call: offeringTool,
    });
    expect(errors).toEqual([]);
    expect(parts.some((part) => part.type === "tool-call")).toBe(true);
  });

  it("no link goes out for a purchase with no row", async () => {
    const { stack, counts } = composed({ ledgerDown: true });
    await expect(
      stack.payments.start("test-payments", samplePurchase, ctl())
    ).rejects.toBeInstanceOf(AuditUnavailableError);
    expect(counts.paymentCalls.count).toBe(0);
  });

  it("a purchase's amount and payee stay out of the chain", async () => {
    const { stack, counts } = composed();
    await stack.payments.start("test-payments", samplePurchase, ctl());
    expect(counts.paymentCalls.count).toBe(1);
    const rows = await ledgerRows();
    expect(rows.map((row) => row.type)).toEqual([
      "purchase.intent_created",
      "purchase.handoff_sent",
    ]);
    // A row's hashes, signatures and random ids are some 450 hex characters, and "4200" turns
    // up in those by chance about once in 150 runs. They are digests and say nothing, so the
    // amount is looked for in every other value a row holds, each read as written.
    const opaque = z
      .string()
      .regex(
        /^(?:[0-9a-f]{32,}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/u
      );
    const readable = rows.flatMap((row) =>
      Object.values(row).filter((value) => !opaque.safeParse(value).success)
    );
    expect(readable).toContain("purchase.intent_created");
    for (const value of readable) {
      const written =
        value instanceof Date ? value.toISOString() : String(value);
      expect(written).not.toContain("Sample");
      expect(written).not.toContain("4200");
      expect(written).not.toContain("42.00");
    }
    expect(rows[0]?.tier).toBe("R60");
    expect(await database.select().from(auditEventDetails)).toHaveLength(2);
  });
});

describe("a purchase", () => {
  it("is signed there and then, and not within the hour", async () => {
    const signed: string[] = [];
    const { stack } = composed({
      ledgerWriter: {
        append: async (event) => {
          signed.push(`row ${event.type}`);
          await appendAuditEvent(database, event, { keyring, now: Date.now });
        },
        afterPurchase: () => {
          signed.push("checkpoint");
        },
      },
    });
    await stack.payments.start("test-payments", samplePurchase, ctl());
    expect(signed).toEqual([
      "row purchase.intent_created",
      "checkpoint",
      "row purchase.handoff_sent",
      "checkpoint",
    ]);
  });

  it("nothing else asks for one", async () => {
    let checkpoints = 0;
    const { stack } = composed({
      ledgerWriter: {
        append: async (event) => {
          await appendAuditEvent(database, event, { keyring, now: Date.now });
        },
        afterPurchase: () => {
          checkpoints += 1;
        },
      },
    });
    await stack.mail.search(
      { access: { accessToken: "t" }, text: "x", maxResults: 5 },
      ctl()
    );
    expect(checkpoints).toBe(0);
  });
});

describe("a read that cannot be logged", () => {
  it("still answers, and is loud about the gap", async () => {
    const { stack, counts, composition } = composed({ ledgerDown: true });
    const found = await stack.mail.search(
      { access: { accessToken: "t" }, text: "invoice", maxResults: 5 },
      ctl()
    );
    expect(found).toHaveLength(2);
    expect(counts.mailCalls.count).toBe(1);
    expect(logged.join("\n")).toContain("connector.read");
    await composition.flushObservability();
    const gaps = await database
      .select({ name: telemetryPoints.name })
      .from(telemetryPoints)
      .where(sql`${telemetryPoints.name} = 'audit.gap_count'`);
    expect(gaps.length).toBeGreaterThan(0);
  });

  it("goes on the ledger once per turn per connector, with a count and no words", async () => {
    const { stack } = composed();
    await stack.mail.search(
      {
        access: { accessToken: "t" },
        text: "my biopsy results",
        maxResults: 5,
      },
      ctl()
    );
    await stack.mail.search(
      {
        access: { accessToken: "t" },
        text: "my biopsy results",
        maxResults: 5,
      },
      ctl()
    );
    const rows = await ledgerRows();
    const reads = rows.filter((row) => row.type === "connector.read");
    expect(reads).toHaveLength(1);
    expect(reads[0]?.itemCount).toBe(2);
    expect(reads[0]?.tier).toBe("R13");
    expect(JSON.stringify(rows)).not.toContain("biopsy");
  });
});

describe("the one accounting seam", () => {
  const costRows = async (composition: {
    flushObservability(): Promise<void>;
  }) => {
    await composition.flushObservability();
    return database.select().from(costLedger).orderBy(asc(costLedger.id));
  };

  it("prices what the vendor reported, per person, market, adapter and model", async () => {
    const { stack, composition } = composed();
    fake.script({ kind: "text", text: "hello" });
    await streamOf(stack);
    const [row] = await costRows(composition);
    expect(row).toMatchObject({
      subjectRef: subject,
      market: "us",
      adapter: "openai",
      model: "gpt-6.1-terra",
      route: "reply",
      traceId,
      inputTokens: 12,
      cachedTokens: 4,
      outputTokens: 3,
      attempt: "first",
      unknownReason: null,
    });
    // 8 fresh at $1 per million, 4 cached at $0.05, 3 out at $5, in millionths, rounded up.
    expect(row?.costMicros).toBe(Math.ceil(8 + 4 * 0.05 + 3 * 5));
  });

  it("does not undercount a sentinel's re-run: both runs were billed", async () => {
    const { stack, composition } = composed();
    fake.script(
      { kind: "text", text: "[[work]]" },
      { kind: "text", text: "answer" }
    );
    await streamOf(stack);
    expect(fake.requests).toHaveLength(2);
    const rows = await costRows(composition);
    expect(rows.map((row) => [row.attempt, row.model])).toEqual([
      ["sentinel", "gpt-6.1-terra"],
      ["rerun", "gpt-6.1-sol"],
    ]);
    expect(rows.every((row) => row.costMicros !== null)).toBe(true);
    const [day] = await database.select().from(costSpendWindows);
    expect(day?.knownMicros).toBeGreaterThanOrEqual(
      (rows[0]?.costMicros ?? 0) + (rows[1]?.costMicros ?? 0)
    );
  });

  it("the same when a call does not stream", async () => {
    const { stack, composition } = composed();
    fake.script(
      { kind: "text", text: "[[work]]" },
      { kind: "text", text: "answer" }
    );
    const binding = await stack.llm.runtimeModel({ route: "reply" }, ctl());
    await driven(binding.model).doGenerate({ prompt });
    const rows = await costRows(composition);
    expect(rows.map((row) => row.attempt)).toEqual(["sentinel", "rerun"]);
  });

  it("counts a retry as the billed call it was, and a refused one as nothing", async () => {
    const { stack, composition } = composed();
    fake.script(
      { kind: "http", status: 429 },
      { kind: "text", text: "answer" }
    );
    await streamOf(stack);
    const rows = await costRows(composition);
    expect(rows.map((row) => row.attempt)).toEqual(["retry"]);
  });

  it("a stream cut off is an unknown cost, and never nothing", async () => {
    const { stack, composition } = composed();
    fake.script({ kind: "broken_stream", text: "half an" });
    await streamOf(stack, { route: "coordinator", call: offeringTool });
    const rows = await costRows(composition);
    const broken = rows.find((row) => row.costMicros === null);
    expect(broken).toBeDefined();
    expect(broken?.unknownReason).toBeTruthy();
    const [window] = await database.select().from(costSpendWindows);
    expect(window?.unknownCalls).toBeGreaterThan(0);
  });

  it("a model nobody has a price for is an unknown cost", async () => {
    const { stack, composition } = composed({
      edits: {
        "markets.us.overrides": {
          llm: { routes: { openai: { reply: { model: "gpt-unlisted" } } } },
        },
      },
    });
    fake.script({ kind: "text", text: "hello" });
    await streamOf(stack);
    const [row] = await costRows(composition);
    expect(row?.model).toBe("gpt-unlisted");
    expect(row?.inputTokens).toBe(12);
    expect(row?.costMicros).toBeNull();
    expect(row?.unknownReason).toBe("unpriced");
  });

  it("a decision call off the main loop counts too", async () => {
    const { stack, composition } = composed();
    fake.script({
      kind: "json",
      body: {
        answers: [{ type: "choice", name: "route", choice: "chat" }],
        usage: {
          input_tokens: 100,
          input_tokens_details: { cached_tokens: 90 },
          output_tokens: 2,
        },
      },
    });
    await stack.llm.decide(
      {
        route: "triage",
        input: prompt.map(() => ({
          role: "user" as const,
          content: [{ type: "text" as const, text: "hi" }],
        })),
        questions: [
          testQuestion({
            id: "route",
            kind: "choice",
            prompt: "Which?",
            // A choice is two options at least, as a seed's is (decision PRG81).
            options: [{ value: "chat" }, { value: "work" }],
          }),
        ],
      },
      ctl()
    );
    const [row] = await costRows(composition);
    expect(row).toMatchObject({
      model: "gpt-6-luna",
      route: "triage",
      inputTokens: 100,
      outputTokens: 2,
      subjectRef: subject,
    });
    // Decisions charges its uncached input and its cache reads, and nothing for output
    // (observability plan 3.3.3, R4).
    expect(row?.costMicros).toBe(Math.ceil(10 * 0.1 + 90 * 0.01));
  });

  describe("a billed call that went wrong after it reached the vendor", () => {
    const failingOn = (answer: () => Response) => {
      const search: AdapterFor<"search"> = defineAdapter({
        handling: testHandling("test-search-failing", "search"),
        create: (deps) => ({
          async search(_query, callCtl) {
            const response = await deps.fetch("https://search.example/q", {
              signal: callCtl.signal,
            });
            // What an adapter does next with an answer it cannot read, or a refusal.
            await response.json();
            throw new Error("It could not be read.");
          },
        }),
      });
      return composed({
        registryExtra: [search],
        fetch: () => Promise.resolve(answer()),
        edits: { "stacks.test.search": ["test-search-failing"] },
      });
    };

    it("is unknown when the vendor answered and that answer could not be read", async () => {
      const { stack, composition } = failingOn(
        () => new Response("not json", { status: 200 })
      );
      await expect(stack.search.search({ text: "x" }, ctl())).rejects.toThrow(
        "JSON"
      );
      const [row] = await costRows(composition);
      expect(row).toMatchObject({
        adapter: "test-search-failing",
        costMicros: null,
        unknownReason: "usage_not_reported",
      });
    });

    it("is unknown when the vendor fell over part way", async () => {
      const { stack, composition } = failingOn(
        () => new Response("{}", { status: 503 })
      );
      await expect(stack.search.search({ text: "x" }, ctl())).rejects.toThrow(
        "It could not be read."
      );
      const [row] = await costRows(composition);
      expect(row?.unknownReason).toBe("vendor_unanswered");
    });

    it("is nothing when the vendor refused it, so a person's ceiling does not pay for that", async () => {
      const { stack, composition } = failingOn(
        () => new Response("{}", { status: 429 })
      );
      await expect(stack.search.search({ text: "x" }, ctl())).rejects.toThrow(
        "It could not be read."
      );
      expect(await costRows(composition)).toEqual([]);
    });
  });

  it("a billed call whose adapter says nothing about it is unknown, not free", async () => {
    const { stack, composition } = composed();
    await stack.search.search({ text: "anything" }, ctl());
    const [row] = await costRows(composition);
    expect(row).toMatchObject({
      adapter: "test-search",
      port: "search",
      costMicros: null,
      unknownReason: "usage_not_reported",
    });
  });
});

describe("a message we start", () => {
  const target = { channel: "telegram", address: "4242" } as const;
  const intent = { purpose: "reminder", idempotencyKey: "cold-1", text: "hi" };
  const token = "111:started-by-us";

  async function onTelegram(ledgerDown: boolean) {
    const telegram = await startFakeTelegram(token);
    const up = composed({
      ledgerDown,
      fetch: telegram.fetch,
      readEnv: (name) =>
        name === "TELEGRAM_BOT_TOKEN"
          ? token
          : name === "TELEGRAM_WEBHOOK_SECRET_TOKEN"
            ? "a-secret"
            : secrets.get(name),
      edits: {
        "stacks.test.channel": { telegram: ["telegram"] },
        "markets.us.channels.telegram.enabled": true,
        "markets.us.dataPolicy.namedExceptions": [
          "public-web",
          "abuse-carveout",
          "channel-platform",
        ],
      },
    });
    return { ...up, telegram };
  }

  // It can reach someone who did not ask and it cannot be called back, so the row comes first.
  it("is on the record before it goes", async () => {
    const { stack, composition, telegram } = await onTelegram(false);
    try {
      await stack.channel.initiate(target, intent, ctl());
      await composition.flushObservability();
      const row = (await ledgerRows()).find(
        ({ type }) => type === "send.proactive"
      );
      expect(row).toMatchObject({
        reasonCode: "reminder",
        effectClass: "irreversible",
        channel: "telegram",
      });
      expect(telegram.callsTo("sendMessage")).toHaveLength(1);
    } finally {
      await telegram.close();
    }
  });

  it("does not go when it could not be put on the record", async () => {
    const { stack, telegram } = await onTelegram(true);
    try {
      await expect(
        stack.channel.initiate(target, intent, ctl())
      ).rejects.toThrow("could not record");
      expect(telegram.callsTo("sendMessage")).toEqual([]);
    } finally {
      await telegram.close();
    }
  });
});

describe("offering the name the agent goes by", () => {
  it("has a row, as anything that lands on a phone does", async () => {
    const linq = await startFakeLinq({ apiKey: "a-linq-key" });
    try {
      const { stack, composition } = composed({
        fetch: linq.fetch,
        readEnv: (name) =>
          name === "LINQ_API_KEY"
            ? "a-linq-key"
            : name === "LINQ_WEBHOOK_SECRET"
              ? "a-secret"
              : secrets.get(name),
        edits: {
          "stacks.test.channel": { imessage: ["linq-imessage"] },
          "markets.us.channels.imessage.enabled": true,
          "markets.us.dataPolicy.namedExceptions": [
            "public-web",
            "abuse-carveout",
            "channel-platform",
          ],
        },
      });
      await stack.channel.shareIdentity?.(
        { channel: "imessage", conversationId: "chat-1" },
        ctl()
      );
      await composition.flushObservability();
      expect(await database.select().from(deliveredMessages)).toEqual([
        // An adapter's reason is its own words, and what is stored is a code. If this were
        // left as words the row would be refused, and every row written beside it lost.
        expect.objectContaining({
          kind: "share_identity",
          channel: "imessage",
          traceId,
          outcome: "skipped",
          reason: "no_contact_card_on_this_line",
        }),
      ]);
    } finally {
      await linq.close();
    }
  });
});

describe("what was read from the web", () => {
  it("is on someone's record once for a trace, and says what kind and not what was asked", async () => {
    const { stack, composition } = composed();
    await stack.search.search({ text: "my secret illness" }, ctl());
    await stack.search.search({ text: "my secret illness again" }, ctl());
    await composition.flushObservability();
    const reads = (await ledgerRows()).filter((row) => row.type === "web.read");
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({
      reasonCode: "search",
      effectClass: "read",
      actorKind: "agent",
    });
    expect(JSON.stringify(reads)).not.toContain("illness");
  });

  it("does not stop the read when the record cannot be written", async () => {
    const { stack } = composed();
    await client.exec(`ALTER TABLE audit_events RENAME TO audit_events_gone`);
    try {
      await expect(
        stack.search.search({ text: "anything" }, ctl())
      ).resolves.toBeDefined();
    } finally {
      await client.exec(`ALTER TABLE audit_events_gone RENAME TO audit_events`);
    }
  });
});

describe("a spend ceiling", () => {
  const spend = {
    ceilingMicros: 1000,
    window: "day",
    degradeAt: 0.5,
    degradeRoutes: { reply: "memory", coordinator: "memory" },
    unknownCallMicros: 400,
  };
  const withCeiling = { edits: { "markets.us.spend": spend } };

  async function spent(micros: number, unknownCalls = 0) {
    const at = Date.now();
    const start = Date.UTC(
      new Date(at).getUTCFullYear(),
      new Date(at).getUTCMonth(),
      new Date(at).getUTCDate()
    );
    await database.insert(costSpendWindows).values({
      subjectRef: subject,
      market: "us",
      windowStart: new Date(start),
      knownMicros: micros,
      unknownCalls,
    });
  }

  it("is nothing to a market that has none", async () => {
    const { composition } = composed();
    await spent(1_000_000);
    await composition.source.effective();
    // The US has a ceiling of its own since decision AB2, and New Zealand still has none.
    expect(await composition.meter.spendState("nz", subject)).toBe("ok");
  });

  it("near it, a turn degrades, and at it nothing that costs money runs", async () => {
    const { composition, stack } = composed(withCeiling);
    await composition.source.effective();
    expect(await composition.meter.spendState("us", subject)).toBe("ok");

    const { composition: near } = composed(withCeiling);
    await near.source.effective();
    await spent(600);
    expect(await near.meter.spendState("us", subject)).toBe("degrade");

    await client.exec(`UPDATE cost_spend_windows SET known_micros = 1000`);
    const { composition: over, stack: overStack } = composed(withCeiling);
    await over.source.effective();
    expect(await over.meter.spendState("us", subject)).toBe("ceiling");
    fake.script({ kind: "text", text: "hello" });
    await expect(streamOf(overStack)).rejects.toMatchObject({
      reason: "spend_ceiling",
    });
    expect(fake.requests).toHaveLength(0);
    await expect(
      overStack.search.search({ text: "x" }, ctl())
    ).rejects.toMatchObject({ code: "spend.ceiling" });
    await over.flushObservability();
    expect(
      (await ledgerRows()).some((row) => row.reasonCode === "spend.ceiling")
    ).toBe(true);
    expect(stack).toBeDefined();
  });

  it("cannot be spent past by calls nobody can price", async () => {
    const { composition } = composed(withCeiling);
    await composition.source.effective();
    await spent(300, 1);
    expect(await composition.meter.spendState("us", subject)).toBe("degrade");
    await client.exec(`UPDATE cost_spend_windows SET unknown_calls = 2`);
    const { composition: fresh } = composed(withCeiling);
    await fresh.source.effective();
    expect(await fresh.meter.spendState("us", subject)).toBe("ceiling");
  });

  describe("with another vendor next in the chain", () => {
    let otherVendorCalls = 0;
    const refuse = () => {
      otherVendorCalls += 1;
      return Promise.reject(new Error("That vendor is down too."));
    };
    const other: AdapterFor<"llm"> = defineAdapter({
      handling: testHandling("test-other-llm", "llm"),
      create: () => ({
        decide: () => Promise.reject(new Error("Not used here.")),
        complete: () => Promise.reject(new Error("Not used here.")),
        runtimeModel: () =>
          Promise.resolve({
            model: {
              specificationVersion: "v4",
              provider: "test-other",
              modelId: "test-other-model",
              supportedUrls: {},
              doGenerate: refuse,
              doStream: refuse,
            },
            modelContextWindowTokens: 1_000_000,
            reasoning: "none",
            modelOptions: { "test-other": {} },
          }),
      }),
    });
    const edits = (extra: Readonly<Record<string, JsonValue>> = {}) => ({
      ...extra,
      "stacks.test.llm": {
        adapters: ["openai", "test-other-llm"],
        routes: { openai: openaiTable, "test-other-llm": openaiTable },
      },
    });

    it("a vendor being down does move on, so the next test means something", async () => {
      otherVendorCalls = 0;
      const { stack } = composed({ registryExtra: [other], edits: edits() });
      fake.script({ kind: "http", status: 503 });
      await streamOf(stack).catch(() => undefined);
      expect(otherVendorCalls).toBeGreaterThan(0);
    });

    it("at the ceiling it does not, because the person is the limit and no vendor is", async () => {
      otherVendorCalls = 0;
      await spent(5000);
      const { stack } = composed({
        registryExtra: [other],
        edits: edits({ "markets.us.spend": spend }),
      });
      fake.script({ kind: "text", text: "hello" });
      await expect(streamOf(stack)).rejects.toMatchObject({
        reason: "spend_ceiling",
      });
      expect(fake.requests).toHaveLength(0);
      expect(otherVendorCalls).toBe(0);
    });
  });

  describe("for what reaches a vendor on its own client", () => {
    const browserAdapter: AdapterFor<"browser"> = defineAdapter({
      handling: testHandling("test-browser", "browser"),
      create: () => {
        throw new Error("This one is reached on its own client.");
      },
    });
    const withBrowser = (more: Readonly<Record<string, JsonValue>> = {}) => ({
      registryExtra: [browserAdapter],
      edits: {
        "stacks.test.browser": ["test-browser"],
        "markets.us.spend": spend,
        ...more,
      },
    });

    it("runs, with a span and a cost row that says nobody knows what it cost", async () => {
      const { stack, composition } = composed(withBrowser());
      let ran = 0;
      await expect(
        stack.throughOwnClient("browser", "test-browser", ctl(), () => {
          ran += 1;
          return Promise.resolve("done");
        })
      ).resolves.toBe("done");
      expect(ran).toBe(1);
      await composition.flushObservability();
      const costs = await database.select().from(costLedger);
      expect(costs).toHaveLength(1);
      expect(costs[0]).toMatchObject({
        port: "browser",
        adapter: "test-browser",
        subjectRef: subject,
        costMicros: null,
        traceId,
      });
      expect(costs[0]?.unknownReason).toBeTruthy();
      const spans = await database.select().from(telemetrySpans);
      expect(spans.map((span) => span.name)).toContain("browser.step");
    });

    it("a call that failed may still have been billed, so it counts too", async () => {
      const { stack, composition } = composed(withBrowser());
      await expect(
        stack.throughOwnClient("browser", "test-browser", ctl(), () =>
          Promise.reject(new Error("The vendor went away."))
        )
      ).rejects.toThrow("The vendor went away.");
      await composition.flushObservability();
      const [row] = await database.select().from(costLedger);
      expect(row?.unknownReason).toBe("vendor_unanswered");
    });

    it("at the ceiling it never starts", async () => {
      await spent(5000);
      const { stack } = composed(withBrowser());
      let ran = 0;
      await expect(
        stack.throughOwnClient("browser", "test-browser", ctl(), () => {
          ran += 1;
          return Promise.resolve();
        })
      ).rejects.toMatchObject({ code: "spend.ceiling" });
      expect(ran).toBe(0);
    });

    it("a kill reaches it, on the very next call", async () => {
      const { stack } = composed(
        withBrowser({ "adapters.test-browser": { enabled: false } })
      );
      let ran = 0;
      await expect(
        stack.throughOwnClient("browser", "test-browser", ctl(), () => {
          ran += 1;
          return Promise.resolve();
        })
      ).rejects.toBeInstanceOf(PortDeniedError);
      expect(ran).toBe(0);
    });
  });

  describe("for made sound, billed by the second on our key (AFB1)", () => {
    let soundCalls = 0;
    const sound: AdapterFor<"sound"> = defineAdapter({
      handling: testHandling("test-sound", "sound", {
        features: { soundMaking: {} },
      }),
      create: (deps) => {
        // What the real adapter does when the answer is cut off before it can say what it used.
        const made = async (callCtl: Ctl) => {
          soundCalls += 1;
          const response = await deps.fetch("https://sound.example/make", {
            method: "POST",
            signal: callCtl.signal,
          });
          await response.body?.cancel();
          throw new Error("The sound was cut off.");
        };
        return {
          soundEffect: (_request, callCtl) => made(callCtl),
          music: (_request, callCtl) => made(callCtl),
          isolateVoice: (_request, callCtl) => made(callCtl),
        };
      },
    });
    const withSound = (more: Readonly<Record<string, JsonValue>> = {}) => ({
      registryExtra: [sound],
      edits: {
        "stacks.test.sound": ["test-sound"],
        "markets.us.features.soundMaking": true,
        ...more,
      },
    });
    const asked = "a door creaking open";
    if (!described(asked)) throw new Error("empty");
    const request = { prompt: asked, seconds: 2 };

    it("at the ceiling it never starts, and says so on the ledger", async () => {
      soundCalls = 0;
      await spent(5000);
      const { stack, composition } = composed(
        withSound({ "markets.us.spend": spend })
      );
      await expect(
        stack.sound.soundEffect(request, ctl())
      ).rejects.toMatchObject({ code: "spend.ceiling" });
      expect(soundCalls).toBe(0);
      await composition.flushObservability();
      expect(
        (await ledgerRows()).some((row) => row.reasonCode === "spend.ceiling")
      ).toBe(true);
    });

    it("a call that reached the vendor and was cut off is an unknown speech row", async () => {
      const { stack, composition } = composed(withSound());
      await expect(stack.sound.soundEffect(request, ctl())).rejects.toThrow(
        "The sound was cut off."
      );
      await composition.flushObservability();
      const [row] = await database.select().from(costLedger);
      expect(row).toMatchObject({
        port: "sound",
        adapter: "test-sound",
        kind: "speech",
        costMicros: null,
      });
      expect(row?.unknownReason).toBeTruthy();
    });
  });

  it("does not stop someone else, or anyone with no subject", async () => {
    const { composition } = composed(withCeiling);
    await composition.source.effective();
    await spent(1000);
    expect(await composition.meter.spendState("us", "f".repeat(32))).toBe("ok");
    expect(await composition.meter.spendState("us", undefined)).toBe("ok");
  });

  it("a stored row can lower a ceiling, and cannot raise or remove one", async () => {
    const withRow = (path: string, value: JsonValue) =>
      composed({
        edits: { "markets.us.spend": spend },
        readDbOverrides: () => Promise.resolve([{ path, value }]),
      }).composition;
    const lowered = withRow("markets.us.spend.ceilingMicros", 500);
    expect(
      (await lowered.source.effective()).plane.markets.us?.spend?.ceilingMicros
    ).toBe(500);
    const raised = withRow("markets.us.spend.ceilingMicros", 5000);
    expect(
      (await raised.source.effective()).plane.markets.us?.spend?.ceilingMicros
    ).toBe(1000);
    const loosened = withRow("markets.us.spend.unknownCallMicros", 0);
    expect(
      (await loosened.source.effective()).plane.markets.us?.spend
        ?.unknownCallMicros
    ).toBe(400);
  });
});

describe("spans", () => {
  it("name each external call: adapter, host, duration, outcome, and no query", async () => {
    const { stack, composition } = composed();
    await stack.search.search({ text: "my secret illness" }, ctl());
    await composition.flushObservability();
    const spans = await database.select().from(telemetrySpans);
    const search = spans.find((span) => span.name === "search.query");
    expect(search).toMatchObject({ traceId, outcome: "ok" });
    expect(search?.attributes).toMatchObject({
      adapter: "test-search",
      host: "search.example",
      market: "us",
      source_count: 1,
    });
    expect(search?.durationMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(spans)).not.toContain("secret illness");
  });

  it("say how many a connector read, by order of magnitude", async () => {
    const { stack, composition } = composed();
    await stack.mail.search(
      { access: { accessToken: "t" }, text: "x", maxResults: 5 },
      ctl()
    );
    await composition.flushObservability();
    const [span] = await database
      .select()
      .from(telemetrySpans)
      .where(sql`${telemetrySpans.name} = 'connector.call'`);
    expect(span?.attributes.items_bucket).toBe("1_10");
  });

  it("carry tokens and cost on a model call", async () => {
    const { stack, composition } = composed();
    fake.script({ kind: "text", text: "hello" });
    await streamOf(stack);
    await composition.flushObservability();
    const [span] = await database
      .select()
      .from(telemetrySpans)
      .where(sql`${telemetrySpans.name} = 'model.call'`);
    expect(span?.attributes).toMatchObject({
      adapter: "openai",
      model: "gpt-6.1-terra",
      route: "reply",
      input_tokens: 12,
      output_tokens: 3,
      cached_tokens: 4,
    });
    expect(span?.attributes.cost_micros).toBeGreaterThan(0);
    expect(span?.attributes.provider_response_id).toBe("resp_fake");
    expect(span?.attributes.host).toBe("api.openai.com");
  });

  it("a read's source is a keyed hash, and a browsed host never appears", async () => {
    const { stack, composition } = composed();
    await stack.search.search({ text: "x" }, ctl());
    await composition.flushObservability();
    const sources = await database.select().from(messageSources);
    expect(sources).toHaveLength(1);
    expect(sources[0]?.sourceKind).toBe("web");
    expect(sources[0]?.sourceRef).toMatch(/^[a-f0-9]{32}$/u);
    const all = JSON.stringify([
      sources,
      await database.select().from(telemetrySpans),
    ]);
    expect(all).not.toContain("clinic");
    expect(all).not.toContain("oncology");
  });

  it("an answer with no address is a source too, as a keyed hash", async () => {
    const { stack, composition } = composed();
    await stack.search.search({ text: "a live feed" }, ctl());
    await composition.flushObservability();
    const sources = await database.select().from(messageSources);
    expect(sources).toHaveLength(1);
    expect(sources[0]?.sourceRef).toMatch(/^[a-f0-9]{32}$/u);
    expect(JSON.stringify(sources)).not.toContain("hazy");
  });

  it("drop and count an attribute off the list, or a value that could hold words", async () => {
    const { composition } = composed();
    composition.telemetry.span({
      traceId,
      name: "turn",
      startedAt: Date.now(),
      durationMs: 1,
      outcome: "ok",
      attributes: {
        market: "us",
        prompt: "tell me about my divorce",
        adapter: "two words with spaces",
      },
    });
    await composition.flushObservability();
    const [span] = await database.select().from(telemetrySpans);
    expect(span?.attributes).toEqual({ market: "us" });
    const metrics = await database.select().from(telemetryPoints);
    expect(metrics.map((point) => point.name).toSorted()).toEqual([
      "telemetry.content_canary",
      "telemetry.unknown_attribute",
    ]);
    expect(
      metrics.map((point) => JSON.stringify(point.labels)).join()
    ).not.toContain("divorce");
  });

  it("drop a label off the list the same way", async () => {
    const { composition } = composed();
    composition.telemetry.metric("turn.delivered", 5, {
      market: "us",
      user: "person-1",
      channel: "has words in it",
    });
    await composition.flushObservability();
    const metrics = await database.select().from(telemetryPoints);
    const delivered = metrics.find((point) => point.name === "turn.delivered");
    expect(delivered?.labels).toEqual({ market: "us" });
    expect(
      metrics.map((point) => JSON.stringify(point.labels)).join()
    ).not.toContain("person-1");
  });

  it("an outage in the database costs records and never a turn, and they go round again", async () => {
    let down = true;
    const { composition } = composed({
      telemetrySink: {
        writeSpans: (spans) =>
          down
            ? Promise.reject(new Error("down"))
            : writeSpans(database, spans),
        writeMetrics: (points) =>
          down
            ? Promise.reject(new Error("down"))
            : writeMetricPoints(database, points),
      },
    });
    composition.telemetry.span({
      traceId,
      name: "turn",
      startedAt: Date.now(),
      durationMs: 1,
      outcome: "ok",
    });
    await composition.telemetry.flush();
    expect(logged.join("\n")).toContain("[telemetry]");
    expect(await database.select().from(telemetrySpans)).toHaveLength(0);
    down = false;
    await composition.telemetry.flush();
    expect(await database.select().from(telemetrySpans)).toHaveLength(1);
  });
});

describe("a composition given nowhere to write", () => {
  it("holds nothing and tries nothing, so an old one in a process costs nothing", async () => {
    const world = vi.fn<() => Promise<PolicyWorld>>();
    const hub = createTelemetryHub({
      discard: true,
      now: Date.now,
      world,
      port: () => {
        throw new Error("No adapter should be asked.");
      },
    });
    hub.span({
      traceId,
      name: "turn",
      startedAt: Date.now(),
      durationMs: 1,
      outcome: "ok",
    });
    hub.metric("turn.delivered", 1);
    await hub.flush();
    expect(world).not.toHaveBeenCalled();
  });
});

describe("the otlp adapter, through policy", () => {
  const collected: string[] = [];
  const toCollector = async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit
  ) => {
    const { hostname } = new URL(input instanceof Request ? input.url : input);
    if (hostname === "collector.example") {
      collected.push(await new Response(init?.body).text());
      return new Response(null, { status: 200 });
    }
    return toVendors(input, init);
  };
  const withCollector = (attested: boolean) =>
    composed({
      fetch: toCollector,
      readEnv: (name) =>
        name === "TELEMETRY_OTLP_ENDPOINT"
          ? "https://collector.example"
          : secrets.get(name),
      edits: attested
        ? {
            attestations: {
              ...controlPlane.attestations,
              "otlp-collector-reviewed": {
                checked: "Checked for this test",
                value: "Yes",
                by: "The test",
                at: "2026-11-04",
              },
            },
          }
        : {},
    });

  function emit(composition: ReturnType<typeof composed>["composition"]) {
    composition.telemetry.span({
      traceId,
      name: "model.call",
      startedAt: Date.now(),
      durationMs: 1,
      outcome: "ok",
      attributes: { market: "us", model: "gpt-6.1-terra" },
    });
  }

  it("sends nothing to a collector nobody has attested to", async () => {
    collected.length = 0;
    const { composition } = withCollector(false);
    emit(composition);
    await composition.flushObservability();
    expect(collected).toEqual([]);
    expect(await database.select().from(telemetrySpans)).toHaveLength(1);
  });

  it("sends it once it is attested, and our own database still has it", async () => {
    collected.length = 0;
    const { composition } = withCollector(true);
    emit(composition);
    await composition.flushObservability();
    expect(collected.join("")).toContain("chat gpt-6.1-terra");
    expect(await database.select().from(telemetrySpans)).toHaveLength(1);
  });

  it("a kill stops it at once, however recently the list of adapters was worked out", async () => {
    collected.length = 0;
    let stored: readonly {
      readonly path: string;
      readonly value: JsonValue;
    }[] = [];
    const { composition } = composed({
      fetch: toCollector,
      readEnv: (name) =>
        name === "TELEMETRY_OTLP_ENDPOINT"
          ? "https://collector.example"
          : secrets.get(name),
      readDbOverrides: () => Promise.resolve(stored),
      edits: {
        attestations: {
          ...controlPlane.attestations,
          "otlp-collector-reviewed": {
            checked: "Checked for this test",
            value: "Yes",
            by: "The test",
            at: "2026-11-04",
          },
        },
      },
    });
    emit(composition);
    await composition.flushObservability();
    expect(collected.join("")).toContain("chat gpt-6.1-terra");

    collected.length = 0;
    stored = [{ path: "adapters.otlp.enabled", value: false }];
    await composition.source.refresh();
    emit(composition);
    await composition.flushObservability();
    expect(collected).toEqual([]);
    // Our own record of it is still there.
    expect(await database.select().from(telemetrySpans)).toHaveLength(2);
  });

  it("does not send what belongs to no market anywhere but the cell", async () => {
    collected.length = 0;
    const { composition } = withCollector(true);
    composition.telemetry.span({
      traceId,
      name: "webhook.verify",
      startedAt: Date.now(),
      durationMs: 1,
      outcome: "denied",
    });
    await composition.flushObservability();
    expect(collected.join("")).not.toContain("webhook.verify");
    expect(await database.select().from(telemetrySpans)).toHaveLength(1);
  });
});
