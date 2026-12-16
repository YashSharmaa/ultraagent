/**
 * The founders' line when their replies move to OpenAI (decision BM4): a reply on the founders'
 * stack that OpenRouter cannot answer goes to OpenAI, one point is counted with fixed codes, and
 * the alert job's next minute pages AL22 once, in plain words filled with those codes alone, so the
 * founders can top up or fix it. A second move for the same reason while it fires says nothing new;
 * three quiet hours clear it. The real composition, gate and adapters against a fake OpenRouter and
 * a fake OpenAI, and the real alert job on real SQL (PGlite with the tree's schema), on the real
 * config with the founders switched on, which the file leaves off by their choice (BM10;
 * `tests/helpers/founders-on-opus.ts`). Made-up keys.
 */
import { PGlite } from "@electric-sql/pglite";
import { streamText } from "ai";
import type { LanguageModel } from "ai";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createAlertJobs, routeMoveScope } from "@compose/alerts";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import { alertRules } from "@config/settings";
import { alertLine } from "@core/proactive/operators";
import type { RuntimeModel } from "@core/ports/llm";
import { routeMoveReasons } from "@core/telemetry/moves";
import {
  opsAlertEvents,
  opsAlertRuns,
  opsAlertStates,
} from "@db/schema/alerts";
import { telemetryPoints } from "@db/schema/audit";
import { alertQueries } from "@db/services/alerts";
import type { FoundersCounts } from "@db/services/founders";
import { writeMetricPoints } from "@db/services/telemetry";
import { readEverySignoff } from "@tests/helpers/compliance";
import { errorResponse } from "@tests/helpers/fake-openrouter";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai } from "@tests/helpers/fake-openai";
import { foundersOnOpus } from "@tests/helpers/founders-on-opus";
import { applyTreeSchema } from "@tests/helpers/living-world";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const minute = 60_000;

const quietCounts: FoundersCounts = {
  failedJobs: 0,
  failedTraces: [],
  brokenTurns: [],
  stopReasons: [],
  judgeRefused: 0,
  replyP90Ms: undefined,
  replies: 0,
  spentMicros: 0,
  accountsOverSpend: 0,
  spendAboveMicros: 500_000,
  unpricedCalls: 0,
  turns: 0,
  toolCalls: 0,
  topWork: [],
};

let openai: FakeOpenai;

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
  openai = await startFakeOpenai();
  openai.script({ kind: "text", text: "from openai" });
});

afterAll(async () => {
  await openai.close();
  await pglite.close();
});

beforeEach(async () => {
  await Promise.all(
    [opsAlertEvents, opsAlertStates, opsAlertRuns, telemetryPoints].map(
      (table) => testDb.delete(table)
    )
  );
});

/** OpenRouter out of credit, OpenAI answering behind it. */
const toVendors: typeof fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname === "openrouter.ai") {
    return Promise.resolve(
      errorResponse(402, "Insufficient credits. Add more credits.")
    );
  }
  if (hostname === "api.openai.com") return openai.fetch(input, init);
  return Promise.reject(new Error(`Nothing should reach ${hostname}.`));
};

const keys = new Map([
  ["OPENROUTER_API_KEY", "made-up-openrouter-key"],
  ["OPENAI_API_KEY", "made-up-openai-key"],
]);

const plane = foundersOnOpus({
  "attestations.openrouter-no-logging": {
    checked: "OpenRouter settings, Observability",
    value: "Off",
    by: "This test",
    at: "2026-11-14",
  },
});

function driven(model: RuntimeModel) {
  // SAFETY: A composed stack's handle is a full language model behind a narrow port type.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only a holder of the real stack can look inside.
  return model as Exclude<LanguageModel, string>;
}

/** One founder's reply in India at `internal`, as their bot drives it, its points on real SQL. */
async function oneReply() {
  const composition = createComposition({
    file: plane,
    registry: adapterRegistry,
    production: false,
    now: Date.now,
    fetch: toVendors,
    readEnv: (name) => keys.get(name),
    readSignoffs: readEverySignoff,
    readDbOverrides: () =>
      Promise.resolve([{ path: "markets.in.status", value: "internal" }]),
    telemetrySink: {
      writeSpans: () => Promise.resolve(),
      writeMetrics: (points) => writeMetricPoints(testDb, points),
    },
  });
  const binding = await composition
    .stackFor("in", { asDeployment: true })
    .llm.runtimeModel(
      { route: "reply" },
      { market: "in", signal: new AbortController().signal }
    );
  const text = await streamText({
    model: driven(binding.model),
    prompt: "hi",
    maxRetries: 0,
  }).text;
  await composition.flushObservability();
  return text;
}

function job() {
  let now = Date.now();
  const jobs = createAlertJobs({
    queries: {
      ...alertQueries(testDb),
      foundersCounts: () => Promise.resolve(quietCounts),
    },
    rules: alertRules,
    plane: () => Promise.resolve(plane),
    budgets: {},
    onAccountFailure: () => undefined,
    mail: () => Promise.resolve(undefined),
    operatorAddresses: () => Promise.resolve([]),
    productName: "Agent",
    now: () => now,
    log: () => undefined,
  });
  return {
    tick: (at: number) => {
      now = at;
      return jobs.tick();
    },
  };
}

const eventRow = z.object({
  rule: z.string(),
  scope: z.string(),
  kind: z.enum(["fired", "escalated", "repeated", "cleared"]),
  severity: z.enum(["page", "ticket"]),
  value: z.number().nullable(),
});

async function al22() {
  return (await testDb.select().from(opsAlertEvents))
    .map((row) => eventRow.parse(row))
    .filter((row) => row.rule === "AL22");
}

describe("AL22: the founders hear their replies moved, once, and why (BM4)", () => {
  it("pages on the alert job's next minute after a reply moved, in codes and fixed words alone", async () => {
    expect(await oneReply()).toBe("from openai");
    const start = Date.now();
    await job().tick(start);
    const [fired, ...more] = await al22();
    expect(more).toEqual([]);
    expect(fired).toEqual({
      rule: "AL22",
      scope: "route:reply.openrouter.openai.out_of_credit",
      kind: "fired",
      severity: "page",
      value: 1,
    });
    expect(
      alertLine({
        rule: "AL22",
        name: "route_moved",
        severity: "page",
        kind: "fired",
        scope: fired?.scope ?? "",
        value: fired?.value ?? undefined,
        valueKind: "count",
      })
    ).toBe(
      "Operator alert AL22, a route moved to its fallback (page): reply calls moved off the openrouter adapter to the openai adapter: its vendor says the credit has run out (out_of_credit). Nothing is lost: each answered there. Top up the account, and calls move back. More: pnpm ctl alerts."
    );
  });

  it("says nothing new while the same cause holds, and clears after three quiet hours", async () => {
    await oneReply();
    const start = Date.now();
    const alerts = job();
    await alerts.tick(start);
    await oneReply();
    await alerts.tick(start + minute);
    await oneReply();
    await alerts.tick(start + 10 * minute);
    expect((await al22()).map((event) => event.kind)).toEqual(["fired"]);
    // Past the window the moves stop counting; it clears 180 quiet minutes on, and not before.
    await alerts.tick(start + 20 * minute);
    await alerts.tick(start + 199 * minute);
    expect((await al22()).map((event) => event.kind)).toEqual(["fired"]);
    await alerts.tick(start + 200 * minute);
    expect((await al22()).map((event) => event.kind)).toEqual([
      "fired",
      "cleared",
    ]);
  });
});

describe("AL22's scope", () => {
  it("is a code for every reason, with the adapter that answered where it fits, and without it where not", () => {
    for (const reason of routeMoveReasons) {
      expect(
        routeMoveScope({
          route: "reply",
          adapter: "openrouter",
          result: "openai",
          kind: reason,
        })
      ).toBe(`route:reply.openrouter.openai.${reason}`);
    }
    const long = routeMoveScope({
      route: "browserWorker",
      adapter: "bedrock-anthropic-eu",
      result: "azure-openai-eu",
      kind: "no_private_endpoint",
    });
    expect(long).toBe(
      "route:browserworker.bedrock-anthropic-eu.no_private_endpoint"
    );
  });
});
