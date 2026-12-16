/**
 * The closed lists as the writer holds them, in one place both sides read (AL8, 2026-11-30). The
 * telemetry hub and the rollups close every span dimension and every label with these
 * (`closedListsFor` in `compose/observability.ts`), and the operator API checks each code it shows
 * against the same values (`app/ops/api/v1/answers/codes.ts`). Two lists kept apart had drifted:
 * the framework's finish reason "tool-calls" against the port's "tool_calls", a turn's own routes
 * (`card`, `offer`, `reminder`), the erased work code and some ninety point outcomes were on the
 * writer's list and off the reader's, so a code of ours read back as suspected content and paged
 * AL8. `tests/telemetry/read-write-lists.test.ts` holds the two to each other on every dimension.
 *
 * Only lists of codes are here. The plane's own lists (a market, an adapter, a model, an
 * attestation) and the forms (a count, a replica's code, a failure's tag) stay with the
 * composition root, which alone can read them (OV19).
 */
import {
  channelIdSchema,
  llmRouteSchema,
  portIdSchema,
} from "../control-plane/types";
import type { EffectClass } from "../control-plane/types";
import { screenRoute } from "../ports/content-screen";
import { metricNames } from "../ports/telemetry";
import type { SpanOutcome } from "../ports/telemetry";
import { workspaceLabelList } from "./compute";
import { counterLabelList } from "./counters";
import { eqLabelList } from "./eq";
import {
  finishReasons,
  labelClosureOf,
  spanStageNames,
  turnRowRoutes,
} from "./labels";
import { populations } from "./population";
import { erasedWork, workCodes } from "./work";

/** Every outcome a span can end in. */
const spanOutcomes = [
  "ok",
  "failed",
  "denied",
  "skipped",
  "blocked",
  "degraded",
  "duplicate",
  "folded",
  "unknown",
] as const satisfies readonly SpanOutcome[];

const effectClasses = [
  "read",
  "reversible",
  "irreversible",
] as const satisfies readonly EffectClass[];

/**
 * Each span dimension's own list where it is one of codes, as the rollups hold it. A model call's
 * route (triage, coordinator, reply...) and on a turn's own stage spans the route its row says
 * (`turnRowRoutes`): a card, an offer, a reminder, which code answered itself (LA6).
 */
export const writtenSpanLists = {
  channel: channelIdSchema.options,
  port: portIdSchema.options,
  // And the content screen's own guard calls (BW25): off this list, each `model.call` lost its
  // route and was counted as a content canary, which pages (AL8).
  route: [...llmRouteSchema.options, ...turnRowRoutes, screenRoute],
  work: [...workCodes, erasedWork],
  population: populations,
  effectClass: effectClasses,
  outcome: spanOutcomes,
  stage: spanStageNames,
  // The framework's own spelling, as the meter stores it (`finishReason.unified`).
  finishReason: finishReasons,
} as const satisfies Readonly<Record<string, readonly string[]>>;

/**
 * One metric's list for one label, in the order the hub closes it: the workspace's names, the EQ
 * round's, the beta-gate round's, then every other name's (`labelClosureOf`). Undefined where the
 * label is one of the plane's lists, a form, or not closed here.
 */
function writtenLabelList(
  metric: string,
  label: string
): readonly string[] | undefined {
  const own =
    workspaceLabelList(metric, label) ??
    eqLabelList(metric, label) ??
    counterLabelList(metric, label);
  if (own !== undefined) return own;
  const closure = labelClosureOf(metric, label);
  return Array.isArray(closure) ? closure : undefined;
}

/**
 * Every code a label of this name may hold on any metric, where it is a list of codes: what a
 * reader of every metric's points under that label can be shown. A union of closed lists of our
 * own codes, so a person's words are on none of them.
 */
export function writtenLabelValues(label: string): ReadonlySet<string> {
  return new Set(
    metricNames.flatMap((metric) => writtenLabelList(metric, label) ?? [])
  );
}
