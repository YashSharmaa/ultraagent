/**
 * Every label on a closed list where it is written (TP-CLOSED-LABELS, telemetry-privacy I8;
 * decisions LA6 to LA8). Before this, 16 of the 20 label names were held to the code pattern alone
 * on some metric, and so were four span dimensions, so a one-word message reached the rollups and
 * stayed 25 months. Proved here:
 *
 * - no label of any name and no span dimension is left to the pattern;
 * - every value an emitter writes as a literal is on its list, every label it names is one its
 *   metric may carry, every stage a turn records is listed, and every namespace our own codes use
 *   is one a failure's tag may have (read from the source with the TypeScript parser);
 * - an injected one-word `trigger` is dropped at the hub, counted, reaches no row, and pages AL8
 *   on the alert job's next minute, inside the 2 minutes the row asks for.
 *
 * Made-up values only.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { alertRules } from "@config/settings";
import controlPlane from "@config/control-plane";
import { createAlertJobs } from "@compose/alerts";
import { closedListsFor, vendorCodeNamespaces } from "@compose/observability";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import { ladderCode, nextRung } from "@core/browser/ladder";
import type { RungOutcome, RungTried } from "@core/ports/browser";
import { metricLabelNames, metricNames } from "@core/ports/telemetry";
import type { MetricPoint, SpanRecord } from "@core/ports/telemetry";
import { isWorkspaceTelemetry } from "@core/telemetry/compute";
import { counterLabelList, counterPointNames } from "@core/telemetry/counters";
import { findingCodes } from "@core/dataflow/gate";
import {
  codeNamespaces,
  isClosedHere,
  isFailureTag,
  namedExceptions,
  severalModels,
  turnStageNames,
} from "@core/telemetry/labels";
import { spanRollupDimensions } from "@core/telemetry/rollup";
import type { SpanRollupDimension } from "@core/telemetry/rollup";
import {
  isTelemetryCode,
  modelCode,
  sanitizeLabels,
} from "@core/telemetry/sanitize";
import { opsAlertEvents } from "@db/schema/alerts";
import { telemetryPoints } from "@db/schema/audit";
import type { FoundersCounts } from "@db/services/founders";
import { alertQueries } from "@db/services/alerts";
import { applyTreeSchema } from "@tests/helpers/living-world";

// The repository ships the app catalogue empty, so the apps an `app` label may name come from the
// made-up snapshot here, as a deployment's own would give them.
vi.mock("@adapters/apps/composio/catalogue/index.json", async () =>
  (await import("@tests/helpers/made-up-catalogue")).madeUpIndexModule()
);
vi.mock("@adapters/apps/composio/catalogue/files", async () =>
  (await import("@tests/helpers/made-up-catalogue")).madeUpFilesModule()
);

/** Our own namespaces (core's) and the adapters' (the composition root's, which name vendors). */
const everyNamespace: readonly string[] = [
  ...codeNamespaces,
  ...vendorCodeNamespaces,
];
const vendorSpaces: ReadonlySet<string> = new Set(vendorCodeNamespaces);

const lists = closedListsFor({
  plane: controlPlane,
  registry: adapterRegistry,
});

/** A one-word message, which reads as a code to the pattern. */
const planted = "hello";

function capturing() {
  const points: MetricPoint[] = [];
  const spans: SpanRecord[] = [];
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: Date.now,
    fetch: () => Promise.reject(new Error("no host")),
    readEnv: () => undefined,
    onObservabilityError: () => undefined,
    telemetrySink: {
      writeSpans: (written) => {
        spans.push(...written);
        return Promise.resolve();
      },
      writeMetrics: (written) => {
        points.push(...written);
        return Promise.resolve();
      },
    },
  });
  return { composition, points, spans };
}

const counted = (points: readonly MetricPoint[], name: string) =>
  points
    .filter((point) => point.name === name)
    .reduce((sum, point) => sum + point.value, 0);

describe("no label is left to the pattern (LA6)", () => {
  it("closes every name on the port in exactly one family", () => {
    const counters = new Set<string>(counterPointNames);
    const notOnce = metricNames.filter(
      (name) =>
        [
          isWorkspaceTelemetry(name),
          name.startsWith("eq."),
          counters.has(name),
          isClosedHere(name),
        ].filter(Boolean).length !== 1
    );
    expect(notOnce).toEqual([]);
  });

  it("gives every label of every name a list, where 16 of 20 had none somewhere", () => {
    const open = metricNames.flatMap((metric) =>
      metricLabelNames
        .filter((label) => lists.label(metric, label) === undefined)
        .map((label) => `${metric} ${label}`)
    );
    expect(open).toEqual([]);
  });

  it("gives every span dimension a list, the model, stage, finish reason and error tag among them", () => {
    const derived = new Set(["family", "cache"]);
    const open = spanRollupDimensions.filter(
      (dimension) =>
        !derived.has(dimension) && lists.dimension(dimension) === undefined
    );
    expect(open).toEqual([]);
    const takeAWord = (
      ["model", "stage", "finishReason", "errorTag"] as const
    ).filter((dimension) => lists.dimension(dimension)?.has(planted) !== false);
    expect(takeAWord).toEqual([]);
  });

  it("lists every named exception a market of the plane names", () => {
    const listed = new Set<string>(namedExceptions);
    const named = Object.values(controlPlane.markets).flatMap(
      (market) => market.dataPolicy.namedExceptions
    );
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((id) => !listed.has(id))).toEqual([]);
  });

  it("keeps a label a name never carries off it, and a word off every list", () => {
    expect(lists.label("disclosure.sent", "trigger")?.has("daily")).toBe(true);
    expect(lists.label("disclosure.sent", "trigger")?.has(planted)).toBe(false);
    expect(lists.label("disclosure.sent", "kind")?.has("daily")).toBe(false);
    expect(lists.label("turn.stage.duration", "stage")?.has("accepted")).toBe(
      true
    );
    expect(lists.label("deal_flow.deck", "id")?.has("42")).toBe(true);
    expect(lists.label("deal_flow.deck", "id")?.has("9876543210")).toBe(false);
    expect(lists.label("resource.heap_bytes", "instance")?.has("agent-2")).toBe(
      true
    );
    expect(lists.label("resource.heap_bytes", "instance")?.has(planted)).toBe(
      false
    );
  });
});

describe("a failure's tag (LA7)", () => {
  it.each([
    "openai.unreadable_request",
    "llm.unavailable",
    "linq.http_503",
    "status_429",
    "status_4xx",
    "rate_limited",
    "first_output_timeout",
    "unexpected",
    "TypeError",
    "AbortError",
    "ECONNRESET",
    "UND_ERR_SOCKET",
    "40P01",
    "SummaryLostFactsError",
    "session_stranded",
    "worker_died",
  ])("takes %s, which our code or the platform writes", (tag) => {
    expect(isFailureTag(tag, vendorSpaces)).toBe(true);
  });

  it.each([
    planted,
    "john.smith",
    "notes.txt",
    "example.com",
    "hello_world",
    "Hello",
    "4155550123",
  ])("refuses %s, which is a word, a name, a file or a number", (tag) => {
    expect(isFailureTag(tag, vendorSpaces)).toBe(false);
  });

  it("takes an adapter's own code only on the composition root's list, which core does not hold", () => {
    expect(isFailureTag("openai.unreadable_request")).toBe(false);
    expect(isFailureTag("linq.http_503")).toBe(false);
    expect(isFailureTag("llm.unavailable")).toBe(true);
  });
});

// Reading the emitters ---------------------------------------------------------------------------

/** Every file of code under a folder: no tests, nothing installed. */
function filesUnder(folder: string): readonly string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) {
      return [];
    }
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "tests" ? [] : filesUnder(path);
    }
    return /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)
      ? [path]
      : [];
  });
}

/** The files of code that runs, read from the folders themselves (as `declared-fields` does). */
function runningCode() {
  const walk = filesUnder;
  return ["agent", "compose", "adapters", "db", "app", "core", "shared"]
    .flatMap(walk)
    .map((path) => ({
      path,
      source: ts.createSourceFile(
        path,
        readFileSync(path, "utf8"),
        ts.ScriptTarget.Latest,
        true
      ),
    }));
}

/** The literal strings an expression can be: a literal, or either side of a choice of them. */
function literalsOf(node: ts.Expression): readonly string[] | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return [node.text];
  }
  if (ts.isParenthesizedExpression(node)) return literalsOf(node.expression);
  if (ts.isConditionalExpression(node)) {
    const whenTrue = literalsOf(node.whenTrue);
    const whenFalse = literalsOf(node.whenFalse);
    return whenTrue && whenFalse ? [...whenTrue, ...whenFalse] : undefined;
  }
  return undefined;
}

/** The first part of a dotted code at the start of a string: `entry` in `entry.unproven_sender`. */
const codeSpace = /^(?<space>[a-z][a-z0-9_]*)\.[a-z]/u;

/**
 * The written start of a code a decision row's reason is made from, where the source writes one:
 * a decline before any market is known (`recordPreMarketDecline("entry.…")`), a control-plane
 * step's reason (`reason("market", "market.…", …)`), and a row a gate writes, with its `outcome`
 * beside its `reason`. Each row a deny holds is counted on `policy.deny` by that first part, which
 * the hub holds to `codeNamespaces`; `entry` was not on it, so every decline before a market would
 * have paged AL8 (decision B4Y).
 */
function decisionReasonOf(node: ts.Node) {
  const start = (code: ts.Expression | undefined) =>
    code === undefined
      ? undefined
      : ts.isTemplateExpression(code)
        ? code.head.text
        : literalsOf(code)?.[0];
  if (ts.isCallExpression(node)) {
    const callee = node.expression.getText().replaceAll("?.", ".");
    if (/(?:^|\.)recordPreMarketDecline$/u.test(callee)) {
      return start(node.arguments[0]);
    }
    if (callee === "reason" && node.arguments.length >= 3) {
      return start(node.arguments[1]);
    }
  }
  if (ts.isObjectLiteralExpression(node)) {
    const named = (name: string) =>
      node.properties.find(
        (property): property is ts.PropertyAssignment =>
          ts.isPropertyAssignment(property) && property.name.getText() === name
      );
    const reason = named("reason");
    if (named("outcome") && reason) return start(reason.initializer);
  }
  return undefined;
}

const metricCallee =
  /^(?:traceMetric|emit|(?:.*\.)?metric|(?:.*\.)?emit|gauges\.note)$/u;
const portNames = new Set<string>(metricNames);

interface Written {
  readonly at: string;
  readonly metric: string;
  readonly label: string;
  readonly value: string | undefined;
}

/**
 * One walk over the code that runs: each metric call's literal labels, each stage a turn records,
 * the namespace of each code a `PortError` is made with, and each namespace any string opens.
 */
function scan() {
  const written: Written[] = [];
  const spanValues: {
    readonly at: string;
    readonly dimension: SpanRollupDimension;
    readonly value: string;
  }[] = [];
  const stages = new Set<string>();
  const codeSpaces = new Map<string, string>();
  const opened = new Set<string>();
  const visit = (path: string, node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText().replaceAll("?.", ".");
      const [first, second, third] = node.arguments;
      if (metricCallee.test(callee) && first && third) {
        const [metric] = literalsOf(first) ?? [];
        if (
          metric !== undefined &&
          portNames.has(metric) &&
          ts.isObjectLiteralExpression(third)
        ) {
          const line = node
            .getSourceFile()
            .getLineAndCharacterOfPosition(node.getStart()).line;
          const at = `${path}:${String(line + 1)}`;
          for (const property of third.properties) {
            if (
              !ts.isPropertyAssignment(property) &&
              !ts.isShorthandPropertyAssignment(property)
            ) {
              continue;
            }
            const label = property.name.getText().replaceAll('"', "");
            const values = ts.isPropertyAssignment(property)
              ? literalsOf(property.initializer)
              : undefined;
            for (const value of values ?? [undefined]) {
              written.push({ at, metric, label, value });
            }
          }
        }
      }
      // A stage a turn records: `recordStage(turn, "x")`, or `stages.mark("x")`.
      const stage = /(?:^|\.)recordStage$/u.test(callee)
        ? second
        : callee.endsWith(".mark")
          ? first
          : undefined;
      for (const value of stage ? (literalsOf(stage) ?? []) : []) {
        stages.add(value);
      }
    }
    // A span's attributes, written where they are made: `attributes: {...}`, or a binding named so.
    if (
      ts.isObjectLiteralExpression(node) &&
      ((ts.isPropertyAssignment(node.parent) &&
        node.parent.name.getText() === "attributes") ||
        (ts.isVariableDeclaration(node.parent) &&
          /attributes$/iu.test(node.parent.name.getText())))
    ) {
      for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property)) continue;
        const dimension = spanDimensionOf.get(property.name.getText());
        if (dimension === undefined) continue;
        const line = node
          .getSourceFile()
          .getLineAndCharacterOfPosition(node.getStart()).line;
        for (const value of literalsOf(property.initializer) ?? []) {
          spanValues.push({
            at: `${path}:${String(line + 1)}`,
            dimension,
            value,
          });
        }
      }
    }
    if (
      ts.isPropertyAssignment(node) &&
      ["stages", "firstStages"].includes(node.name.getText()) &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      for (const property of node.initializer.properties) {
        if (
          ts.isPropertyAssignment(property) &&
          !ts.isComputedPropertyName(property.name)
        ) {
          stages.add(property.name.getText().replaceAll('"', ""));
        }
      }
    }
    if (ts.isNewExpression(node) && node.expression.getText() === "PortError") {
      const [code] = node.arguments ?? [];
      const literal =
        code === undefined
          ? undefined
          : ts.isTemplateExpression(code)
            ? code.head.text
            : literalsOf(code)?.[0];
      const space = literal?.includes(".") ? literal.split(".")[0] : undefined;
      if (space) codeSpaces.set(space, path);
    }
    // A decision's reason, which `policy.deny` counts by its first part (`step`) (decision B4Y).
    const reasonSpace = codeSpace.exec(decisionReasonOf(node) ?? "")?.groups
      ?.space;
    if (reasonSpace) codeSpaces.set(reasonSpace, path);
    const text =
      ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
        ? node.text
        : ts.isTemplateExpression(node)
          ? node.head.text
          : undefined;
    const space = codeSpace.exec(text ?? "")?.groups?.space;
    if (space) opened.add(space);
    ts.forEachChild(node, (child) => {
      visit(path, child);
    });
  };
  for (const { path, source } of runningCode()) visit(path, source);
  return { written, spanValues, stages, codeSpaces, opened };
}

/** The span attributes a rollup reads as a dimension, by the dimension they are. */
const spanDimensionOf: ReadonlyMap<string, SpanRollupDimension> = new Map([
  ["stage", "stage"],
  ["model", "model"],
  ["finish_reason", "finishReason"],
]);

let scanned: ReturnType<typeof scan> | undefined;
/** The walk, made once for every test that reads it. */
const source = () => (scanned ??= scan());

describe("what the emitters write (LA6)", () => {
  /** Reading every file of code that runs takes a while; the tests after read what it found. */
  const walkMs = 120_000;

  it(
    "finds the emitters",
    () => {
      expect(source().written.length).toBeGreaterThan(300);
    },
    walkMs
  );

  it("names only labels its metric may carry", () => {
    const refused = source()
      .written.filter(({ metric, label }) => {
        const list = lists.label(metric, label);
        // A label with no values at all is one this name never carries.
        return list instanceof Set && list.size === 0;
      })
      .map(({ at, metric, label }) => `${at} ${metric} ${label}`);
    expect(refused).toEqual([]);
  });

  it("writes every literal value from its label's list", () => {
    const refused = source()
      .written.filter(
        ({ metric, label, value }) =>
          value !== undefined && lists.label(metric, label)?.has(value) !== true
      )
      .map(
        ({ at, metric, label, value }) =>
          `${at} ${metric} ${label}=${value ?? ""}`
      );
    expect(refused).toEqual([]);
  });

  it("writes every literal stage, model and finish reason on a span from its dimension's list", () => {
    const { spanValues } = source();
    expect(spanValues.length).toBeGreaterThan(3);
    const refused = spanValues
      .filter(
        ({ dimension, value }) =>
          lists.dimension(dimension)?.has(value) !== true
      )
      .map(({ at, dimension, value }) => `${at} ${dimension}=${value}`);
    expect(refused).toEqual([]);
  });

  it("lists the code of every ladder a press can climb, each a telemetry code (B4X)", () => {
    const outcomes: readonly RungOutcome[] = [
      "delivered",
      "unknown",
      "unreachable",
      "not-ready",
      "covered",
    ];
    const ladders: RungTried[][] = [];
    const climb = (tried: readonly RungTried[]) => {
      const rung = nextRung(tried);
      if (rung === undefined) {
        ladders.push([...tried]);
        return;
      }
      for (const outcome of outcomes) climb([...tried, { rung, outcome }]);
    };
    climb([]);
    expect(ladders.length).toBeGreaterThan(20);
    const stage = lists.dimension("stage");
    const refused = ladders
      .map((tried) => ladderCode(tried))
      .filter((code) => stage?.has(code) !== true || !isTelemetryCode(code));
    expect(refused).toEqual([]);
    // A ladder cut short by its adapter is a prefix of one, and is listed too.
    expect(stage?.has("dom.unreachable")).toBe(true);
  });

  it("lists the models an adapter names on its own usage, and every hold a gate can note (B4X)", () => {
    // Found in the gate harness's own database: a spoken reply's model and a memory's hold for an
    // instruction were dropped as leaks, so each would have paged AL8 (`telemetry.content_canary`).
    const models = lists.label("cost.spend_micros", "model");
    for (const definition of adapterRegistry) {
      // As telemetry holds it, a slash read as a colon (BM6): OpenRouter's reranker id has one.
      for (const model of (definition.usageModels ?? []).map(modelCode)) {
        expect(models?.has(model)).toBe(true);
        expect(lists.label("cost.unknown_count", "model")?.has(model)).toBe(
          true
        );
      }
    }
    // Speech and pictures on OpenAI, speech and hearing on ElevenLabs (VOX2) with its expressive
    // speech (MTH5) and v4 and v4 Turbo (SNC2), made sound, music and cleaning on ElevenLabs
    // (MNS4), the local guard in its three sizes (GU6), and round l12's hosted helpers: the OpenAI
    // guard's two models (LG1), the Jev guard's (LJ2), and memory search's embedder and reranker
    // (LM1): each named on its own usage, and nothing else.
    expect(
      adapterRegistry.flatMap((definition) => definition.usageModels ?? [])
    ).toHaveLength(18);
    const holds = lists.label("approval.rate", "hold");
    for (const hold of [
      "instruction",
      "money",
      "words_instruction",
      "amount_money",
      "payee_read",
      "carrying",
      "none",
    ]) {
      expect(holds?.has(hold)).toBe(true);
    }
    expect(holds?.has("an instruction")).toBe(false);
  });

  it("counts a decline before any market under its own step, and pages nothing (B4Y)", async () => {
    // `entry` was on no list, so every unproven sender or unknown country would have paged AL8.
    const { composition, points } = capturing();
    composition.recordPreMarketDecline("entry.unproven_sender");
    await composition.flushObservability();
    expect(
      points
        .filter(({ name }) => name === "policy.deny")
        .map(({ labels }) => labels)
    ).toEqual([{ step: "entry" }]);
    expect(counted(points, "telemetry.content_canary")).toBe(0);
  });

  it("counts a denial for one of the plane's tables with no market, and pages nothing (B4Y)", async () => {
    // Found in the workspace harness's own database: a files page asks each market's channel for
    // the frames Telegram may open it in, the plane's `__default__` and `__held__` tables among
    // them, and each denial's market was dropped as a leak, so each would have paged AL8.
    const { composition, points } = capturing();
    const asked = await Promise.allSettled(
      ["__default__", "__held__", "__deny__"].map(async (market) =>
        composition
          .stackFor(market, { asDeployment: true })
          .channel.appFrameOrigins?.("telegram", {
            market,
            signal: AbortSignal.timeout(2000),
          })
      )
    );
    expect(asked.map(({ status }) => status)).toEqual([
      "rejected",
      "rejected",
      "rejected",
    ]);
    await composition.flushObservability();
    const denied = points.filter(({ name }) => name === "policy.deny");
    expect(denied.length).toBeGreaterThanOrEqual(2);
    expect(denied.map(({ labels }) => labels)).toEqual(
      denied.map(() => ({ step: "market" }))
    );
    expect(counted(points, "telemetry.content_canary")).toBe(0);
  });

  it("holds a turn's spans for a person in the __default__ table as no market, and pages nothing (KI3)", async () => {
    // STATE-11: someone not yet placed in a country is served from `__default__`, and each of their
    // turns wrote it as the span's market, which no code can be, so each turn paged AL8.
    const { composition, points, spans } = capturing();
    for (const market of ["__default__", "__held__", "__deny__", "__none__"]) {
      composition.telemetry.span({
        traceId: "c".repeat(32),
        name: "turn",
        startedAt: 0,
        durationMs: 5,
        outcome: "ok",
        attributes: { market, channel: "telegram", stage: "first" },
      });
      composition.telemetry.metric("turn.delivered", 900, {
        market,
        kind: "tool_free",
      });
    }
    // A word in the market's place is still a leak, and still counts.
    composition.telemetry.metric("turn.delivered", 900, {
      market: planted + " there",
    });
    await composition.flushObservability();
    expect(spans).toHaveLength(4);
    for (const span of spans) {
      expect(span.attributes).not.toHaveProperty("market");
      expect(span.attributes).toMatchObject({ channel: "telegram" });
    }
    expect(
      points
        .filter(({ name }) => name === "turn.delivered")
        .map(({ labels }) => labels.market)
    ).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(counted(points, "telemetry.content_canary")).toBe(1);
  });

  it("names a judge's run that a failover split as mixed, and pages nothing (B4Y)", async () => {
    // The judge labels each run by the model that answered it, or `mixed` when Jev and its
    // failover each answered some of it (ES6 (e)); `mixed` was on no list, so every split run
    // would have paged AL8. A model on no list is still dropped.
    const { composition, points } = capturing();
    const verdict = { market: "in", outcome: "deliver", id: "supported" };
    const claim = { market: "in", outcome: "supported", id: "late" };
    composition.telemetry.metric("judge.verdict", 1, {
      ...verdict,
      model: severalModels,
    });
    composition.telemetry.metric("judge.claim", 1, {
      ...claim,
      model: severalModels,
    });
    await composition.flushObservability();
    expect(
      points
        .filter(({ name }) => name.startsWith("judge."))
        .map(({ labels }) => labels.model)
    ).toEqual([severalModels, severalModels]);
    expect(counted(points, "telemetry.content_canary")).toBe(0);
    composition.telemetry.metric("judge.verdict", 1, {
      ...verdict,
      model: "a-model-on-no-list",
    });
    await composition.flushObservability();
    expect(counted(points, "telemetry.content_canary")).toBe(1);
  });

  it("lists every hold the dataflow gate notes, and every label of its finding, and pages nothing (F2Y8)", async () => {
    // Found by field round 2's verify: e2e-booking failed one run on an AL8 page. The data-flow
    // gate notes `dataflow_<code>` and `dataflow_refuse_<code>` as an approval's hold, on no list,
    // and its own finding counter names `verdict` and `slot`, labels the port did not know.
    const { composition, points } = capturing();
    for (const code of [...findingCodes, "unknown"]) {
      for (const hold of [`dataflow_${code}`, `dataflow_refuse_${code}`]) {
        composition.telemetry.metric("approval.rate", 1, {
          market: "in",
          result: "accepted",
          gate: "slots",
          hold,
        });
      }
    }
    for (const code of findingCodes) {
      composition.telemetry.metric("dataflow.finding", 1, {
        market: "in",
        mode: "enforce",
        code,
        verdict: "ask",
        slot: "payee",
      });
    }
    await composition.flushObservability();
    expect(counted(points, "telemetry.content_canary")).toBe(0);
    expect(counted(points, "telemetry.unknown_attribute")).toBe(0);
    expect(
      points.find(({ name }) => name === "dataflow.finding")?.labels
    ).toMatchObject({ verdict: "ask", slot: "payee" });
  });

  it("keeps which read a held read's second read was, and pages nothing (TLB1)", async () => {
    // Found on the live server on 2026-12-10: every second read counted one
    // `telemetry.unknown_attribute` and paged AL8, on every research job since 7 December. The
    // counter's own closure names `use` (OWN222: the session's escalation, or the release of our
    // own held words), and the hub's list of label names did not, so the label was dropped at the
    // door and nobody could tell the two reads apart.
    const { composition, points } = capturing();
    const uses = ["escalate", "release"] as const;
    const outcomes = ["agrees", "differs", "unread"] as const;
    for (const use of uses) {
      for (const outcome of outcomes) {
        composition.telemetry.metric("content_screen.second_read", 1, {
          market: "in",
          outcome,
          use,
        });
      }
    }
    await composition.flushObservability();
    expect(counted(points, "telemetry.content_canary")).toBe(0);
    expect(counted(points, "telemetry.unknown_attribute")).toBe(0);
    expect(
      points
        .filter(({ name }) => name === "content_screen.second_read")
        .map(({ labels }) => `${labels.use ?? "-"} ${labels.outcome ?? "-"}`)
    ).toEqual(
      uses.flatMap((use) => outcomes.map((outcome) => `${use} ${outcome}`))
    );
  });

  it("keeps an errand escalation's step and why one was held, and pages nothing (TLB1)", async () => {
    // The same fault as `use`, found by the counters' own type once it held each label to the
    // hub's list of names: `rung` on the five escalation counters and `why` on the held one were
    // named by their counters and dropped at the hub's door.
    const { composition, points } = capturing();
    const stepped = [
      "errand.escalation_offered",
      "errand.escalation_drafted",
      "errand.escalation_sent",
      "errand.escalation_lodged",
      "errand.escalation_further",
    ] as const;
    const rungs = counterLabelList("errand.escalation_offered", "rung") ?? [];
    const whys = counterLabelList("errand.escalation_held", "why") ?? [];
    expect(rungs.length).toBeGreaterThan(0);
    expect(whys.length).toBeGreaterThan(0);
    for (const name of stepped) {
      for (const rung of rungs) {
        composition.telemetry.metric(name, 1, { market: "in", rung });
      }
    }
    for (const why of whys) {
      composition.telemetry.metric("errand.escalation_held", 1, {
        market: "in",
        why,
      });
    }
    await composition.flushObservability();
    expect(counted(points, "telemetry.content_canary")).toBe(0);
    expect(counted(points, "telemetry.unknown_attribute")).toBe(0);
    for (const name of stepped) {
      expect(
        points
          .filter((point) => point.name === name)
          .map(({ labels }) => labels.rung)
      ).toEqual([...rungs]);
    }
    expect(
      points
        .filter(({ name }) => name === "errand.escalation_held")
        .map(({ labels }) => labels.why)
    ).toEqual([...whys]);
  });

  it("lists the hold of a judge that could not be read where it enforces (F2, C3B2)", async () => {
    const { composition, points } = capturing();
    composition.telemetry.metric("approval.rate", 1, {
      market: "in",
      result: "accepted",
      gate: "slots",
      hold: "dataflow_error",
    });
    await composition.flushObservability();
    expect(counted(points, "telemetry.content_canary")).toBe(0);
    expect(
      points.find(({ name }) => name === "approval.rate")?.labels
    ).toMatchObject({ hold: "dataflow_error" });
  });

  it("records only listed stages on a turn", () => {
    const listed = new Set<string>(turnStageNames);
    const { stages } = source();
    expect(stages.size).toBeGreaterThan(20);
    expect([...stages].filter((stage) => !listed.has(stage))).toEqual([]);
  });

  it("names a namespace on the list in every code our code writes", () => {
    const listed = new Set<string>(everyNamespace);
    const missing = [...source().codeSpaces].filter(
      ([space]) => !listed.has(space)
    );
    expect(missing.map(([space, path]) => `${space} (${path})`)).toEqual([]);
  });

  it("lists no namespace no code of ours opens, so the list holds no stray word", () => {
    const { opened } = source();
    expect(everyNamespace.filter((space) => !opened.has(space))).toEqual([]);
  });
});

// Proof: the injected one-word trigger ------------------------------------------------------------

describe("an injected one-word trigger (the row's proof)", () => {
  it("passed the pattern alone, which is all that stood before", () => {
    // What the hub's first check keeps: a word reads as a code to it.
    expect(sanitizeLabels({ trigger: planted }).clean).toEqual({
      trigger: planted,
    });
  });

  it("is dropped at the hub and counted, and reaches no row", async () => {
    const { composition, points } = capturing();
    composition.telemetry.metric("disclosure.sent", 1, {
      market: "us",
      channel: "telegram",
      trigger: planted,
    });
    composition.telemetry.metric("disclosure.sent", 1, {
      market: "us",
      channel: "telegram",
      trigger: "daily",
    });
    await composition.flushObservability();
    const sentPoints = points.filter(
      (point) => point.name === "disclosure.sent"
    );
    expect(sentPoints.map((point) => point.labels)).toEqual([
      { market: "us", channel: "telegram" },
      { market: "us", channel: "telegram", trigger: "daily" },
    ]);
    expect(counted(points, "telemetry.content_canary")).toBe(1);
    expect(
      points.find((point) => point.name === "telemetry.content_canary")?.labels
    ).toEqual({ type: "disclosure.sent" });
    expect(JSON.stringify(points)).not.toContain(planted);
  });

  it("drops one on a span's model, stage, finish reason or error tag the same way", async () => {
    const { composition, points, spans } = capturing();
    composition.telemetry.span({
      traceId: "a".repeat(32),
      name: "model.call",
      startedAt: 0,
      durationMs: 5,
      outcome: "failed",
      errorTag: planted,
      attributes: {
        market: "us",
        route: "reply",
        model: planted,
        stage: planted,
        finish_reason: planted,
      },
    });
    await composition.flushObservability();
    expect(spans).toHaveLength(1);
    expect(spans[0]?.attributes).toEqual({ market: "us", route: "reply" });
    expect(spans[0]?.errorTag).toBe("unexpected");
    expect(counted(points, "telemetry.content_canary")).toBe(4);
    expect(JSON.stringify([...points, ...spans])).not.toContain(planted);
  });

  it("keeps the new labels' own codes, and drops a word in them (EV7)", async () => {
    const { composition, points } = capturing();
    composition.telemetry.metric("injection.flagged", 1, {
      market: "us",
      surface: "page",
      mode: "worker",
    });
    composition.telemetry.metric("approval.rate", 1, {
      market: "us",
      result: "accepted",
      gate: "slots",
      hold: "recipient_read",
    });
    composition.telemetry.metric("approval.rate", 1, {
      market: "us",
      result: "declined",
      gate: planted,
      hold: planted,
    });
    await composition.flushObservability();
    expect(
      points
        .filter((point) =>
          ["injection.flagged", "approval.rate"].includes(point.name)
        )
        .map((point) => point.labels)
    ).toEqual([
      { market: "us", surface: "page", mode: "worker" },
      {
        market: "us",
        result: "accepted",
        gate: "slots",
        hold: "recipient_read",
      },
      { market: "us", result: "declined" },
    ]);
    expect(counted(points, "telemetry.content_canary")).toBe(2);
  });

  it("keeps the codes ordinary spans carry", async () => {
    const { composition, points, spans } = capturing();
    const model = Object.values(controlPlane.stacks)[0]?.llm.routes;
    const someModel = Object.values(model ?? {})
      .flatMap((table) => Object.values(table))
      .map((spec) => spec.model)[0];
    composition.telemetry.span({
      traceId: "b".repeat(32),
      name: "model.call",
      startedAt: 0,
      durationMs: 5,
      outcome: "failed",
      errorTag: "openai.unreadable_request",
      attributes: {
        market: "us",
        route: "reply",
        model: someModel,
        stage: "first",
        finish_reason: "stop",
      },
    });
    await composition.flushObservability();
    expect(spans[0]?.errorTag).toBe("openai.unreadable_request");
    expect(spans[0]?.attributes).toMatchObject({
      model: someModel,
      stage: "first",
      finish_reason: "stop",
    });
    expect(counted(points, "telemetry.content_canary")).toBe(0);
  });

  describe("pages AL8", () => {
    const pglite = new PGlite();
    const database = drizzle(pglite);
    const start = Date.parse("2026-11-13T12:00:00Z");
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

    beforeAll(async () => {
      await applyTreeSchema(pglite, database);
    });

    afterAll(async () => {
      await pglite.close();
    });

    it("on the alert job's next minute, inside the 2 minutes it reads", async () => {
      const { composition, points } = capturing();
      composition.telemetry.metric(
        "disclosure.sent",
        1,
        { market: "us", trigger: planted },
        start
      );
      await composition.flushObservability();
      // What the hub wrote is what the database holds: the point without its word, and the canary
      // at the moment it was counted (the hub stamps it then).
      await database.insert(telemetryPoints).values(
        points.map((point) => ({
          name: point.name,
          value: point.value,
          labels: Object.fromEntries(
            Object.entries(point.labels).flatMap(([key, value]) => {
              const code = z.string().safeParse(value);
              return code.success ? [[key, code.data] as const] : [];
            })
          ),
          at: new Date(start),
        }))
      );
      const sent: string[] = [];
      // The alert job runs each minute: this is the first run after the word was dropped.
      const now = start + 60_000;
      const job = createAlertJobs({
        queries: {
          ...alertQueries(database),
          foundersCounts: () => Promise.resolve(quietCounts),
        },
        rules: alertRules,
        plane: () => Promise.resolve(controlPlane),
        budgets: {},
        onAccountFailure: () => undefined,
        mail: () =>
          Promise.resolve({
            port: {
              domain: () => "mail.example.com",
              send: (mail) => {
                sent.push(mail.text);
                return Promise.resolve({ id: `mail-${String(sent.length)}` });
              },
            },
          }),
        operatorAddresses: () => Promise.resolve(["founder@example.com"]),
        productName: "Agent",
        now: () => now,
        log: () => undefined,
      });
      await job.tick();
      const events = await database.select().from(opsAlertEvents);
      expect(events.map((event) => event.rule)).toContain("AL8");
      expect(sent.some((text) => text.includes("AL8"))).toBe(true);
      expect(JSON.stringify(events)).not.toContain(planted);
      expect(sent.join("\n")).not.toContain(planted);
    });
  });
});
