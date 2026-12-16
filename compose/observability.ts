/**
 * The jobs that keep the telemetry's own numbers (observability plan 3.2 to 3.8): the minute
 * rollup, the nightly merge past 35 days with its drift check, and the KPI fold. The closed lists
 * every rollup checks against are assembled here, from config, the plane and the registry, because
 * only the composition root may read all three (OV19).
 *
 * Nothing here reads a person's words, and nothing here imports a model port: no usage row or
 * rollup ever reaches a model or a vendor (OV25; `tests/telemetry/no-model-import.test.ts`).
 */
import { catalogueAppFiles } from "@adapters/apps/composio/catalogue/files";
import { tools } from "@config/tools";
import { usageTools } from "@config/usage";
import type { ControlPlane } from "@core/control-plane/types";
import { usageToolOf } from "@core/control-plane/usage";
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import {
  droppedRecordTypes,
  metricNames,
  refusalStatuses,
  spanNames,
} from "@core/ports/telemetry";
import { workspaceLabelList } from "@core/telemetry/compute";
import { counterLabelList } from "@core/telemetry/counters";
import { eqLabelList } from "@core/telemetry/eq";
import { failureCodes } from "@core/telemetry/failure-places";
import { hasForm, labelClosureOf, severalModels } from "@core/telemetry/labels";
import type { LabelClosure, PlaneListName } from "@core/telemetry/labels";
import { nothingKnown } from "@core/telemetry/rollup";
import type {
  ClosedLists,
  CodeList,
  MergeUpLookups,
  SpanRollupDimension,
} from "@core/telemetry/rollup";
import { isTelemetryCode, modelCode } from "@core/telemetry/sanitize";
import { writtenSpanLists } from "@core/telemetry/written-lists";
import type { db } from "@db";
import { foldCostMonth, purgeCostDaily } from "@db/services/cost";
import { mergeUpLookups, runKpiFold } from "@db/services/kpi-fold";
import {
  foldSplitAccounts,
  purgeSplitAccounts,
} from "@db/services/split-accounts";
import type { RollupSettings } from "@db/services/audit/retention";
import {
  mergeUpDays,
  rollUpTelemetry,
  rollupDrift,
} from "@db/services/rollups";
import { serviceClasses } from "./resources";
import type { TelemetryHub } from "./telemetry";

const dayMs = 24 * 60 * 60_000;
/** How many days into a month the month before is folded again, its days all still kept. */
const monthFoldDays = 3;

/** The tools table, whose `name*` rows cover every tool with that prefix. */
function toolList(): CodeList {
  const exact = new Set(
    Object.keys(tools).filter((name) => !name.endsWith("*"))
  );
  const prefixes = Object.keys(tools)
    .filter((name) => name.endsWith("*"))
    .map((name) => name.slice(0, -1));
  return {
    has: (value) =>
      exact.has(value) || prefixes.some((prefix) => value.startsWith(prefix)),
  };
}

/**
 * Every model a route, its fallbacks or a quick decision can name, in any stack or in any market's
 * own overrides, and the ones an adapter names on its own usage (a speech or image model it picks
 * itself, `usageModels`): the only models a call can be made on, so the only ones a label may name.
 */
function modelsOf(
  plane: ControlPlane,
  registry: readonly AnyAdapterDefinition[]
) {
  const found = new Set<string>();
  // Each as telemetry and the ledger hold it, a slash read as a colon (decision BM6).
  const named = (model: string) => {
    found.add(modelCode(model));
  };
  const add = (spec: {
    readonly model?: string | undefined;
    readonly fallbacks?: readonly string[] | undefined;
  }) => {
    if (spec.model !== undefined) named(spec.model);
    for (const fallback of spec.fallbacks ?? []) named(fallback);
  };
  for (const stack of Object.values(plane.stacks)) {
    for (const table of Object.values(stack.llm.routes)) {
      for (const spec of Object.values(table)) add(spec);
    }
    for (const spec of Object.values(stack.llm.decideModels ?? {})) add(spec);
  }
  for (const market of Object.values(plane.markets)) {
    for (const table of Object.values(market.overrides.llm?.routes ?? {})) {
      for (const spec of Object.values(table)) add(spec);
    }
  }
  for (const definition of registry) {
    for (const model of definition.usageModels ?? []) named(model);
  }
  return found;
}

/**
 * The first part of an adapter's own `PortError` codes (`openai.unreadable_request`), which a
 * failure's tag may carry beside our own namespaces (`codeNamespaces`). They name vendors, so the
 * composition root holds them and core does not (`pnpm check:vendor-strings`; decision B4X).
 */
export const vendorCodeNamespaces = [
  "anthropic",
  "azure",
  "bedrock",
  "linq",
  "openai",
  "openrouter",
  // The Bot API adapter's own codes (`telegram.aborted`, `telegram.forbidden`): off this list, a
  // failed send's tag became `unexpected` on its span and was dropped from `ops.failure`, each
  // counted as suspected content, so AL8 paged for a code of ours (2026-11-30).
  "telegram",
  "typesafe",
  "whatsapp",
] as const;
const vendorSpaces: ReadonlySet<string> = new Set(vendorCodeNamespaces);

/** A plane's markets, each a code. */
function marketsOf(plane: ControlPlane) {
  return Object.keys(plane.markets).filter(isTelemetryCode);
}

/**
 * A list read from the file's plane that also holds what the running plane adds: an attestation the
 * host's own derived layer names (`deploy/au-host/derive.ts`), a market or a model an override
 * brings. Off it, `attestation.days_left{id: blob-bucket-in-cell}` lost its label and paged AL8 on
 * every start (2026-11-30). Still a list of codes, so a value nobody configured is still dropped.
 */
class PlaneList extends Set<string> {
  readonly #running: (value: string) => boolean;

  constructor(values: Iterable<string>, running: (value: string) => boolean) {
    super(values);
    this.#running = running;
  }

  override has(value: string) {
    return super.has(value) || this.#running(value);
  }
}

/**
 * Every closed list a rollup and the telemetry hub check a code against (3.13, OV19; decision LA6).
 * Every label of every metric and every dimension of a span has one: a list, one of the plane's
 * own, or the shape of an id or a count (`core/telemetry/labels.ts`), so none is left to the code
 * pattern alone. A label a name never carries has an empty list. The span dimensions' own lists
 * are `writtenSpanLists`, which the operator API reads too, so the two cannot disagree.
 */
export function closedListsFor(input: {
  readonly plane: ControlPlane;
  readonly registry: readonly AnyAdapterDefinition[];
  /** The plane as it runs now (file, env and database), where the caller holds one. */
  readonly running?: (() => ControlPlane | undefined) | undefined;
}): ClosedLists {
  const fromRunning = <T>(read: (plane: ControlPlane) => ReadonlySet<T>) => {
    const held = new WeakMap<ControlPlane, ReadonlySet<T>>();
    return (value: T) => {
      const plane = input.running?.();
      if (plane === undefined || plane === input.plane) return false;
      let found = held.get(plane);
      if (found === undefined) {
        found = read(plane);
        held.set(plane, found);
      }
      return found.has(value);
    };
  };
  const markets = new PlaneList(
    [
      ...marketsOf(input.plane),
      "deployment",
      // What is sent at the door, before anyone's market is known: a welcome, a pairing, a reply
      // to a rights request by mail (`ctl.market` there is "door").
      "door",
    ],
    fromRunning((plane) => new Set(marketsOf(plane)))
  );
  const channels = new Set<string>(writtenSpanLists.channel);
  const ports = new Set<string>(writtenSpanLists.port);
  const adapters = new Set(input.registry.map((definition) => definition.id));
  // A model call's route (triage, coordinator, reply...), and on a turn's own spans what triage
  // decided it needs (chat, tools, work): the two lists share no value.
  // And on a turn's own stage spans, the route its row says (`turnRowRoutes`): a card, an offer, a
  // reminder or none, which code answered itself (LA6).
  const routes = new Set<string>(writtenSpanLists.route);
  const groups = new Set<string>(writtenSpanLists.population);
  const work = new Set<string>(writtenSpanLists.work);
  const toolNames = toolList();
  const refusals = new Set([
    ...refusalStatuses.map((status) => `status_${String(status)}`),
    "status_4xx",
  ]);
  const dropped = new Set<string>(droppedRecordTypes);
  const names = new Set<string>([
    ...spanNames,
    ...metricNames,
    "rollup",
    "api",
  ]);
  const classes = new Set<string>(serviceClasses);
  const outcomes = new Set<string>(writtenSpanLists.outcome);
  const effects = new Set<string>(writtenSpanLists.effectClass);
  const runningModel = fromRunning((plane) => modelsOf(plane, input.registry));
  const models = new PlaneList(
    modelsOf(input.plane, input.registry),
    runningModel
  );
  // A judge's run names one of these, or that more than one answered it (B4Y).
  const judgeModels = new PlaneList([...models, severalModels], runningModel);
  const attestations = new PlaneList(
    Object.keys(input.plane.attestations),
    fromRunning((plane) => new Set(Object.keys(plane.attestations)))
  );
  // Every app of the reviewed catalogue a person may connect through the service (OLK23), by its
  // code, as the snapshot names it.
  const apps = new Set<string>(
    Object.keys(catalogueAppFiles).filter(isTelemetryCode)
  );
  const failureTags: CodeList = {
    has: (tag) => hasForm("errorTag", tag, vendorSpaces),
  };

  const planeList = (name: PlaneListName): CodeList => {
    switch (name) {
      case "market":
        return markets;
      case "channel":
        return channels;
      case "adapter":
        return adapters;
      case "model":
        return models;
      case "judgeModel":
        return judgeModels;
      case "attestation":
        return attestations;
      case "serviceClass":
        return classes;
      case "app":
        return apps;
      default:
        return new Set<string>();
    }
  };
  const listOf = (closure: LabelClosure): CodeList => {
    if ("fromPlane" in closure) return planeList(closure.fromPlane);
    if ("form" in closure) {
      const { form } = closure;
      return { has: (value) => hasForm(form, value, vendorSpaces) };
    }
    return new Set<string>(closure);
  };
  // Every other name's labels (LA6), each closed once and kept.
  const openLists = new Map<string, CodeList | undefined>();
  const openList = (metric: string, name: string) => {
    const key = `${metric} ${name}`;
    if (!openLists.has(key)) {
      const closure = labelClosureOf(metric, name);
      openLists.set(key, closure === undefined ? undefined : listOf(closure));
    }
    return openLists.get(key);
  };

  // The workspace's own names, against the lists the hub closed them with (HX140): a label one
  // never carries has an empty list, so it cannot reach a rollup.
  const workspaceLists = new Map<string, CodeList | undefined>();
  const workspaceList = (metric: string, name: string) => {
    const key = `${metric} ${name}`;
    if (!workspaceLists.has(key)) {
      // The EQ round's names are closed the same way, in `core/telemetry/eq.ts` (EQ17), and the
      // beta-gate round's in `core/telemetry/counters.ts` (IN12).
      const values =
        workspaceLabelList(metric, name) ??
        eqLabelList(metric, name) ??
        counterLabelList(metric, name);
      workspaceLists.set(
        key,
        values === undefined ? undefined : new Set<string>(values)
      );
    }
    return workspaceLists.get(key);
  };

  const label = (metric: string, name: string): CodeList | undefined => {
    const workspace = workspaceList(metric, name);
    if (workspace) return workspace;
    const open = openList(metric, name);
    if (open) return open;
    switch (name) {
      case "market":
        return markets;
      case "channel":
        return channels;
      case "adapter":
        return adapters;
      case "population":
        return groups;
      case "type":
        if (metric === "ops.failure") return failureCodes;
        if (metric === "telemetry.dropped") return dropped;
        if (
          metric === "telemetry.unknown_attribute" ||
          metric === "telemetry.content_canary"
        ) {
          return names;
        }
        return undefined;
      case "error_tag":
        return metric === "vendor.refusals" ? refusals : undefined;
      case "class":
        return metric.startsWith("resource.") ? classes : undefined;
      default:
        return undefined;
    }
  };
  const lists: Partial<Record<SpanRollupDimension, CodeList>> = {
    market: markets,
    channel: channels,
    port: ports,
    adapter: adapters,
    population: groups,
    work,
    toolName: toolNames,
    effectClass: effects,
    outcome: outcomes,
    route: routes,
    // The four that had no list (telemetry-privacy I8, decision LA6).
    model: models,
    stage: new Set<string>(writtenSpanLists.stage),
    finishReason: new Set<string>(writtenSpanLists.finishReason),
    errorTag: failureTags,
  };
  return {
    label,
    dimension: (dimension) => lists[dimension],
    familyOf: (tool) => usageToolOf(usageTools, tool)?.family,
  };
}

export interface ObservabilityJobs {
  /** The minute job: every rollup brought up to what has arrived (OV3). */
  minute(): Promise<void>;
  /** Past 35 days merged upward, and the drift checks (OV20, OV3). */
  nightly(): Promise<void>;
  /** The KPI fold (OV9). */
  fold(): Promise<void>;
  /** What the retention job's own catch-up checks against and merges by. */
  settings(): RollupSettings;
  /**
   * Run work no minute job may overlap, such as the nightly merge and the purge after it. A
   * minute job that comes due meanwhile is skipped, and the next one catches up.
   */
  alone<T>(work: () => Promise<T>): Promise<T>;
}

export function createObservabilityJobs(deps: {
  /** This cell's own Postgres. */
  readonly database: typeof db;
  readonly telemetry: Pick<TelemetryHub, "metric">;
  readonly lists: ClosedLists;
  readonly now: () => number;
}): ObservabilityJobs {
  const { database, telemetry } = deps;
  /** The last nightly run's view of who stands behind each day, kept for the retention job. */
  let lookups: MergeUpLookups = nothingKnown;

  const freshLookups = async () => {
    const now = deps.now();
    // Every day that can cross the 35-day line before the next nightly run, with room to spare.
    lookups = await mergeUpLookups(database, {
      from: now - 60 * dayMs,
      to: now - 34 * dayMs,
    });
    return lookups;
  };

  /**
   * One rollup at a time in this process: two runs recomputing the same minutes would race on
   * their rows. Only the scheduler runs these (`EVE_SCHEDULES_DISABLED` on every other replica).
   */
  // Work run alone queues behind the work before it, and `holds` counts what is queued or running,
  // so a minute that comes due while any is held is skipped (finding 264). A flag cleared by the
  // first run to end let a second run beside it, and the minute beside that.
  let tail: Promise<unknown> = Promise.resolve();
  let holds = 0;
  const alone = async <T>(work: () => Promise<T>) => {
    holds += 1;
    const run = tail.then(work);
    tail = run.catch(() => undefined);
    try {
      return await run;
    } finally {
      holds -= 1;
    }
  };

  return {
    alone,
    async minute() {
      // A run still going (a long catch-up, or the night's merge and purge) is left to finish.
      if (holds > 0) return;
      await alone(() => minuteRun());
    },
    async nightly() {
      await nightlyRun();
    },
    async fold() {
      await runKpiFold(database, deps.now());
    },
    settings: () => ({ lists: deps.lists, lookups }),
  };

  async function minuteRun() {
    const report = await rollUpTelemetry(database, {
      now: deps.now(),
      lists: deps.lists,
      lookups,
    });
    // A code that failed its list would have reached a rollup: AL8 pages on this (3.13).
    const suspect = report.points.suspect + report.spans.suspect;
    if (suspect > 0) {
      telemetry.metric("telemetry.content_canary", suspect, {
        type: "rollup",
      });
    }
    const tooOld = report.points.tooOld + report.spans.tooOld;
    if (tooOld > 0) {
      telemetry.metric("telemetry.dropped", tooOld, { type: "too_old" });
    }
    // The accounts behind each split of spans, this hour and the last (F29, decision CCO5), after
    // the rollup, so a failure here never holds it back.
    await foldSplitAccounts(database, deps.now());
  }

  async function nightlyRun() {
    const now = deps.now();
    await mergeUpDays(database, { now, lookups: await freshLookups() });
    const drift = await rollupDrift(database, now);
    for (const type of ["points", "spans", "cost"] as const) {
      const share = drift[type];
      if (share !== undefined) {
        telemetry.metric("telemetry.rollup_drift", share, { type });
      }
    }
    // OB-A's money (OV4, OV20): a closed month folds into `cost_monthly` while every one of its
    // days is still in `cost_daily` (the first three days of the next month, since a month's
    // first day is at most 34 days old then), and days past 35 go after it.
    const today = new Date(now);
    if (today.getUTCDate() <= monthFoldDays) {
      const previous = new Date(
        Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1)
      );
      await foldCostMonth(database, previous.toISOString().slice(0, 7));
    }
    await purgeCostDaily(database, today);
    // Kept as long as the spans they were counted from.
    await purgeSplitAccounts(database, new Date(now - 35 * dayMs));
  }
}
