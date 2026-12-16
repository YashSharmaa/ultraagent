/**
 * What a deployment says about itself as it starts, for the ledger. Each fact has a key that
 * says when it is the same fact, so a restart repeats nothing and a real change gets a row.
 * It answers "which prompt, which model and which sub-processors were running that day"
 * without anyone having to remember to write it down.
 */
import type { ControlPlane, DataHandling } from "../control-plane/types";
import type { AuditEventInput } from "./events";
import { isAuditCode } from "./events";

const attestationLapseMs = 90 * 24 * 60 * 60 * 1000;

function code(value: string) {
  return isAuditCode(value) ? value : "unspecified";
}

const system = { actor: { kind: "system" } } as const;

/** The facts that can change and change back, each read against the newest row of its kind. */
export const deploymentFactTypes = [
  "config.version_loaded",
  "ai.prompt_deployed",
  "ai.model_route_changed",
  "subprocessor.changed",
] as const;

type FactType = (typeof deploymentFactTypes)[number];

/** The newest row of one kind of fact, as the ledger holds it. */
export interface RecordedFact {
  readonly id: string;
  readonly type: string;
  readonly market?: string | null | undefined;
  readonly adapter?: string | null | undefined;
  readonly rule?: string | null | undefined;
  readonly reasonCode: string | null;
  readonly policyVersion: string | null;
}

/** One kind of fact's scope: a model's route is per market, adapter and route. */
export function deploymentFactKey(fact: {
  readonly type: string;
  readonly market?: string | null | undefined;
  readonly adapter?: string | null | undefined;
  readonly rule?: string | null | undefined;
}) {
  return [
    fact.type,
    fact.market ?? "",
    fact.adapter ?? "",
    fact.rule ?? "",
  ].join("|");
}

export function deploymentEvents(input: {
  readonly plane: ControlPlane;
  readonly policyVersion: string;
  readonly promptVersion?: string | undefined;
  readonly declarations: readonly {
    readonly handling: DataHandling;
    readonly digest: string;
  }[];
  /** A market's model on each route it runs. */
  readonly routes: readonly {
    readonly market: string;
    readonly adapter: string;
    readonly route: string;
    readonly model: string;
  }[];
  readonly now: number;
  /**
   * The newest row of each kind of fact already on the ledger, by `deploymentFactKey` (cold audit
   * 93). A fact the same as its newest row is not recorded again; one that differs is, a change
   * back to an earlier value included, keyed to the row it follows so two replicas starting at
   * once record it once. Left out (the read failed, or a test), each fact is keyed by its value
   * alone, as before: a change back to an earlier value is then not recorded.
   */
  readonly previous?: ReadonlyMap<string, RecordedFact> | undefined;
}): readonly AuditEventInput[] {
  const { plane, policyVersion, now } = input;
  /** The dedupe key for this fact, or undefined when it is the newest row of its kind already. */
  const keyFor = (
    fact: {
      readonly type: FactType;
      readonly market?: string;
      readonly adapter?: string;
      readonly rule?: string;
    },
    value: string,
    key: string
  ): { readonly dedupeKey: string } | undefined => {
    const before = input.previous?.get(deploymentFactKey(fact));
    if (before === undefined) return { dedupeKey: key };
    const held =
      fact.type === "config.version_loaded"
        ? before.policyVersion
        : before.reasonCode;
    const shown = fact.type === "config.version_loaded" ? value : code(value);
    // A value that is not a code is stored as "unspecified", which cannot tell two apart.
    if (shown === "unspecified") return { dedupeKey: key };
    if (held === shown) return undefined;
    return { dedupeKey: `${key}@${before.id}` };
  };
  // Which prompt this process started on, beside the config it read (cold audit 93).
  const started: AuditEventInput = {
    ...system,
    type: "audit.logging_started",
    policyVersion,
  };
  const events: AuditEventInput[] = [
    input.promptVersion
      ? { ...started, reasonCode: code(input.promptVersion) }
      : started,
  ];
  const config = keyFor(
    { type: "config.version_loaded" },
    policyVersion,
    `config:${policyVersion}`
  );
  if (config) {
    events.push({
      ...system,
      type: "config.version_loaded",
      policyVersion,
      ...config,
    });
  }
  const prompt = input.promptVersion
    ? keyFor(
        { type: "ai.prompt_deployed" },
        input.promptVersion,
        `prompt:${input.promptVersion}`
      )
    : undefined;
  if (input.promptVersion && prompt) {
    events.push({
      ...system,
      type: "ai.prompt_deployed",
      policyVersion,
      reasonCode: code(input.promptVersion),
      ...prompt,
    });
  }
  for (const { market, adapter, route, model } of input.routes) {
    const keyed = keyFor(
      { type: "ai.model_route_changed", market, adapter, rule: route },
      model,
      `route:${market}:${adapter}:${route}:${model}`
    );
    if (!keyed) continue;
    events.push({
      ...system,
      type: "ai.model_route_changed",
      market,
      adapter,
      rule: route,
      reasonCode: code(model),
      policyVersion,
      ...keyed,
    });
  }
  for (const record of plane.routeEvals) {
    events.push({
      ...system,
      type: "ai.eval_gate_result",
      adapter: record.adapter,
      rule: record.route,
      reasonCode: code(record.model),
      itemCount: record.passed,
      policyVersion,
      dedupeKey: `eval:${record.adapter}:${record.route}:${record.model}:${record.at}`,
    });
  }
  for (const { handling, digest } of input.declarations) {
    const keyed = keyFor(
      { type: "subprocessor.changed", adapter: handling.adapterId },
      digest,
      `subprocessor:${handling.adapterId}:${digest}`
    );
    if (!keyed) continue;
    events.push({
      ...system,
      type: "subprocessor.changed",
      adapter: handling.adapterId,
      reasonCode: code(digest),
      policyVersion,
      ...keyed,
    });
  }
  for (const [id, attestation] of Object.entries(plane.attestations)) {
    events.push({
      ...system,
      type: "attestation.recorded",
      reasonCode: code(id),
      policyVersion,
      dedupeKey: `attestation:${id}:${attestation.at}`,
    });
    if (now > Date.parse(`${attestation.at}T00:00:00Z`) + attestationLapseMs) {
      events.push({
        ...system,
        type: "attestation.expired",
        reasonCode: code(id),
        policyVersion,
        dedupeKey: `attestation-expired:${id}:${attestation.at}`,
      });
    }
  }
  return events;
}
