/**
 * The bar a market clears before it moves to a model. The same prompt does not behave the
 * same on another model, so a move needs a recorded pass from `pnpm eval:route`. The doctor
 * and the rule on database rows both ask here.
 */
import { decideChainsOf, effectiveLlmRoute } from "./chain";
import { chainCandidates, ownEntry } from "./decide";
import { deployedTriageQuestions } from "./question-digest";
import type { ControlPlane, DecideFamily, LlmRoute } from "./types";

/**
 * The routes a person's reply and its routing run on, and the judge and the memory route, whose
 * verdicts and notes a person relies on unseen (MFA1). The others are measured elsewhere or not here.
 */
export const evaluatedRoutes = [
  "triage",
  "reply",
  "coordinator",
  "deep",
  "judge",
  "memory",
] as const satisfies readonly LlmRoute[];

/** A pass rate below this fails a route, whatever else it did well. */
export const routeEvalPassRate = 0.9;

/** Models change under the same name, so a pass goes stale and asks to be run again. */
const staleAfterMs = 90 * 24 * 60 * 60 * 1000;

type RouteEval = ControlPlane["routeEvals"][number];

/** One model on one route of one adapter, which is what a pass speaks for. */
export type EvaluatedModel = Pick<RouteEval, "adapter" | "route" | "model">;

/**
 * A triage pass speaks for the questions it was taken on, so on other questions, or on none
 * recorded, it is no pass (decision RT2). Every other route is a prompt and a model, as before.
 */
export function routeEvalOnOtherQuestions(
  record: Pick<RouteEval, "route" | "questions">
) {
  return (
    record.route === "triage" && record.questions !== deployedTriageQuestions
  );
}

/**
 * Whether a record is a pass. A count that cannot be one is refused, never read as a rate: more
 * passed than run, no runs, or a part of a run (ES-ROUTE-PLAN; the schema checks neither).
 */
export function routeEvalPassed(
  record: Pick<RouteEval, "passed" | "total" | "route" | "questions">
) {
  return (
    !routeEvalOnOtherQuestions(record) &&
    Number.isInteger(record.passed) &&
    Number.isInteger(record.total) &&
    record.total > 0 &&
    record.passed >= 0 &&
    record.passed <= record.total &&
    record.passed / record.total >= routeEvalPassRate
  );
}

export function routeEvalStale(record: Pick<RouteEval, "at">, now: number) {
  return now > Date.parse(`${record.at}T23:59:59.999Z`) + staleAfterMs;
}

/** The newest record says how it stands, and the later line wins on the same day. */
export function latestRouteEval(plane: ControlPlane, model: EvaluatedModel) {
  return plane.routeEvals
    .filter(
      (record) =>
        record.adapter === model.adapter &&
        record.route === model.route &&
        record.model === model.model
    )
    .toSorted((left, right) => left.at.localeCompare(right.at))
    .at(-1);
}

function identityOf({ adapter, route, model }: EvaluatedModel) {
  return JSON.stringify([adapter, route, model]);
}

/**
 * The eval a quick question's family holds an adapter to. The judge asks only through its own
 * family, so an adapter there that holds a turn's routes speaks for the judge's eval; one that
 * answers quick questions alone has one route to speak for, triage, as every other family's do
 * (decision MFV1).
 */
export function familyEvalRoute(
  plane: ControlPlane,
  market: string,
  adapter: string,
  family: DecideFamily
): "triage" | "judge" {
  if (family !== "judge") return "triage";
  const config = ownEntry(plane.markets, market);
  const stack = config ? ownEntry(plane.stacks, config.stack) : undefined;
  const quickOnly =
    ownEntry(stack?.llm.decideModels ?? {}, adapter) !== undefined &&
    ownEntry(stack?.llm.routes ?? {}, adapter) === undefined;
  return quickOnly ? "triage" : "judge";
}

/** Each route an adapter in a market's quick-question families speaks for, once. */
export function familyEvalRoutes(
  plane: ControlPlane,
  market: string,
  adapter: string,
  families: readonly DecideFamily[]
) {
  return [
    ...new Set(
      families.map((family) => familyEvalRoute(plane, market, adapter, family))
    ),
  ];
}

function modelsOnChain(plane: ControlPlane, market: string) {
  return [
    // No judge call goes out on the route's own chain: it asks through its family, below.
    ...chainCandidates(plane, market, "llm").flatMap(({ adapter }) =>
      evaluatedRoutes
        .filter((route) => route !== "judge")
        .map((route): EvaluatedModel => ({
          adapter,
          route,
          model: effectiveLlmRoute(plane, market, adapter, route).model,
        }))
    ),
    ...[...decideChainsOf(plane, market)].flatMap(([adapter, families]) =>
      familyEvalRoutes(plane, market, adapter, families).map(
        (route): EvaluatedModel => ({
          adapter,
          route,
          model: effectiveLlmRoute(plane, market, adapter, route).model,
        })
      )
    ),
  ];
}

/**
 * What a change put this market on that has no pass. It can take a market off a model
 * freely, so a kill switch is never held up by this.
 */
export function unevaluatedMoves(
  base: ControlPlane,
  next: ControlPlane,
  market: string
): readonly EvaluatedModel[] {
  const before = new Set(modelsOnChain(base, market).map(identityOf));
  return modelsOnChain(next, market).filter((entry) => {
    if (before.has(identityOf(entry))) return false;
    const latest = latestRouteEval(next, entry);
    return !latest || !routeEvalPassed(latest);
  });
}
