import { EmptyChainError } from "../ports/common";
import {
  chainCandidates,
  decide,
  decideCell,
  decideMarketStatus,
  ownEntry,
} from "./decide";
import type { PolicyAction, PolicyWorld } from "./decide";
import type {
  ChannelId,
  ControlPlane,
  DecideFamily,
  Decision,
  DecisionReason,
  LlmRoute,
  LlmRouteSpec,
  MarketId,
  PortId,
} from "./types";
import { decideFamilySchema, llmRouteSpecSchema } from "./types";

export interface ChainEntry {
  readonly adapter: string;
  readonly channel?: ChannelId;
  readonly decision: Decision;
}

export interface ChainResolution {
  readonly market: MarketId;
  readonly port: PortId;
  readonly policyVersion: string;
  /** Adapters that passed every step, in the market's order. */
  readonly chain: readonly ChainEntry[];
  /** Everything listed that did not pass, with the exact reasons. */
  readonly denied: readonly ChainEntry[];
  /** True when the control plane says a market cannot run without this port. */
  readonly required: boolean;
  /** Set when the chain is empty. Traffic never falls through to anything else. */
  readonly error: EmptyChainError | null;
}

export type ChainOptions = Omit<PolicyAction, "market" | "port" | "adapter">;

/**
 * The ordered adapters a market may use for a port. Fallbacks are built only
 * from adapters that passed everything. An empty chain is a typed error.
 */
export function resolveChain(
  world: PolicyWorld,
  market: MarketId,
  port: PortId,
  options: ChainOptions = {}
): ChainResolution {
  const chain: ChainEntry[] = [];
  const denied: ChainEntry[] = [];

  for (const candidate of chainCandidates(
    world.plane,
    market,
    port,
    options.channel,
    options.decideFamily,
    options.route,
    options.inGroup
  )) {
    const channel = candidate.channel ?? options.channel;
    const decision = decide(world, {
      ...options,
      market,
      port,
      adapter: candidate.adapter,
      channel,
    });
    (decision.outcome === "allow" ? chain : denied).push({
      adapter: candidate.adapter,
      channel,
      decision,
    });
  }

  return {
    market,
    port,
    policyVersion: world.policyVersion,
    chain,
    denied,
    required: world.plane.requiredPorts.includes(port),
    error:
      chain.length > 0
        ? null
        : new EmptyChainError(
            market,
            port,
            emptyChainReasons(world, market, options, denied)
          ),
  };
}

function emptyChainReasons(
  world: PolicyWorld,
  market: MarketId,
  options: ChainOptions,
  denied: readonly ChainEntry[]
): readonly DecisionReason[] {
  if (denied.length > 0) {
    return denied.flatMap((entry) => entry.decision.reasons);
  }
  const marketReasons = [
    ...decideMarketStatus(world, { ...options, market }),
    ...decideCell(world.plane, market),
  ];
  return marketReasons.length > 0
    ? marketReasons
    : [
        {
          step: "toggle",
          code: "toggle.port_unlisted",
          detail: `Market "${market}" lists no adapter for this port.`,
        },
      ];
}

/** The chain, or the typed error. Callers cannot mistake empty for "try anyway". */
export function chainOrThrow(resolution: ChainResolution) {
  if (resolution.error) throw resolution.error;
  return resolution.chain;
}

/** Each adapter that answers quick questions in a market, and in which families. */
export function decideChainsOf(plane: ControlPlane, market: MarketId) {
  const families = new Map<string, DecideFamily[]>();
  for (const family of decideFamilySchema.options) {
    for (const { adapter } of chainCandidates(
      plane,
      market,
      "llm",
      undefined,
      family
    )) {
      families.set(adapter, [...(families.get(adapter) ?? []), family]);
    }
  }
  return families;
}

/** Everyone a market's model calls can reach, a turn's or a quick question's. */
export function llmAdaptersOf(plane: ControlPlane, market: MarketId) {
  return [
    ...new Set([
      ...chainCandidates(plane, market, "llm").map(({ adapter }) => adapter),
      ...decideChainsOf(plane, market).keys(),
    ]),
  ];
}

export interface RetentionGap {
  readonly adapter: string;
  readonly families: readonly DecideFamily[];
  /**
   * `kept_off`: a person's words go to the next on the chain, because this vendor sets no limit
   * on what it keeps and no agreement is recorded. `on_exception`: they go to it anyway, because
   * only our own people are here. Either way it is a gap, and whoever runs this should see it.
   */
  readonly standing: "kept_off" | "on_exception";
}

/** A market's quick questions, as far as how long a vendor keeps them goes. */
export function retentionGaps(
  world: PolicyWorld,
  market: MarketId
): readonly RetentionGap[] {
  return [...decideChainsOf(world.plane, market)].flatMap(
    ([adapter, families]): readonly RetentionGap[] => {
      const decision = decide(world, {
        market,
        port: "llm",
        adapter,
        decideFamily: families[0],
        carriesPersonWords: true,
        betaAllowlisted: true,
        internalSubject: true,
      });
      if (decision.exceptions.some(({ id }) => id === "open-retention")) {
        return [{ adapter, families, standing: "on_exception" }];
      }
      return decision.reasons.some(
        ({ code }) => code === "policy.retention_open_ended"
      )
        ? [{ adapter, families, standing: "kept_off" }]
        : [];
    }
  );
}

/** Who a person's words can reach here. A vendor policy keeps off them is not among them. */
export function llmAdaptersHoldingWords(world: PolicyWorld, market: MarketId) {
  const keptOff = new Set(
    retentionGaps(world, market).flatMap((gap) =>
      gap.standing === "kept_off" ? [gap.adapter] : []
    )
  );
  return llmAdaptersOf(world.plane, market).filter(
    (adapter) => !keptOff.has(adapter)
  );
}

/** The route a market uses on an adapter: the stack's, with the market's edits. */
export function effectiveLlmRoute(
  plane: ControlPlane,
  market: MarketId,
  adapter: string,
  route: LlmRoute
): LlmRouteSpec {
  const marketConfig = ownEntry(plane.markets, market);
  const stack = marketConfig
    ? ownEntry(plane.stacks, marketConfig.stack)
    : undefined;
  const stackRoutes = stack ? ownEntry(stack.llm.routes, adapter) : undefined;
  const marketRoutes = marketConfig?.overrides.llm?.routes
    ? ownEntry(marketConfig.overrides.llm.routes, adapter)
    : undefined;
  // An adapter that only answers quick questions has one model, whichever route asks.
  const onlyModel = ownEntry(stack?.llm.decideModels ?? {}, adapter);
  return llmRouteSpecSchema.parse({
    ...(stackRoutes?.[route] ?? onlyModel),
    ...marketRoutes?.[route],
  });
}
