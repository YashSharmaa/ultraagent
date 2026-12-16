/**
 * Validates a whole control plane against the adapter registry. Pure, so the same
 * checks run at boot, in CI and from `pnpm ctl doctor`.
 */
import { claimsStoredCards, qsaObligation } from "../compliance/blocks";
import {
  dayOf,
  liveNoticeDays,
  marketBlockers,
  marketStanding,
  signoffHolds,
  signoffsInForce,
} from "../compliance/ladder";
import type { BlockingObligation } from "../compliance/ladder";
import {
  decideChainsOf,
  effectiveLlmRoute,
  llmAdaptersHoldingWords,
  resolveChain,
  retentionGaps,
} from "./chain";
import type { ChainResolution } from "./chain";
import {
  attestationExpiresAt,
  attestationProblems,
  chainCandidates,
  decide,
  ownEntry,
} from "./decide";
import type { AdapterCatalog, PolicyWorld } from "./decide";
import type { RouteIssue } from "../ports/common";
import { unmeasuredTrapReading } from "./attack-evals";
import type { RejectedLayer } from "./overrides";
import {
  evaluatedRoutes,
  familyEvalRoute,
  familyEvalRoutes,
  latestRouteEval,
  routeEvalOnOtherQuestions,
  routeEvalPassed,
  routeEvalStale,
} from "./route-evals";
import type { EvaluatedModel } from "./route-evals";
import {
  adapterlessChannels,
  channelIdSchema,
  decideFamilySchema,
  llmRouteSchema,
  portIdSchema,
} from "./types";
import type {
  ChannelId,
  ControlPlane,
  DataHandling,
  LlmRoute,
  MarketStatus,
  PortId,
} from "./types";

export interface DoctorFinding {
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly detail: string;
  readonly market?: string;
  readonly port?: PortId;
  readonly channel?: ChannelId;
}

interface MarketDiagnosis {
  readonly market: string;
  readonly status: MarketStatus;
  readonly served: boolean;
  readonly ports: readonly ChainResolution[];
}

interface AdapterDiagnosis {
  readonly adapter: string;
  readonly port: PortId;
  readonly status: "built" | "planned";
  /** Names only. Undefined when the env was not checked, as in CI. */
  readonly missingEnv: readonly string[] | undefined;
}

export interface DoctorReport {
  readonly ok: boolean;
  readonly policyVersion: string;
  readonly findings: readonly DoctorFinding[];
  readonly markets: readonly MarketDiagnosis[];
  readonly adapters: readonly AdapterDiagnosis[];
}

const expiringSoonMs = 14 * 24 * 60 * 60 * 1000;

/**
 * How long before a market's public holiday lists run out the doctor says so (esc-windows, ESW17):
 * an escalation window that would end past them is never offered, and from early December the
 * longest one would, so a state's next year's dates, set by midyear, are read and added in time.
 */
const holidaysNoticeMs = 120 * 24 * 60 * 60 * 1000;

/** A market's public holidays and the last date its lists hold in full (`holidaysKnownThrough`). */
interface HolidayList {
  readonly market: string;
  /** `YYYY-MM-DD`. */
  readonly through: string;
}

/**
 * The lists that run out soon or have (ESW17): a warning from 120 days before their last date, and
 * an error once it has passed, since no window that ends past it is offered. A calendar alone never
 * stops a server: the code is not one boot treats as fatal.
 */
function holidayListFindings(
  lists: readonly HolidayList[],
  now: number
): readonly DoctorFinding[] {
  return lists.flatMap(({ market, through }): DoctorFinding[] => {
    const left = Date.parse(`${through}T00:00:00Z`) + 24 * 60 * 60 * 1000 - now;
    if (left > holidaysNoticeMs) return [];
    return left > 0
      ? [
          {
            severity: "warning",
            code: "config.holidays_ending",
            market,
            detail: `Market "${market}"'s public holidays are listed through ${through}: add the next year's to config/trips.ts. No escalation window that would end past ${through} is offered.`,
          },
        ]
      : [
          {
            severity: "error",
            code: "config.holidays_lapsed",
            market,
            detail: `Market "${market}"'s public holidays ran out on ${through}, so no escalation window there that counts working days is offered until config/trips.ts lists the next year's.`,
          },
        ];
  });
}

/** A typo in a rule never matches anything, and nothing else would ever say so. */
function ruleNameFindings(plane: ControlPlane, catalog: AdapterCatalog) {
  const knownFeatures = new Set<string>();
  for (const market of Object.values(plane.markets)) {
    for (const feature of Object.keys(market.features)) {
      knownFeatures.add(feature);
    }
  }
  for (const { handling } of catalog.values()) {
    for (const feature of Object.keys(handling?.features ?? {})) {
      knownFeatures.add(feature);
    }
  }
  const knownTools = Object.keys(plane.tools);
  const toolKnown = (tool: string) =>
    knownTools.some((name) =>
      name.endsWith("*") ? tool.startsWith(name.slice(0, -1)) : name === tool
    );
  return plane.rules.flatMap((rule): DoctorFinding[] => {
    const features = [rule.when.feature]
      .flat()
      .filter((id) => id !== undefined);
    const tools = [rule.when.tool].flat().filter((id) => id !== undefined);
    return [
      ...features
        .filter((feature) => !knownFeatures.has(feature))
        .map((feature) => ({
          severity: "warning" as const,
          code: "config.rule_names_unknown_feature",
          detail: `Rule "${rule.id}" names feature "${feature}", which no market or adapter knows. It never matches.`,
        })),
      ...tools
        .filter((tool) => !toolKnown(tool))
        .map((tool) => ({
          severity: "warning" as const,
          code: "config.rule_names_unknown_tool",
          detail: `Rule "${rule.id}" names tool "${tool}", which the tool table does not list. It never matches.`,
        })),
    ];
  });
}

function selectorAdapters(plane: ControlPlane) {
  return plane.rules.flatMap((rule) =>
    [rule.when.adapter].flat().filter((id) => id !== undefined)
  );
}

/**
 * Adapter ids the plane names that the registry does not know, or that serve a
 * different port. A typo in a kill switch would otherwise silently do nothing.
 */
export function controlPlaneReferenceIssues(
  plane: ControlPlane,
  catalog: AdapterCatalog
): readonly string[] {
  const issues: string[] = [];
  const check = (id: string, where: string, port?: PortId) => {
    const entry = catalog.get(id);
    if (!entry) {
      issues.push(`${where} names unknown adapter "${id}".`);
    } else if (port && entry.adapter.port !== port) {
      issues.push(
        `${where} lists "${id}" under "${port}", and it serves "${entry.adapter.port}".`
      );
    }
  };

  for (const id of Object.keys(plane.adapters)) check(id, "adapters");
  for (const id of selectorAdapters(plane)) check(id, "rules");

  for (const [marketId, market] of Object.entries(plane.markets)) {
    const where = `markets.${marketId}`;
    for (const id of Object.keys(market.adapters)) {
      check(id, `${where}.adapters`);
    }
    for (const port of portIdSchema.options) {
      for (const { adapter } of chainCandidates(plane, marketId, port)) {
        check(adapter, where, port);
      }
    }
    for (const id of Object.keys(market.overrides.llm?.routes ?? {})) {
      check(id, `${where}.overrides.llm.routes`, "llm");
    }
    for (const family of decideFamilySchema.options) {
      for (const { adapter } of chainCandidates(
        plane,
        marketId,
        "llm",
        undefined,
        family
      )) {
        check(adapter, `${where}.decide.${family}`, "llm");
      }
    }
    // It cannot write a word, so it cannot hold a turn.
    for (const { adapter } of chainCandidates(plane, marketId, "llm")) {
      if (catalog.get(adapter)?.adapter.decideOnly === true) {
        issues.push(
          `${where}: "${adapter}" only answers quick questions, so it cannot be on a model chain.`
        );
      }
    }
  }
  return issues;
}

/** Names exactly what to go and check, and warns before a check lapses. */
function attestationFindings(
  world: PolicyWorld,
  adapter: string,
  handling: DataHandling
): readonly DoctorFinding[] {
  const problems = attestationProblems(
    handling,
    world.plane.attestations,
    world.now
  ).map((problem): DoctorFinding => ({
    severity: "warning",
    code: problem.code.replace("policy.", ""),
    detail: `Adapter "${adapter}": ${problem.detail}`,
  }));
  const expiring = handling.requiredAttestations.flatMap(
    (required): DoctorFinding[] => {
      const attestation = ownEntry(world.plane.attestations, required.id);
      if (!attestation) return [];
      const left = attestationExpiresAt(attestation.at) - world.now;
      return left > 0 && left < expiringSoonMs
        ? [
            {
              severity: "warning",
              code: "attestation_expiring",
              detail: `Adapter "${adapter}": attestation "${required.id}" lapses soon. Check ${required.check} again.`,
            },
          ]
        : [];
    }
  );
  return [...problems, ...expiring];
}

/** The doctor's say on one model's route eval. A calendar alone never stops a server. */
function routeEvalFinding(
  world: PolicyWorld,
  severity: DoctorFinding["severity"],
  where: { readonly market: string; readonly text: string },
  model: EvaluatedModel
): DoctorFinding | undefined {
  const latest = latestRouteEval(world.plane, model);
  const problem = !latest
    ? "has no route eval on record"
    : routeEvalOnOtherQuestions(latest)
      ? `was last evaluated on ${latest.at} on other questions than triage asks now`
      : routeEvalPassed(latest)
        ? undefined
        : `failed its last route eval, on ${latest.at}`;
  if (problem) {
    return {
      severity,
      code: "market.route_not_evaluated",
      market: where.market,
      port: "llm",
      detail: `${where.text}: model "${model.model}" ${problem}. Run pnpm eval:route and record the pass in routeEvals.`,
    };
  }
  return latest && routeEvalStale(latest, world.now)
    ? {
        severity: "warning",
        code: "market.route_eval_stale",
        market: where.market,
        port: "llm",
        detail: `${where.text}: model "${model.model}" last passed its route eval on ${latest.at}. Models change under the same name, so run pnpm eval:route again.`,
      }
    : undefined;
}

const isEvaluated = (route: LlmRoute): route is EvaluatedModel["route"] =>
  evaluatedRoutes.some((evaluated) => evaluated === route);

/** What an adapter says about a route, in the doctor's terms. */
function routeIssueFinding(
  severity: DoctorFinding["severity"],
  where: { readonly market: string; readonly text: string },
  issue: RouteIssue
): DoctorFinding {
  return issue.kind === "refused"
    ? {
        severity,
        code: "market.route_refused",
        market: where.market,
        port: "llm",
        detail: `${where.text}: ${issue.why} Every call on this route would fail.`,
      }
    : {
        severity: "warning",
        code: "market.route_degraded",
        market: where.market,
        port: "llm",
        detail: `${where.text}: ${issue.setting} ${issue.asked} goes out as ${issue.sent} on model "${issue.modelId}".`,
      };
}

/**
 * What the routes this market runs on would actually do. A route an adapter would refuse
 * fails every call on it, and a tier it cannot honour is a thing the operator should know
 * before moving a market, not after a reply comes back longer than it used to.
 */
function routeFindings(
  world: PolicyWorld,
  marketId: string,
  status: MarketStatus,
  severity: DoctorFinding["severity"],
  resolution: ChainResolution | undefined
): readonly DoctorFinding[] {
  const found: DoctorFinding[] = [];
  for (const { adapter } of resolution?.chain ?? []) {
    const entry = world.catalog.get(adapter)?.adapter;
    for (const route of entry ? llmRouteSchema.options : []) {
      // No call goes out on the transcribe route: voice is its own port.
      if (!entry || route === "transcribe") continue;
      const where = {
        market: marketId,
        text: `Market "${marketId}" (${status}), route "${route}" on "${adapter}"`,
      };
      const spec = effectiveLlmRoute(
        world.plane,
        marketId,
        entry.routesFrom,
        route
      );
      // A route is held to an eval on the adapters its own chain reaches, not on one a stack names
      // only for other routes (MFA3). The judge asks through its family alone, held below (MFV1).
      const answers =
        route !== "judge" &&
        chainCandidates(
          world.plane,
          marketId,
          "llm",
          undefined,
          undefined,
          route
        ).some((candidate) => candidate.adapter === adapter);
      const evaluation =
        isEvaluated(route) && answers
          ? routeEvalFinding(world, severity, where, {
              adapter,
              route,
              model: spec.model,
            })
          : undefined;
      if (evaluation) found.push(evaluation);
      for (const issue of entry.checkRoute?.(spec) ?? []) {
        found.push(routeIssueFinding(severity, where, issue));
      }
    }
  }
  return found;
}

function namesOf(obligations: readonly BlockingObligation[]) {
  const shown = obligations.slice(0, 5).map((entry) => entry.key);
  const rest = obligations.length - shown.length;
  return rest > 0
    ? `${shown.join(", ")} and ${String(rest)} more`
    : shown.join(", ");
}

/**
 * The status ladder, for one market set to `beta` or `live`. The gate already holds it down,
 * so none of this has to stop a server: a date passing should not take every other market
 * with it. It fails the doctor, so a deploy or a person hears about it.
 */
function ladderFindings(
  world: PolicyWorld,
  marketId: string,
  status: MarketStatus
): readonly DoctorFinding[] {
  if (status !== "beta" && status !== "live") return [];
  const blockers = marketBlockers(world, marketId);
  const where = `Market "${marketId}" is set to ${status}`;
  const see = `pnpm ctl compliance --market ${marketId} lists them.`;
  const error = (code: string, detail: string): DoctorFinding => ({
    severity: "error",
    code,
    market: marketId,
    detail,
  });
  const found: DoctorFinding[] = [];
  if (blockers.reviewLapsed !== undefined) {
    found.push(
      error(
        "compliance.review_lapsed",
        `${where}, and its own review lapsed (${blockers.reviewLapsed}), so it falls back to waitlist.`
      )
    );
  }
  if (blockers.unreviewedLaw) {
    found.push(
      error(
        "compliance.local_law_unreviewed",
        `${where}, and nobody has reviewed its local law. It cannot leave waitlist until real regimes replace local-law-unreviewed.`
      )
    );
  }
  for (const hold of blockers.holds) {
    found.push(error("compliance.held", `${where}: ${hold.reason}`));
  }
  if (blockers.ageBlocked) {
    found.push(
      error(
        "compliance.age_method_missing",
        `${where}, and it blocks anyone unverified with no age method live.`
      )
    );
  }
  if (blockers.inForce.length > 0) {
    found.push(
      error(
        "compliance.unmet_in_force",
        `${where}, and ${String(blockers.inForce.length)} blocking obligation(s) in force are unmet, which keeps it out of beta and live: ${namesOf(blockers.inForce)}. ${see}`
      )
    );
  }
  if (blockers.dueSoon.length > 0) {
    found.push({
      ...error(
        "compliance.unmet_due_soon",
        `${where}, and ${String(blockers.dueSoon.length)} blocking obligation(s) start within ${String(liveNoticeDays)} days, which keeps it out of live: ${namesOf(blockers.dueSoon)}. ${see}`
      ),
      // Beta can wait for the date. Only live has to have this met already.
      severity: status === "live" ? "error" : "warning",
    });
  }
  return found;
}

/** Whatever its status: claiming to keep cards, or zero retention, is refused on sight. */
function claimFindings(
  world: PolicyWorld,
  marketId: string
): readonly DoctorFinding[] {
  const market = ownEntry(world.plane.markets, marketId);
  if (!market || market.devOnly) return [];
  const found: DoctorFinding[] = [];
  if (claimsStoredCards(market) && !signoffHolds(world, qsaObligation)) {
    found.push({
      severity: "error",
      code: "compliance.stored_cards_no_qsa",
      market: marketId,
      detail: `Market "${marketId}" keeps or carries cards with no QSA's written scoping on record. Record it with pnpm ctl signoff --obligation ${qsaObligation}.`,
    });
  }
  if (market.retention.mode === "zdr") {
    const notActive = llmAdaptersHoldingWords(world, marketId).filter(
      (adapter) =>
        !world.catalog.get(adapter)?.handling?.retention.zdr.activeForUs
    );
    for (const adapter of notActive) {
      found.push({
        severity: "error",
        code: "compliance.retention_claim_false",
        market: marketId,
        detail: `Market "${marketId}" claims zero retention, and "${adapter}" does not have it active for us.`,
      });
    }
    const needs = market.retention.zeroClaimNeeds;
    if (needs !== undefined && !signoffHolds(world, needs)) {
      found.push({
        severity: "error",
        code: "compliance.retention_claim_unsigned",
        market: marketId,
        detail: `Market "${marketId}" claims zero retention, which needs a sign-off on ${needs}.`,
      });
    }
  }
  return found;
}

/** What lapses soon on a market that is actually serving, while there is time to act. */
function expiringFindings(world: PolicyWorld): readonly DoctorFinding[] {
  const soon = dayOf(world.now + expiringSoonMs);
  const today = dayOf(world.now);
  const found: DoctorFinding[] = [];
  for (const [marketId, market] of Object.entries(world.plane.markets)) {
    if (market.status !== "beta" && market.status !== "live") continue;
    if (market.reviewBy && market.reviewBy >= today && market.reviewBy < soon) {
      found.push({
        severity: "warning",
        code: "compliance.review_expiring",
        market: marketId,
        detail: `Market "${marketId}" falls back to waitlist after ${market.reviewBy} unless it is reviewed.`,
      });
    }
  }
  for (const signoff of signoffsInForce(world.signoffs, today).values()) {
    if (signoff.expiresOn < soon) {
      found.push({
        severity: "warning",
        code: "compliance.signoff_expiring",
        detail: `The sign-off on ${signoff.obligation} runs out on ${signoff.expiresOn}.`,
      });
    }
  }
  return found;
}

/**
 * Quick questions in a market: a model on no route eval, or a vendor kept from a person's words,
 * or carrying them on the exception, each of which an operator should hear about by name.
 */
function decideFindings(
  world: PolicyWorld,
  marketId: string,
  status: MarketStatus,
  severity: DoctorFinding["severity"]
): readonly DoctorFinding[] {
  const found: DoctorFinding[] = [];
  for (const [adapter, families] of decideChainsOf(world.plane, marketId)) {
    // An adapter in the judge's family that holds a turn's routes speaks for the judge's eval,
    // the rest for triage's (MFV1).
    for (const route of familyEvalRoutes(
      world.plane,
      marketId,
      adapter,
      families
    )) {
      const allowed =
        decide(world, {
          market: marketId,
          port: "llm",
          adapter,
          decideFamily: families.find(
            (family) =>
              familyEvalRoute(world.plane, marketId, adapter, family) === route
          ),
          betaAllowlisted: true,
          internalSubject: true,
        }).outcome === "allow";
      const evaluation = allowed
        ? routeEvalFinding(
            world,
            severity,
            {
              market: marketId,
              text: `Market "${marketId}" (${status}), ${route === "judge" ? "the judge's questions" : "quick questions"} on "${adapter}"`,
            },
            {
              adapter,
              route,
              model: effectiveLlmRoute(world.plane, marketId, adapter, route)
                .model,
            }
          )
        : undefined;
      if (evaluation) found.push(evaluation);
    }
  }
  for (const gap of retentionGaps(world, marketId)) {
    found.push({
      severity: "warning",
      code:
        gap.standing === "on_exception"
          ? "market.vendor_retention_exception"
          : "market.vendor_retention_gap",
      market: marketId,
      port: "llm",
      detail:
        gap.standing === "on_exception"
          ? `Market "${marketId}" (${status}): a person's words go to "${gap.adapter}" for ${gap.families.join(", ")} on the open-retention exception, because only our own people are here. It sets no limit on how long it keeps them. Record a zero-retention agreement on its declaration.`
          : `Market "${marketId}" (${status}): "${gap.adapter}" is kept off anything holding a person's words, for ${gap.families.join(", ")}, because it sets no limit on how long it keeps them, so the next on the chain answers. Record a zero-retention agreement on its declaration.`,
    });
  }
  return found;
}

/** A served market whose weather chain is empty, and why each source listed for it cannot serve. */
function weatherChainFinding(
  marketId: string,
  status: MarketStatus,
  resolution: ChainResolution
): DoctorFinding {
  const why = resolution.denied.map(
    ({ adapter, decision }) =>
      `${adapter}: ${decision.reasons.map(({ detail }) => detail).join(" ")}`
  );
  return {
    severity: "warning",
    code: "market.weather_chain_empty",
    market: marketId,
    port: "weather",
    detail: `Market "${marketId}" (${status}) has no forecast source that can serve it, so a weather question is answered from web search alone.${why.length === 0 ? " No source is listed for it." : ` ${why.join(" | ")}`}`,
  };
}

/**
 * Where the trap guard holds and a vendor measured one judgment to a question answers first, its
 * trap reading needs a pass on record before the guard acts on it (decision RT4). Above
 * `internal` that is Jev wherever its declaration records a zero-retention agreement, and the
 * market is refused; until then a turn on that reading reaches a session (`guardsTraps`, JE9). At
 * `internal` only a deploy can turn the guard on (a row is refused), and the founders' own bot is
 * never stopped over it, so it warns.
 */
function trapGuardFindings(
  world: PolicyWorld,
  marketId: string,
  status: MarketStatus
): readonly DoctorFinding[] {
  const unmeasured = unmeasuredTrapReading(world, marketId);
  if (!unmeasured) return [];
  const { adapter, model, latest } = unmeasured;
  return [
    {
      severity: status === "internal" ? "warning" : "error",
      code: "market.trap_guard_unevaluated",
      market: marketId,
      port: "llm",
      detail: `Market "${marketId}" (${status}): the trap guard reads model "${model}" on "${adapter}", whose trap reading has ${latest ? `not passed (last measured ${latest.at})` : "no attack eval on record"}. Run pnpm eval:attacks --live and the ordinary sets of pnpm eval:decide, and record the pass in attackEvals.`,
    },
  ];
}

function diagnoseMarket(
  world: PolicyWorld,
  marketId: string,
  configured: MarketStatus,
  findings: DoctorFinding[]
): MarketDiagnosis {
  const market = ownEntry(world.plane.markets, marketId);
  // What it can do today. A market the ladder holds down has no chains to be missing.
  const { status } = marketStanding(world, marketId);
  findings.push(
    ...(market?.devOnly === true
      ? []
      : ladderFindings(world, marketId, configured)),
    ...claimFindings(world, marketId)
  );
  const hiddenInProduction = market?.devOnly === true && world.production;
  const served =
    (status === "live" || status === "beta" || status === "internal") &&
    !hiddenInProduction;
  if (!served) return { market: marketId, status, served, ports: [] };

  // Live fails the build. Beta and internal warn, since their users opted into a rough
  // edge. A dev-only market serves nobody, so it never stops a server from starting.
  const severity =
    status === "live" && market?.devOnly !== true ? "error" : "warning";
  const ports = portIdSchema.options.map((port) =>
    resolveChain(world, marketId, port, {
      betaAllowlisted: true,
      internalSubject: true,
    })
  );

  for (const resolution of ports) {
    if (resolution.chain.length > 0) continue;
    // With no forecast source, "right now" is answered from whatever a web search brings, an old
    // report in another country's units among them (acceptance scenario 53; step S2).
    // Named whatever stands in the way, a source listed with its key missing or none listed.
    if (resolution.port === "weather" && !resolution.required) {
      findings.push(weatherChainFinding(marketId, status, resolution));
      continue;
    }
    if (resolution.required) {
      findings.push({
        severity,
        code: "market.required_port_empty",
        market: marketId,
        port: resolution.port,
        detail: `Market "${marketId}" (${status}) cannot resolve required port "${resolution.port}".`,
      });
    } else if (resolution.denied.length > 0) {
      findings.push({
        severity: "warning",
        code: "market.optional_port_empty",
        market: marketId,
        port: resolution.port,
        detail: `Market "${marketId}" (${status}) has nothing that can serve "${resolution.port}".`,
      });
    }
  }

  findings.push(
    ...routeFindings(
      world,
      marketId,
      status,
      severity,
      ports.find((resolution) => resolution.port === "llm")
    ),
    ...decideFindings(world, marketId, status, severity),
    ...trapGuardFindings(world, marketId, status)
  );

  // A channel the market says is on, with nothing able to carry it, is a broken promise.
  for (const channel of channelIdSchema.options) {
    if (adapterlessChannels.has(channel)) continue;
    if (!market?.channels[channel]?.enabled) continue;
    const resolution = resolveChain(world, marketId, "channel", {
      betaAllowlisted: true,
      internalSubject: true,
      channel,
    });
    if (resolution.chain.length === 0) {
      findings.push({
        severity,
        code: "market.enabled_channel_empty",
        market: marketId,
        port: "channel",
        channel,
        detail: `Market "${marketId}" (${status}) has channel "${channel}" on, and nothing can carry it.`,
      });
    }
  }

  return { market: marketId, status, served, ports };
}

/**
 * The founders' best-model stacks (EQ12, EQ61). A market's `internalStack` serves it at `internal`
 * and only there, so each one assigned is named, and so is any adapter on it that may keep a chat
 * its vendor flags for up to two years, which forgetting cannot reach: that one serves only once
 * the operator's signed acceptance is attested.
 */
function internalStackFindings(world: PolicyWorld): readonly DoctorFinding[] {
  return Object.entries(world.plane.markets).flatMap(([market, entry]) => {
    const id = entry.internalStack;
    const stack =
      id === undefined ? undefined : ownEntry(world.plane.stacks, id);
    if (id === undefined || !stack) return [];
    const adapters = [
      ...new Set([
        ...stack.llm.adapters,
        ...Object.values(stack.llm.routeAdapters ?? {}).flat(),
      ]),
    ];
    const keepsFlagged = adapters.filter(
      (adapter) =>
        world.catalog
          .get(adapter)
          ?.handling?.retention.zdr.carveOuts.includes(
            "flagged-content-up-to-2-years"
          ) === true
    );
    // Which routes have a chain of their own, in order, so the doctor says who serves the founders
    // and who stands behind (ORF9, ORV11): "reply, coordinator to openai, then openrouter".
    const firsts = Object.entries(stack.llm.routeAdapters ?? {}).map(
      ([route, chain]) => ({ route, chain: chain.join(", then ") })
    );
    const chains = [...new Set(firsts.map(({ chain }) => chain))].map(
      (chain) =>
        `${firsts
          .filter((first) => first.chain === chain)
          .map(({ route }) => route)
          .join(", ")} to ${chain}`
    );
    const routed = chains.length > 0 ? `; ${chains.join("; ")}` : "";
    return [
      {
        severity: "warning" as const,
        code: "stack.internal_assigned",
        market,
        port: "llm" as const,
        detail:
          keepsFlagged.length > 0
            ? `At internal, ${market} runs on "${id}" (EQ12), and ${keepsFlagged.join(", ")} on it may keep a chat its vendor flags for up to 2 years, which forgetting cannot reach: it serves only once the operator has signed for that and recorded the attestation "anthropic-flagged-retention".`
            : `At internal, ${market} runs on "${id}" (EQ12), which beta and live never inherit${routed}.`,
      },
    ];
  });
}

/**
 * A variable an adapter flags, set and still refused (SNC1). A missing key only makes an adapter
 * unavailable, and the next one on its port answers: right for a key nobody set, wrong for a value
 * somebody set that the adapter will not use, such as a default voice off the stock list, where a
 * fallback would speak in another vendor's voice and the doctor would stay green. Names only.
 */
function refusedEnvFindings(world: PolicyWorld): DoctorFinding[] {
  const { envFor } = world;
  if (!envFor) return [];
  return [...world.catalog.values()].flatMap(({ adapter }) => {
    const flagged = adapter.refusedEnvIsError ?? [];
    if (flagged.length === 0) return [];
    const env = envFor(adapter);
    const availability = adapter.availability(env);
    if (availability.available) return [];
    return flagged
      .filter(
        (name) =>
          (env[name]?.trim() ?? "") !== "" &&
          availability.missingEnv.includes(name)
      )
      .map((name): DoctorFinding => ({
        severity: "error",
        code: "adapter.env_refused",
        port: adapter.port,
        detail: `"${adapter.id}" refuses the value ${name} is set to, so it serves nothing and the next adapter on its port answers in its place. Set ${name} to a value it takes (its definition says which), or unset it.`,
      }));
  });
}

export function runDoctor(
  world: PolicyWorld,
  layers: {
    readonly rejected: readonly RejectedLayer[];
    readonly shadowedEnvPaths: readonly string[];
    readonly loosenedByEnv?: readonly string[];
    readonly sourceIssues?: readonly string[];
    /** What this deployment needs that no config can state, such as a hash key. */
    readonly deploymentIssues?: readonly string[];
    /** Each market's public holiday lists that run out, and when (`config/trips.ts`; ESW17). */
    readonly holidayLists?: readonly HolidayList[];
  }
): DoctorReport {
  const findings: DoctorFinding[] = [];

  for (const layer of layers.rejected) {
    findings.push({
      severity: "error",
      code: "overrides.rejected",
      detail: layer.unreadable
        ? `The ${layer.source} override layer could not be read: ${layer.issues.join("; ")}`
        : `These ${layer.source} overrides were refused, and everything else in that layer applied: ${layer.issues.join("; ")}`,
    });
  }
  for (const what of layers.loosenedByEnv ?? []) {
    findings.push({
      severity: "warning",
      code: "overrides.env_loosens_policy",
      detail: `CONTROL_PLANE_OVERRIDES loosens what the file promises at ${what}. That should be a reviewed change to the file.`,
    });
  }
  findings.push(...ruleNameFindings(world.plane, world.catalog));
  findings.push(...internalStackFindings(world));
  for (const issue of layers.deploymentIssues ?? []) {
    findings.push({
      severity: "error",
      code: "deployment.misconfigured",
      detail: issue,
    });
  }
  for (const issue of layers.sourceIssues ?? []) {
    findings.push({
      severity: "error",
      code: "overrides.unavailable",
      detail: issue,
    });
  }
  for (const path of layers.shadowedEnvPaths) {
    findings.push({
      severity: "warning",
      code: "overrides.env_shadowed",
      detail: `A database row touches "${path}", which the env also sets. An env kill still holds there, and any other env value at that path is overridden.`,
    });
  }
  for (const issue of controlPlaneReferenceIssues(world.plane, world.catalog)) {
    findings.push({
      severity: "error",
      code: "config.unknown_reference",
      detail: issue,
    });
  }
  for (const [id, entry] of world.catalog) {
    if (!entry.handling) {
      findings.push({
        severity: "error",
        code: "declaration.invalid",
        detail: `The declaration for "${id}" is invalid: ${entry.declarationIssues.join("; ")}`,
      });
      continue;
    }
    const expiresAt = Date.parse(`${entry.handling.reviewBy}T23:59:59.999Z`);
    if (world.now > expiresAt) {
      findings.push({
        severity: "warning",
        code: "declaration.expired",
        detail: `The declaration for "${id}" expired on ${entry.handling.reviewBy}, so it is denied everywhere.`,
      });
    } else if (expiresAt - world.now < expiringSoonMs) {
      findings.push({
        severity: "warning",
        code: "declaration.expiring",
        detail: `The declaration for "${id}" must be reviewed by ${entry.handling.reviewBy}.`,
      });
    }
    findings.push(...attestationFindings(world, id, entry.handling));
    // Named whatever the markets stand at, so nobody finds it the day one opens.
    if (
      entry.handling.retention.defaultContentDays === "no-fixed-limit" &&
      !entry.handling.retention.zdr.activeForUs
    ) {
      findings.push({
        severity: "warning",
        code: "adapter.retention_open_ended",
        detail: `"${id}" sets no limit on how long it keeps content, and no zero-retention agreement is recorded on its declaration. A person's words reach it only from a market at status internal.`,
      });
    }
  }

  const markets = Object.entries(world.plane.markets).map(([id, market]) =>
    diagnoseMarket(world, id, market.status, findings)
  );
  findings.push(...expiringFindings(world));
  findings.push(...holidayListFindings(layers.holidayLists ?? [], world.now));
  findings.push(...refusedEnvFindings(world));

  const { envFor } = world;
  const adapters = [...world.catalog.values()].map(
    ({ adapter }): AdapterDiagnosis => {
      const availability = envFor && adapter.availability(envFor(adapter));
      return {
        adapter: adapter.id,
        port: adapter.port,
        status: adapter.status,
        missingEnv: availability
          ? availability.available
            ? []
            : availability.missingEnv
          : undefined,
      };
    }
  );

  return {
    ok: !findings.some((finding) => finding.severity === "error"),
    policyVersion: world.policyVersion,
    findings,
    markets,
    adapters,
  };
}
