/**
 * The cost meter on real SQL, after the fault of 2026-11-28 (v0.33.19.1, decisions CMC1 to CMC5).
 * The relay's route held a `+` (`managed-other+proxy`), which `cost_daily`'s code check refuses, and
 * the refused row stood first in every try after it, so no cost row was written again and no
 * ceiling read real spend. Proved here on the tree's own migrations:
 *
 * - every route a cost row can carry is one `cost_daily`'s own check takes: each form `routeOf`
 *   makes and every model route, from every place the source makes one (read with the TypeScript
 *   parser), and a new place fails here until it is reviewed below;
 * - the live sequence, a reply, a relayed Outlook read and another reply, is written whole, the
 *   read at its price;
 * - a row the database refuses for its own data is set aside and counted once, and the rows behind
 *   it are written;
 * - the meter's own check refuses a code exactly when the database's does, before the write.
 *
 * Made-up people only.
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import {
  appCallRoutes,
  priceClassOf,
  routeOf,
} from "@adapters/apps/composio/prices";
import { createMeter } from "@compose/metering";
import type { CostLedgerRow } from "@compose/metering";
import { adapterRegistry } from "@compose/registry";
import type { TelemetryHub } from "@compose/telemetry";
import { llmRouteSchema } from "@core/control-plane/types";
import { screenRoute } from "@core/ports/content-screen";
import type { CallUsage, Ctl } from "@core/ports/common";
import { costLedger } from "@db/schema/audit";
import { costDaily } from "@db/schema/costs";
import { recordCost } from "@db/services/cost";
import type { CostRow } from "@db/services/cost";
import { treeFiles } from "../source/tree-files";
import { moneyDatabase, ref } from "./fixtures";

const { client, database, ready } = moneyDatabase();
// The first refused row on a live host, 2026-11-28 03:52:18 UTC.
const at = Date.parse("2026-11-28T03:52:18Z");

beforeAll(async () => {
  await ready;
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await database.execute(
    sql`TRUNCATE cost_ledger, cost_daily, cost_spend_windows, usage_accounts`
  );
});

function call(extra: Partial<CostRow> = {}): CostRow {
  return {
    at,
    market: "au",
    port: "llm",
    adapter: "openai",
    kind: "model",
    model: "gpt-6.1-terra",
    route: "reply",
    attempt: "first",
    inputTokens: 1000,
    outputTokens: 100,
    costMicros: 1500,
    windowStarts: [],
    ...extra,
  };
}

async function routesOnTheDay() {
  const rows = await database
    .select({ route: costDaily.route, known: costDaily.knownMicros })
    .from(costDaily);
  return new Map(rows.map((row) => [row.route, row.known]));
}

async function ledgerRows() {
  const [row] = await database
    .select({ count: sql<string>`count(*)` })
    .from(costLedger);
  return Number(row?.count);
}

/** The meter as the stack builds it, writing through the real `recordCost`. */
function meterOnTheDatabase() {
  const refused: string[] = [];
  const errors: unknown[] = [];
  const telemetry: TelemetryHub = {
    newTraceId: () => "0".repeat(32),
    newSpanId: () => "0".repeat(16),
    span: () => undefined,
    metric: () => undefined,
    flush: () => Promise.resolve(),
  };
  const meter = createMeter({
    now: () => at,
    telemetry,
    pricing: (adapter) =>
      adapterRegistry.find((definition) => definition.id === adapter)?.pricing,
    write: (row: CostLedgerRow) => recordCost(database, row),
    onError: (cause) => {
      errors.push(cause);
    },
    onRefused: (reason) => {
      refused.push(reason);
    },
    spendConfig: () => undefined,
  });
  return { meter, refused, errors };
}

const ctl: Ctl = {
  market: "au",
  signal: new AbortController().signal,
  correlationHash: ref("c"),
  trace: {
    traceId: "a".repeat(32),
    turnKey: "turn-1",
    work: "turn.reply",
    population: "founder",
  },
};

const reply: CallUsage = {
  kind: "model",
  state: "finished",
  model: "gpt-6.1-terra",
  route: "reply",
  attempt: "first",
  inputTokens: 1000,
  outputTokens: 100,
  costMicros: 1500,
};

/** Every usage kind, so a new one is named here before it compiles (the census reads these). */
const usageKinds = {
  model: true,
  transcribe: true,
  speech: true,
  search: true,
  message: true,
  browser: true,
  image: true,
  compute: true,
  "app-call": true,
} satisfies Record<CallUsage["kind"], true>;

/**
 * Every form a reviewed place can make. `routeOf`'s are each price class alone, relayed, under the
 * proof and both (CMC2); `request.route` and `runtime.route` are typed `LlmRoute`.
 */
const formsOf = {
  appCall: appCallRoutes(),
  model: llmRouteSchema.options,
  // The content screen's own guard calls, which serve no model route of the turn's (BW25).
  screen: [screenRoute],
} as const;

/**
 * Each place production code makes a usage's route, by file: the route's expression at each place,
 * and which forms it can take (CMC3). A place not listed fails below until it is reviewed here, and
 * so does an entry nothing uses any more.
 */
const producers = {
  // `accountFor`'s route and a call's price, each made by `routeOf`.
  "adapters/apps/composio/port.ts": {
    routes: ["route", "route"],
    forms: "appCall",
  },
  // The relay's price and its row, each `routeOf(…, true)` (OLK6).
  "adapters/apps/composio/relay/port.ts": {
    routes: ["route", "route"],
    forms: "appCall",
  },
  // A quick decision's route.
  "adapters/llm/openai/port.ts": { routes: ["request.route"], forms: "model" },
  "adapters/llm/typesafe/port.ts": {
    routes: ["request.route"],
    forms: "model",
  },
  // Each guard of the content screen, on the meter's label for the screen (BW25).
  "adapters/content-screen/openai-guard/port.ts": {
    routes: ["screenRoute"],
    forms: "screen",
  },
  "adapters/content-screen/typesafe-jev/port.ts": {
    routes: ["screenRoute"],
    forms: "screen",
  },
  // The route model's own.
  "core/ports/llm-route/model.ts": {
    routes: ["runtime.route"],
    forms: "model",
  },
} as const satisfies Record<
  string,
  { readonly routes: readonly string[]; readonly forms: keyof typeof formsOf }
>;

const production = [
  "agent",
  "app",
  "web",
  "core",
  "adapters",
  "compose",
  "db",
  "shared",
  "config",
  "instrumentation.ts",
  "proxy.ts",
];

const kinds: ReadonlySet<string> = new Set(Object.keys(usageKinds));
const states: ReadonlySet<string> = new Set(["finished", "abandoned"]);

function literalOf(
  property: ts.PropertyAssignment | ts.ShorthandPropertyAssignment | undefined
) {
  return property !== undefined &&
    ts.isPropertyAssignment(property) &&
    ts.isStringLiteral(property.initializer)
    ? property.initializer.text
    : undefined;
}

/** Each route expression on a usage (an object with a usage's `kind` or `state` and a `route`). */
function routesMadeIn(file: string) {
  const text = readFileSync(file, "utf8");
  if (!text.includes("route")) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const named = new Map<
        string,
        ts.PropertyAssignment | ts.ShorthandPropertyAssignment
      >();
      for (const property of node.properties) {
        if (
          (ts.isPropertyAssignment(property) ||
            ts.isShorthandPropertyAssignment(property)) &&
          ts.isIdentifier(property.name)
        ) {
          named.set(property.name.text, property);
        }
      }
      const route = named.get("route");
      const kind = literalOf(named.get("kind"));
      const state = literalOf(named.get("state"));
      const usage =
        (kind !== undefined && kinds.has(kind)) ||
        (state !== undefined && states.has(state));
      if (route !== undefined && usage) {
        found.push(
          ts.isPropertyAssignment(route)
            ? route.initializer.getText(source)
            : route.name.getText(source)
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("every route a cost row can carry (CMC2, CMC3)", () => {
  it("is made only where it is reviewed here", () => {
    const made = Object.fromEntries(
      treeFiles(...production)
        .filter(
          (file) =>
            /\.tsx?$/u.test(file) &&
            !/\.test\.tsx?$/u.test(file) &&
            // A test's own folder, `tests/` or the web app's `_tests/`, holds fixtures, not producers.
            !/(?:^|\/)_?tests\//u.test(file)
        )
        .flatMap((file) => {
          const routes = routesMadeIn(file);
          return routes.length === 0
            ? []
            : [[file, routes.toSorted()] as const];
        })
    );
    expect(made).toEqual(
      Object.fromEntries(
        Object.entries(producers).map(
          ([file, entry]) => [file, [...entry.routes].toSorted()] as const
        )
      )
    );
  });

  it("is taken by cost_daily's own check, in every form each place can make", async () => {
    const forms = [
      ...new Set(
        Object.values(producers).flatMap((entry) => formsOf[entry.forms])
      ),
    ];
    // `routeOf`'s, made here for every class it is given, as the relay and the port call it.
    const fromRouteOf = (
      ["own", "managed-premium", "managed-top", "managed-other"] as const
    ).flatMap((priceClass) =>
      [false, true].flatMap((zdr) =>
        [false, true].map((proxy) => routeOf(priceClass, zdr, proxy))
      )
    );
    expect(fromRouteOf.every((route) => forms.includes(route))).toBe(true);
    for (const route of forms) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One row a route, in order.
      await recordCost(database, call({ route }));
    }
    expect([...(await routesOnTheDay()).keys()].toSorted()).toEqual(
      forms.toSorted()
    );
  });
});

describe("the live sequence (CMC1, CMC4)", () => {
  it("writes a reply, a relayed Outlook read and another reply, the read at its price", async () => {
    const { meter, refused, errors } = meterOnTheDatabase();
    const relayed = routeOf(priceClassOf("outlook", true), false, true);
    meter.account(reply, { port: "llm", adapter: "openai", ctl });
    meter.account(
      { kind: "app-call", route: relayed, calls: 1, state: "finished" },
      { port: "apps", adapter: "composio", ctl }
    );
    meter.account(reply, { port: "llm", adapter: "openai", ctl });
    await meter.flush();
    expect(await ledgerRows()).toBe(3);
    expect(await routesOnTheDay()).toEqual(
      new Map([
        ["reply", 3000],
        ["managed-other.proxy", 700],
      ])
    );
    expect(refused).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("sets aside a row the database refuses for its own data, counts it once, and writes the rest", async () => {
    const { meter, refused, errors } = meterOnTheDatabase();
    meter.account(reply, { port: "llm", adapter: "openai", ctl });
    // Past `cost_ledger.input_tokens`' integer: refused as 22003 on every try.
    meter.account(
      { ...reply, inputTokens: 3_000_000_000 },
      { port: "llm", adapter: "openai", ctl }
    );
    meter.account(reply, { port: "llm", adapter: "openai", ctl });
    await meter.flush();
    await meter.flush();
    expect(await ledgerRows()).toBe(2);
    expect(refused).toEqual(["22003"]);
    expect(errors).toEqual([]);
  });
});

describe("the meter's own check (CMC5)", () => {
  // Codes at each edge of the pattern: its first character, its characters, its length.
  const probes = [
    "managed-other+proxy",
    "managed-other.proxy",
    "own.proxy.zdr",
    "a:b",
    "a_b",
    "a-b",
    "9",
    "x".repeat(128),
    "x".repeat(129),
    "a b",
    "a/b",
    "a\nb",
    "_lead",
    "-lead",
    ".lead",
    "",
  ];

  it("refuses a route exactly when the database's check does, and never sends it", async () => {
    const taken = new Set<string>();
    for (const route of probes) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One probe a write, each alone.
      const written = await recordCost(database, call({ route })).then(
        () => true,
        () => false
      );
      if (written) taken.add(route);
    }
    expect(taken.has("managed-other+proxy")).toBe(false);
    expect(taken.has("managed-other.proxy")).toBe(true);
    await database.execute(sql`TRUNCATE cost_ledger, cost_daily`);
    const { meter, refused, errors } = meterOnTheDatabase();
    for (const route of probes) {
      meter.account(
        { kind: "app-call", route, calls: 1, costMicros: 1, state: "finished" },
        { port: "apps", adapter: "composio", ctl }
      );
    }
    await meter.flush();
    expect([...(await routesOnTheDay()).keys()].toSorted()).toEqual(
      [...taken].toSorted()
    );
    // Each refused before the write, by its column: none reached the database.
    expect(refused).toEqual(
      probes.filter((route) => !taken.has(route)).map(() => "route")
    );
    expect(errors).toEqual([]);
  });
});
