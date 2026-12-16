/**
 * The coding workspace's telemetry, closed (observability plan 6.4; decision HX140). For every
 * `compute.*` metric and span, the labels it may carry and every value each may take.
 *
 * A file's name, the last part of a path, a package or a project's name reads as a code to the
 * write-side pattern (`statement_march.pdf` and `pandas-ta` both pass it), so the pattern alone
 * cannot keep one out of a label: only a list can. The hub drops a value that is not on its list and
 * a label its name may not carry, and counts each (`telemetry.content_canary`,
 * `telemetry.unknown_attribute`; AL8 pages on the first), and the rollups check the same lists.
 *
 * The family is closed by default: a `compute.*` or `workspace.*` name with no table here keeps only
 * its market and population, so a new name says here what its labels can be before any of them is
 * kept. A new value goes here, beside the union its emitter types it with.
 */
import { recipeRunFailures } from "../compute/recipes";
import { ownEntry } from "../control-plane/decide";
import { jobRecordStates, workspacePlaces } from "../compute/workspace";
import type { HandBackRefusal } from "../media/active-content";
import { machineStates } from "../ports/compute";
import { activeContentCodes } from "../ports/media";
import type { ActiveContentCode } from "../ports/media";
import { computeErrorTags, computeKillKinds } from "../ports/telemetry";
import type { MetricLabels, SpanAttributes } from "../ports/telemetry";
import { populations } from "./population";

/** `outcome` on `compute.exec_ms` and on the `compute.exec` span: how a command ended. */
export const computeExecOutcomes = ["ok", "failed", "killed"] as const;

/**
 * `kind` on `compute.files`: where a file came from or went. In: their kept file, an earlier
 * version, a page's file, a connector's records, a link upload. Out: a file handed back. And a
 * picture sized before the model saw it.
 */
const computeFileKinds = [
  "original",
  "version",
  "page",
  "connector",
  "upload",
  "hand_back",
  "readback",
] as const;
export type ComputeFileKind = (typeof computeFileKinds)[number];

/** `outcome` on `compute.files`: and for a picture read back, shown, made smaller, or only named. */
export const computeFileOutcomes = [
  "ok",
  "refused",
  "failed",
  "shown",
  "resized",
  "label",
] as const;
export type ComputeFileOutcome = (typeof computeFileOutcomes)[number];

/**
 * A hand-back's own refusals (`core/media/active-content.ts`), beside the active content it names.
 * A record, so a refusal added there and not here fails to compile.
 */
const ownRefusals: Readonly<
  Record<Exclude<HandBackRefusal, ActiveContentCode>, true>
> = {
  format_not_allowed: true,
  name_mismatch: true,
  too_big: true,
  empty: true,
  not_inspected: true,
  card_data: true,
  unsafe_link: true,
  csv_formula: true,
  formula_not_proved: true,
  formula_not_calculated: true,
  formula_error_value: true,
  inspection_mismatch: true,
  picture_metadata: true,
};

/**
 * Why a file did not cross, or which way it went, each from its emitter's own closed list: a
 * listing asked for; a file gone, changed or not theirs; a page's file not listed, not on the page
 * or of a kind not taken; the upload link sent; an upload started, left incomplete or sealed; and a
 * picture only named because the machine could not size it, it was too big to open or to shrink,
 * or its smaller copy was not what was asked for (`agent/lib/compute/readback.ts`).
 */
const fileWays = [
  "list",
  "gone",
  "changed",
  "not_theirs",
  "not_listed",
  "not_on_page",
  "format",
  "link",
  "started",
  "incomplete",
  "sealed",
  "missing",
  "too_many_pixels",
  "too_large",
  "unverified",
] as const;

/** `type` on `compute.files`: one of those, or a hand-back refusal's own code. */
export type ComputeFileType = (typeof fileWays)[number] | HandBackRefusal;
export const computeFileTypes: readonly ComputeFileType[] = [
  ...fileWays,
  // SAFETY: the record's keys are exactly the refusals its type names.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `Object.keys` widens to string.
  ...(Object.keys(ownRefusals) as Exclude<
    HandBackRefusal,
    ActiveContentCode
  >[]),
  ...activeContentCodes,
];

/** How a recipe's run was started (`code_recipe_runs.trigger`). */
const recipeRunTriggers = ["manual", "automation", "chain", "routine"] as const;

/**
 * `outcome` on a recipe's `compute.job` span: done, or why it stopped (`RecipeRunStop` in
 * `agent/lib/compute/recipe-runs.ts`): a run's failures, and the stops before a machine is asked.
 */
const recipeRunOutcomes = [
  "ok",
  ...recipeRunFailures,
  "gone",
  "paused",
  "not_granted",
  "off",
  "busy",
  "queued",
] as const;

/**
 * How a name's labels are closed: each label with a list of its own, and the labels kept as a
 * code because their list lives with the plane (the market, the adapter), which the rollups and
 * the API close, or because our own code mints them (a turn's key, a tool call's id). Any other
 * label is one the name never carries.
 */
interface Closure {
  readonly lists: Readonly<Record<string, readonly string[]>>;
  readonly codes: readonly string[];
}

const pointCodes = ["market"] as const;
const spanCodes = ["market", "turn_key", "tool_call_id"] as const;

/** What every name in the family carries, and all a name with no closure of its own keeps. */
const everyPoint = {
  lists: { population: populations },
  codes: pointCodes,
} as const satisfies Closure;
const everySpan = {
  lists: { population: populations },
  codes: spanCodes,
} as const satisfies Closure;

const metricClosures = {
  "compute.machines": {
    lists: { population: populations, state: machineStates },
    codes: pointCodes,
  },
  "compute.claim_ms": everyPoint,
  "compute.exec_ms": {
    lists: { population: populations, outcome: computeExecOutcomes },
    codes: pointCodes,
  },
  "compute.restore_ms": everyPoint,
  "compute.queue_wait_ms": everyPoint,
  "compute.kill": {
    lists: { population: populations, kind: computeKillKinds },
    codes: pointCodes,
  },
  "compute.snapshot_bytes": everyPoint,
  // 1 while a runner refuses new machines for want of a disk measurement, else 0 (147, B2V22).
  "compute.disk_unmeasured": everyPoint,
  "compute.files": {
    lists: {
      population: populations,
      kind: computeFileKinds,
      outcome: computeFileOutcomes,
      type: computeFileTypes,
    },
    codes: pointCodes,
  },
  // A person's workspace as counts (HX172): by place, and its long jobs by state.
  "workspace.files": {
    lists: { population: populations, kind: workspacePlaces },
    codes: pointCodes,
  },
  "workspace.bytes": {
    lists: { population: populations, kind: workspacePlaces },
    codes: pointCodes,
  },
  "workspace.jobs": {
    lists: { population: populations, state: jobRecordStates },
    codes: pointCodes,
  },
} as const satisfies Readonly<Record<string, Closure>>;

const spanClosures = {
  "compute.exec": {
    lists: {
      population: populations,
      port: ["compute"],
      outcome: computeExecOutcomes,
    },
    codes: [...spanCodes, "adapter"],
  },
  "compute.job": {
    lists: {
      population: populations,
      trigger: recipeRunTriggers,
      step_kind: ["recipe"],
      outcome: recipeRunOutcomes,
    },
    codes: spanCodes,
  },
} as const satisfies Readonly<Record<string, Closure>>;

/** Whether a metric or a span is the workspace's, and so closed here. */
export function isWorkspaceTelemetry(name: string) {
  return name.startsWith("compute.") || name.startsWith("workspace.");
}

/**
 * A workspace label's own list, for the rollups: an empty one for a label its name never carries.
 * Undefined for a name outside the family, and for a label whose list lives with the plane or that
 * is an id, which the caller's own lists close.
 */
export function workspaceLabelList(
  metric: string,
  label: string
): readonly string[] | undefined {
  if (!isWorkspaceTelemetry(metric)) return undefined;
  const closure: Closure = ownEntry(metricClosures, metric) ?? everyPoint;
  const list = ownEntry(closure.lists, label);
  if (list !== undefined) return list;
  return closure.codes.includes(label) ? undefined : [];
}

export interface Closed<T> {
  readonly clean: T;
  /** Labels this name may not carry at all. */
  readonly notAllowed: number;
  /** Values that are not on their label's list. */
  readonly offList: number;
}

/** A label or an attribute value, as the sanitizer leaves it: a code, a number or a flag. */
type Value = string | number | boolean | undefined;

function close<T extends Readonly<Record<string, Value>>>(
  closure: Closure,
  record: T
): Closed<T> {
  let notAllowed = 0;
  let offList = 0;
  const kept: [string, Value][] = [];
  for (const [name, value] of Object.entries(record)) {
    if (value === undefined) continue;
    const list = ownEntry(closure.lists, name);
    if (list === undefined && !closure.codes.includes(name)) {
      notAllowed += 1;
      continue;
    }
    if (list !== undefined && !list.some((each) => each === value)) {
      offList += 1;
      continue;
    }
    kept.push([name, value]);
  }
  return {
    // SAFETY: some of the record's own entries, each under its own name, and every name of a
    // label or attribute record is optional, so what is left is still one.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A subset of a record of optional fields.
    clean: Object.fromEntries(kept) as T,
    notAllowed,
    offList,
  };
}

/** A point's labels, closed: the same labels back for a name outside the family. */
export function closeWorkspaceLabels(
  metric: string,
  labels: MetricLabels
): Closed<MetricLabels> {
  if (!isWorkspaceTelemetry(metric)) {
    return { clean: labels, notAllowed: 0, offList: 0 };
  }
  return close(ownEntry(metricClosures, metric) ?? everyPoint, labels);
}

/**
 * A span's attributes and error tag, closed. A workspace span's tag is one of `computeErrorTags`:
 * any other becomes `unexpected` and is counted, since an exception the person's own code defined
 * would otherwise name itself there.
 */
export function closeWorkspaceSpan(
  name: string,
  attributes: SpanAttributes,
  errorTag: string | undefined
): Closed<SpanAttributes> & { readonly errorTag: string | undefined } {
  if (!isWorkspaceTelemetry(name)) {
    return { clean: attributes, notAllowed: 0, offList: 0, errorTag };
  }
  const closed = close(ownEntry(spanClosures, name) ?? everySpan, attributes);
  if (
    errorTag === undefined ||
    computeErrorTags.some((tag) => tag === errorTag)
  ) {
    return { ...closed, errorTag };
  }
  return { ...closed, offList: closed.offList + 1, errorTag: "unexpected" };
}
