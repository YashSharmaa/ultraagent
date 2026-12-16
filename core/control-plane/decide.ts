/**
 * The decision engine. Pure: everything a decision depends on arrives in
 * `PolicyWorld`, including the clock. The steps run in the contract's order, and
 * any failure denies. Every step is evaluated so `explain` can show all of them,
 * and on a denial `reasons[0]` is always the check that decided the outcome.
 */
import {
  accountAutomationRefusal,
  ageMethodRefusal,
  ageModeNow,
  paymentModeRefusal,
  railsOpen,
} from "../compliance/blocks";
import { browserPurposeRefusal } from "../browser/live-policy";
import { browserAddressRefusal, pageReadRefusal } from "../browser/real-sites";
import { spokenReplyRefusal } from "../media/spoken-replies";
import type { BrowserPurpose } from "../browser/live-policy";
import { marketStanding } from "../compliance/ladder";
import type { Signoff } from "../compliance/ladder";
import type { AdapterDefinition, AdapterEnv } from "../ports/common";
import { geoAllowed } from "./geo";
import { channelIdSchema, dataHandlingSchema } from "./types";
import type {
  ActionSelector,
  AllowableGeo,
  ChannelId,
  ControlPlane,
  DataHandling,
  DataPolicy,
  DecideFamily,
  DeepReadonly,
  Decision,
  DecisionReason,
  DecisionStep,
  EffectClass,
  Enforcement,
  Geo,
  LlmRoute,
  LocationClaim,
  MarketId,
  MarketStatus,
  NamedExceptionDeclaration,
  NamedExceptionId,
  NamedExceptionUse,
  PortId,
  WaivableClaim,
} from "./types";

type MarketConfig = ControlPlane["markets"][string];
type MarketPolicy = DeepReadonly<DataPolicy>;

/** What the engine reads from an adapter definition. It never calls `create`. */
export type PolicyAdapter = Omit<AdapterDefinition<PortId, never>, "create">;

interface CatalogEntry {
  readonly adapter: PolicyAdapter;
  readonly handling: DataHandling | undefined;
  readonly declarationIssues: readonly string[];
}

export type AdapterCatalog = ReadonlyMap<string, CatalogEntry>;

/** Index adapters once at composition time, and validate every declaration. */
export function buildAdapterCatalog(
  adapters: readonly PolicyAdapter[]
): AdapterCatalog {
  const catalog = new Map<string, CatalogEntry>();
  for (const adapter of adapters) {
    if (catalog.has(adapter.id)) {
      throw new Error(`Adapter "${adapter.id}" is registered twice.`);
    }
    const parsed = dataHandlingSchema.safeParse(adapter.handling);
    catalog.set(adapter.id, {
      adapter,
      handling: parsed.success ? parsed.data : undefined,
      declarationIssues: parsed.success
        ? []
        : parsed.error.issues.map(
            (issue) => `${issue.path.join(".")}: ${issue.message}`
          ),
    });
  }
  return catalog;
}

export interface PolicyWorld {
  readonly plane: ControlPlane;
  readonly policyVersion: string;
  readonly catalog: AdapterCatalog;
  /** Epoch ms. Passed in so the engine stays pure and tests need no fake clock. */
  readonly now: number;
  /** Fails closed: anything not explicitly non-production counts as production. */
  readonly production: boolean;
  /**
   * Reads the variables one adapter declared. Omit it to skip the env check, as
   * the CI doctor does, since CI holds no secrets. Built status is still checked.
   */
  readonly envFor?: (adapter: PolicyAdapter) => AdapterEnv;
  /**
   * What people have signed off on, which the database holds. Left out, nothing has been
   * signed, so a market that needs a signature to serve the public does not serve it.
   */
  readonly signoffs?: readonly Signoff[] | undefined;
}

export interface PolicyAction {
  readonly market: MarketId;
  readonly channel?: ChannelId;
  readonly port?: PortId;
  readonly adapter?: string;
  readonly features?: readonly string[];
  readonly tool?: string;
  readonly effectClass?: EffectClass;
  /**
   * Whether this subject holds a beta allowlist entry: a closed-beta tester, who stands where the
   * founders stand (FD2, CBT1), so it opens `beta` and `internal`.
   */
  readonly betaAllowlisted?: boolean;
  /** Whether this subject is an operator this deployment lists. It opens `internal` only. */
  readonly internalSubject?: boolean;
  /**
   * Features turned off for this listed tester alone (`beta set --off`, decision CBA12). They only
   * take away: a feature the market has off stays off whatever this says.
   */
  readonly personFeaturesOff?: readonly string[] | undefined;
  /** Quick questions of this family, which have a chain of their own per market. */
  readonly decideFamily?: DecideFamily | undefined;
  /** A model call on this route, which a stack may hand to adapters of its own (EQ61). */
  readonly route?: LlmRoute | undefined;
  /**
   * A model call for a group chat, where the whole room reads the reply and what others wrote
   * rides in the turn (GR3, GR4). An internal-only stack's own route adapters never take one: they
   * are the founders' alone (decision BV1).
   */
  readonly inGroup?: boolean | undefined;
  /**
   * Whether this model call holds what a person wrote. Left out it does, because only a caller
   * that knows otherwise can say so, and a wrong no is the one that cannot be taken back.
   */
  readonly carriesPersonWords?: boolean | undefined;
  /** A browser call that needs more than its port: a live view's reason, a kept sign-in, a solve. */
  readonly browserPurpose?: BrowserPurpose | undefined;
  /**
   * Where a browser call opens or goes. A real site, one not set aside for testing, needs
   * `realSiteBrowsing` in a market standing at `internal` (decision RV1).
   */
  readonly browserAddress?: string | undefined;
  /**
   * Where a page read goes: a site the site table holds `blocked`, or one nothing automated reads
   * (LinkedIn, until N21), is refused (XD3).
   */
  readonly readAddress?: string | undefined;
}

/**
 * A config lookup by a caller-supplied key. Config tables are plain objects, so a
 * bare index would find `constructor` on the prototype and read it as "listed".
 */
export function ownEntry<T>(
  table: Readonly<Record<string, T>>,
  key: string
): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

function reason(
  step: DecisionStep,
  code: string,
  detail: string,
  extra: Partial<DecisionReason> = {}
): DecisionReason {
  return { step, code, detail, ...extra };
}

// 1. Market status ----------------------------------------------------------

export function decideMarketStatus(
  world: Pick<PolicyWorld, "plane" | "production" | "now" | "signoffs">,
  action: Pick<PolicyAction, "market" | "betaAllowlisted" | "internalSubject">
): readonly DecisionReason[] {
  const market = ownEntry(world.plane.markets, action.market);
  if (!market) {
    return [
      reason(
        "market",
        "market.unknown",
        `"${action.market}" is not a market in this control plane.`
      ),
    ];
  }
  if (market.devOnly && world.production) {
    return [
      reason(
        "market",
        "market.dev_only",
        `Market "${action.market}" exists outside production only.`
      ),
    ];
  }
  // What it can do today, which the ladder can hold below what its status says.
  const { status, heldBecause } = marketStanding(world, action.market);
  if (status === "live") return [];
  if (status === "beta" && action.betaAllowlisted) return [];
  // The closed beta's testers stand where the founders stand (the founders, 2026-11-24, FD2 and
  // CBT1): a tester the founders accepted is on the market's allowlist, which opens `internal` as
  // INTERNAL_SUBJECTS does. INTERNAL_SUBJECTS still opens nothing at `beta`.
  if (
    status === "internal" &&
    (action.internalSubject === true || action.betaAllowlisted === true)
  ) {
    return [];
  }
  if (status === "beta") {
    return [
      reason(
        "market",
        "market.beta_not_allowlisted",
        heldBecause
          ? `Market "${action.market}" is set to ${market.status} and held at beta, because ${heldBecause}. This subject has no allowlist entry.`
          : `Market "${action.market}" is in beta and this subject has no allowlist entry.`
      ),
    ];
  }
  return [
    reason(
      "market",
      `market.${status}`,
      heldBecause
        ? `Market "${action.market}" is set to ${market.status} and held at ${status}, because ${heldBecause}.`
        : `Market "${action.market}" is ${status}.`
    ),
  ];
}

// 2. Toggles ----------------------------------------------------------------

/** The market a sub-national key sits inside, whose kill switches reach it too. */
function parentOf(
  plane: Pick<ControlPlane, "markets">,
  market: MarketConfig | undefined
) {
  const id = market?.subdivision?.of;
  return id === undefined ? undefined : ownEntry(plane.markets, id);
}

/**
 * Whether a market has a feature on, read as the gate reads it: on here, and not switched off in
 * the country around it, so a country's kill reaches its sub-national keys (finding 105). Unknown
 * is off. Every way in that reads a feature outside the gate reads it here (the tools' `featureOn`,
 * the composition root's `marketFeatureOn`).
 */
export function featureOnIn(
  plane: Pick<ControlPlane, "markets">,
  marketId: string,
  feature: string
) {
  const entry = ownEntry(plane.markets, marketId);
  if (entry === undefined) return false;
  return (
    ownEntry(entry.features, feature) === true &&
    ownEntry(parentOf(plane, entry)?.features ?? {}, feature) !== false
  );
}

/**
 * `railsOpen` for a market in a plane, with its country's switch read too (findings 86 and 105):
 * the one rule the payment desk, the money card and the tools read.
 */
export function railsOpenIn(
  plane: Pick<ControlPlane, "markets">,
  marketId: string
) {
  return (
    featureOnIn(plane, marketId, "paymentRails") &&
    railsOpen(ownEntry(plane.markets, marketId))
  );
}

/** Switched off for everyone, or for this market or the country around it. */
export function adapterIsKilled(
  plane: ControlPlane,
  marketId: MarketId,
  adapter: string
) {
  const market = ownEntry(plane.markets, marketId);
  return (
    ownEntry(plane.adapters, adapter)?.enabled === false ||
    ownEntry(market?.adapters ?? {}, adapter)?.enabled === false ||
    ownEntry(parentOf(plane, market)?.adapters ?? {}, adapter)?.enabled ===
      false
  );
}

/** A tool's row in the table: its own name, or an entry ending in `*` that covers it. */
export function toolEntryOf(plane: ControlPlane, tool: string) {
  const { tools } = plane;
  if (Object.hasOwn(tools, tool)) return tools[tool];
  const family = Object.keys(tools).find(
    (name) => name.endsWith("*") && tool.startsWith(name.slice(0, -1))
  );
  return family === undefined ? undefined : tools[family];
}

/** What the market's own blocks say about this tool, whatever a rule would allow. */
function decideToolBlocks(
  world: PolicyWorld,
  action: PolicyAction,
  market: MarketConfig
): readonly DecisionReason[] {
  const entry =
    action.tool === undefined
      ? undefined
      : toolEntryOf(world.plane, action.tool);
  if (!entry) return [];
  const refusals = [
    entry.accountAutomation
      ? accountAutomationRefusal(world, action.market, market)
      : undefined,
    entry.paymentMode
      ? paymentModeRefusal(world, action.market, market, entry.paymentMode)
      : undefined,
    entry.personalMemory && ageModeNow(market, world.now) !== "full"
      ? {
          code: "toggle.personal_memory_off",
          detail: `Market "${action.market}" runs without personal memory until someone's age is established.`,
        }
      : undefined,
  ];
  return refusals.flatMap((refusal) =>
    refusal ? [reason("toggle", refusal.code, refusal.detail)] : []
  );
}

function channelAdapters(
  market: MarketConfig,
  stack: ControlPlane["stacks"][string],
  channel: ChannelId
): readonly string[] {
  return (
    ownEntry(market.overrides.channel ?? {}, channel) ??
    ownEntry(stack.channel, channel) ??
    []
  );
}

/** The adapters a market lists for a port, in order, tagged with their channel. */
/**
 * The LLM adapters for a call. A quick question's family and a route each may have a chain of
 * their own on the stack; a market's own list wins over a stack's route list. Asked for no route,
 * it is every adapter any route may reach, so a check of where words go sees all of them. An
 * internal-only stack serves the founders alone (EQ61), so a group chat's call, which carries what
 * other people in the room wrote, never goes to the adapters it names for a route of their own: it
 * runs on the stack's own adapters, as the founders' chats did before it (decision BV1).
 */
function llmCandidates(
  market: ControlPlane["markets"][string],
  stack: ControlPlane["stacks"][string],
  decideFamily: DecideFamily | undefined,
  route: LlmRoute | undefined,
  inGroup: boolean | undefined
): readonly string[] {
  const family =
    decideFamily &&
    (market.overrides.llm?.decide?.[decideFamily] ??
      stack.llm.decide?.[decideFamily]);
  if (family) return family;
  const own = market.overrides.llm?.adapters;
  if (own) return own;
  const byRoute =
    inGroup === true && stack.internalOnly
      ? undefined
      : stack.llm.routeAdapters;
  if (route !== undefined) return byRoute?.[route] ?? stack.llm.adapters;
  return [
    ...new Set([...stack.llm.adapters, ...Object.values(byRoute ?? {}).flat()]),
  ];
}

export function chainCandidates(
  plane: ControlPlane,
  marketId: MarketId,
  port: PortId,
  channel?: ChannelId,
  decideFamily?: DecideFamily,
  route?: LlmRoute,
  inGroup?: boolean
): readonly { readonly adapter: string; readonly channel?: ChannelId }[] {
  const market = ownEntry(plane.markets, marketId);
  const stack = market ? ownEntry(plane.stacks, market.stack) : undefined;
  if (!market || !stack) return [];

  switch (port) {
    case "llm":
      return llmCandidates(market, stack, decideFamily, route, inGroup).map(
        (adapter) => ({ adapter })
      );
    case "channel": {
      const channels = channel ? [channel] : channelIdSchema.options;
      return channels.flatMap((id) =>
        channelAdapters(market, stack, id).map((adapter) => ({
          adapter,
          channel: id,
        }))
      );
    }
    default:
      return (market.overrides[port] ?? stack[port]).map((adapter) => ({
        adapter,
      }));
  }
}

function adapterPort(world: PolicyWorld, action: PolicyAction) {
  return (
    action.port ??
    (action.adapter
      ? world.catalog.get(action.adapter)?.adapter.port
      : undefined)
  );
}

function decideToggles(
  world: PolicyWorld,
  action: PolicyAction
): readonly DecisionReason[] {
  const market = ownEntry(world.plane.markets, action.market);
  if (!market) return [];
  const reasons: DecisionReason[] = [];

  if (action.channel) {
    const toggle = ownEntry(market.channels, action.channel);
    const parentToggle = ownEntry(
      parentOf(world.plane, market)?.channels ?? {},
      action.channel
    );
    if (!channelIdSchema.safeParse(action.channel).success) {
      reasons.push(
        reason(
          "toggle",
          "toggle.channel_unknown",
          "This is not a channel this control plane knows."
        )
      );
    } else if (!toggle) {
      reasons.push(
        reason(
          "toggle",
          "toggle.channel_unlisted",
          `Channel "${action.channel}" is not listed on market "${action.market}".`
        )
      );
    } else if (!toggle.enabled || parentToggle?.enabled === false) {
      reasons.push(
        reason(
          "toggle",
          "toggle.channel_off",
          `Channel "${action.channel}" is off in market "${action.market}".`
        )
      );
    }
  }

  // Nothing can be said about a channel call that does not know its channel.
  if (action.port === "channel" && !action.channel && !action.adapter) {
    reasons.push(
      reason(
        "toggle",
        "toggle.channel_required",
        "An action on the channel port has to name its channel or its adapter."
      )
    );
  }

  if (action.adapter) {
    if (adapterIsKilled(world.plane, action.market, action.adapter)) {
      reasons.push(
        reason(
          "toggle",
          "toggle.adapter_off",
          `Adapter "${action.adapter}" is switched off.`
        )
      );
    }
    const port = adapterPort(world, action);
    const listed =
      port !== undefined &&
      chainCandidates(
        world.plane,
        action.market,
        port,
        action.channel,
        action.decideFamily
      ).some((candidate) => candidate.adapter === action.adapter);
    if (!listed) {
      reasons.push(
        reason(
          "toggle",
          "toggle.adapter_unlisted",
          `Adapter "${action.adapter}" is not listed for market "${action.market}".`
        )
      );
    }
    // A way of establishing age a market does not take is off there, whatever is listed.
    if (port === "age") {
      const refused = ageMethodRefusal(
        action.market,
        market,
        world.catalog.get(action.adapter)?.adapter.ageMethod,
        world.now
      );
      if (refused) {
        reasons.push(reason("toggle", refused.code, refused.detail));
      }
    }
    // A mandate rail moves money, so it runs only where the rails are open at this status (BK13;
    // finding 86), as a payment rail that moves money does below.
    if (port === "mandate-payments" && !railsOpen(market)) {
      reasons.push(
        reason(
          "toggle",
          "toggle.payment_rails_off",
          `Mandate payments move money through a payment rail, which is off on market "${action.market}" at status ${market.status}. pnpm ctl payment-rails on turns it on.`
        )
      );
    }
    // A payment rail runs only in a market that lists its mode, and one that names none runs nowhere.
    if (port === "payments") {
      const mode = world.catalog.get(action.adapter)?.adapter.paymentMode;
      const refused = mode
        ? paymentModeRefusal(world, action.market, market, mode)
        : {
            code: "toggle.payment_mode_undeclared",
            detail: `Adapter "${action.adapter}" declares no payment mode.`,
          };
      if (refused) {
        reasons.push(reason("toggle", refused.code, refused.detail));
      }
    }
  }

  for (const feature of action.features ?? []) {
    const enabled = ownEntry(market.features, feature);
    // The country's switch reaches its sub-national keys, as its channels and adapters do (C7;
    // finding 105).
    const parentOff =
      ownEntry(parentOf(world.plane, market)?.features ?? {}, feature) ===
      false;
    if (enabled === undefined) {
      reasons.push(
        reason(
          "toggle",
          "toggle.feature_unlisted",
          `Feature "${feature}" is not listed on market "${action.market}".`
        )
      );
    } else if (!enabled || parentOff) {
      reasons.push(
        reason(
          "toggle",
          "toggle.feature_off",
          `Feature "${feature}" is off in market "${action.market}".`
        )
      );
    } else if (action.personFeaturesOff?.includes(feature) === true) {
      reasons.push(
        reason(
          "toggle",
          "toggle.feature_off_for_person",
          `Feature "${feature}" is off for this tester (pnpm ctl beta set --off).`
        )
      );
    }
  }
  if (action.browserPurpose) {
    const refused = browserPurposeRefusal(
      world,
      action.market,
      market,
      action.browserPurpose
    );
    if (refused) reasons.push(reason("toggle", refused.code, refused.detail));
  }
  if ((action.features ?? []).includes("voiceReplies")) {
    const refused = spokenReplyRefusal(world, action.market, market);
    if (refused) reasons.push(reason("toggle", refused.code, refused.detail));
  }
  if (action.browserAddress !== undefined) {
    const refused = browserAddressRefusal(
      world,
      action.market,
      market,
      action.browserAddress
    );
    if (refused) reasons.push(reason("toggle", refused.code, refused.detail));
  }
  if (action.readAddress !== undefined) {
    const refused = pageReadRefusal(world.plane, action.readAddress);
    if (refused) reasons.push(reason("toggle", refused.code, refused.detail));
  }
  reasons.push(...decideToolBlocks(world, action, market));
  return reasons;
}

// 3. Rules ------------------------------------------------------------------

function selects(
  value: string | undefined,
  wanted: string | readonly string[] | undefined
) {
  if (wanted === undefined) return true;
  return value !== undefined && [wanted].flat().includes(value);
}

/** A rule about a country reaches a sub-national key inside it. */
interface RuledAction extends PolicyAction {
  readonly country?: MarketId | undefined;
}

function selectsMarket(
  action: RuledAction,
  wanted: string | readonly string[] | undefined
) {
  return (
    selects(action.market, wanted) ||
    (action.country !== undefined && selects(action.country, wanted))
  );
}

function isExcluded(
  selector: DeepReadonly<ActionSelector>,
  action: RuledAction
) {
  return (
    selector.notMarket !== undefined &&
    selectsMarket(action, selector.notMarket)
  );
}

function selectorMatches(
  selector: DeepReadonly<ActionSelector>,
  action: RuledAction
) {
  if (isExcluded(selector, action)) return false;
  return (
    selectsMarket(action, selector.market) &&
    selects(action.channel, selector.channel) &&
    selects(action.port, selector.port) &&
    selects(action.adapter, selector.adapter) &&
    selects(action.tool, selector.tool) &&
    selects(action.effectClass, selector.effectClass) &&
    (selector.feature === undefined ||
      (action.features ?? []).some((feature) =>
        selects(feature, selector.feature)
      ))
  );
}

/**
 * Does a deny rule reach an action that left a field blank? A rule cannot be dodged
 * by not saying something. A tool that does not state its effect class counts as the
 * worst case, and a tool call that does not state its channel could be on any of
 * them. Elsewhere a blank field means the action has none: an adapter call with no
 * tool is not a tool call, so a rule about one tool does not deny the whole adapter.
 */
function denyReaches(
  selector: DeepReadonly<ActionSelector>,
  action: RuledAction
) {
  if (selectorMatches(selector, action)) return true;
  if (action.tool === undefined) return false;
  if (isExcluded(selector, action)) return false;
  const blankChannel = action.channel === undefined;
  const blankEffect = action.effectClass === undefined;
  const namesBlank =
    (blankChannel && selector.channel !== undefined) ||
    (blankEffect && selector.effectClass !== undefined);
  if (!namesBlank) return false;
  return (
    selectsMarket(action, selector.market) &&
    (blankChannel || selects(action.channel, selector.channel)) &&
    selects(action.port, selector.port) &&
    selects(action.adapter, selector.adapter) &&
    selects(action.tool, selector.tool) &&
    (blankEffect || selects(action.effectClass, selector.effectClass)) &&
    (selector.feature === undefined ||
      (action.features ?? []).some((feature) =>
        selects(feature, selector.feature)
      )) &&
    // A rule that names nothing but the blank channel says nothing about this tool.
    (selector.effectClass !== undefined ||
      selector.tool !== undefined ||
      selector.adapter !== undefined ||
      selector.port !== undefined ||
      selector.feature !== undefined)
  );
}

function isGated(plane: ControlPlane, action: PolicyAction) {
  // A tool that cannot say what it does is treated as the worst case it could be.
  if (action.tool !== undefined && action.effectClass === undefined)
    return true;
  // A floor config cannot lower: anything with an effect needs a rule that says so.
  if (action.effectClass === "reversible") return true;
  if (action.effectClass === "irreversible") return true;
  return plane.gated.some((selector) => selectorMatches(selector, action));
}

function ruleReason(rule: ControlPlane["rules"][number], code: string) {
  return reason(
    "rules",
    code,
    rule.reason ?? `Rule "${rule.id}" matched with effect ${rule.effect}.`,
    { rule: rule.id }
  );
}

interface RuleVerdict {
  readonly effect: "allow" | "deny" | "require_approval";
  readonly rule?: string;
  readonly reasons: readonly DecisionReason[];
}

/** Deny beats require-approval beats allow. No match on a gated action denies. */
export function decideRules(
  plane: ControlPlane,
  given: PolicyAction
): RuleVerdict {
  const action: RuledAction = {
    ...given,
    country: ownEntry(plane.markets, given.market)?.subdivision?.of,
  };
  const matching = plane.rules.filter(
    (rule) => rule.enabled && selectorMatches(rule.when, action)
  );
  const deny = plane.rules.find(
    (rule) =>
      rule.enabled && rule.effect === "deny" && denyReaches(rule.when, action)
  );
  if (deny) {
    return {
      effect: "deny",
      rule: deny.id,
      reasons: [ruleReason(deny, "rules.denied")],
    };
  }
  const approval = matching.find((rule) => rule.effect === "require_approval");
  if (approval) {
    return {
      effect: "require_approval",
      rule: approval.id,
      reasons: [ruleReason(approval, "rules.require_approval")],
    };
  }
  const allow = matching.find((rule) => rule.effect === "allow");
  // No rule can waive approval on something that cannot be undone. Without a rule
  // asking for approval, it stays denied rather than becoming allowed.
  if (allow && action.effectClass === "irreversible") {
    return {
      effect: "deny",
      rule: allow.id,
      reasons: [
        reason(
          "rules",
          "rules.irreversible_needs_approval",
          `Rule "${allow.id}" cannot allow an irreversible action. It needs an approval rule.`,
          { rule: allow.id }
        ),
      ],
    };
  }
  if (allow) return { effect: "allow", rule: allow.id, reasons: [] };
  if (isGated(plane, action)) {
    return {
      effect: "deny",
      reasons: [
        reason(
          "rules",
          "rules.no_match_on_gated",
          "This is a gated action and no rule allows it."
        ),
      ],
    };
  }
  return { effect: "allow", reasons: [] };
}

// 4. Data policy ------------------------------------------------------------

const enforcementRank: Readonly<Record<Enforcement, number>> = {
  none: 0,
  "best-effort": 1,
  "config-flag": 2,
  contract: 3,
  "endpoint-bound": 4,
};

const gatedClaims = [
  { claim: "processing", code: "processing", allow: "allowProcessingIn" },
  { claim: "atRest", code: "at_rest", allow: "allowAtRestIn" },
  { claim: "metadata", code: "metadata", allow: "allowMetadataIn" },
] as const;

/**
 * What each named exception can waive at all, whatever a declaration asks for. The
 * public web can explain where a page is. It cannot explain away training on what we
 * send, and abuse logs are about storage alone.
 */
const exceptionWaivers: Readonly<
  Record<NamedExceptionId, readonly WaivableClaim[]>
> = {
  "channel-platform": ["processing", "atRest", "metadata", "training"],
  "public-web": ["processing", "atRest", "metadata"],
  "user-connector": ["processing", "atRest", "metadata"],
  "abuse-carveout": ["atRest"],
  "open-retention": ["retention"],
  // Someone is finding, booking or buying through it. A seller is its own controller of what it
  // is sent, as a messaging platform is, so where and whether it trains are its terms, not ours.
  // Only a query with nothing of the person in it, or what they approved for that seller, goes.
  "chosen-seller": ["processing", "atRest", "metadata", "training"],
  // Only at status `internal`, the founders' own test accounts (below): a vendor that states no
  // storage region may hold what they try there (CMB1a, decision CML10). Never training.
  "founders-test": ["processing", "atRest", "metadata"],
};

/** A vendor whose terms name no period, with no agreement on record that says otherwise. */
function retentionIsOpenEnded(handling: DataHandling) {
  const { defaultContentDays, zdr } = handling.retention;
  return (
    defaultContentDays === "no-fixed-limit" &&
    !(zdr.activeForUs && Boolean(zdr.contractRef?.trim()))
  );
}

/**
 * Words at a vendor that has set no limit on how long it keeps them. Only our own people, at
 * `internal`, may go ahead on the declared exception, and nobody else may until a zero-retention
 * agreement is on the declaration with its evidence. A dev market carries synthetic text only.
 */
function checkOpenRetention(
  handling: DataHandling,
  market: MarketConfig
): readonly DecisionReason[] {
  return market.devOnly || !retentionIsOpenEnded(handling)
    ? []
    : [
        reason(
          "data-policy",
          "policy.retention_open_ended",
          `"${handling.adapterId}" sets no limit on how long it keeps content and no zero-retention agreement is recorded with evidence, so a person's words cannot go to it from a market above status internal. Record the agreement on its declaration: retention.zdr.activeForUs and contractRef.`
        ),
      ];
}

/** First-party code runs in the cell, so its claim is the cell's own location. */
function resolveClaimGeo(
  geo: Geo,
  claim: WaivableClaim | "tlsTermination" | "humanAccess",
  cell: ControlPlane["cell"],
  vendorKind: DataHandling["vendor"]["kind"]
): Geo {
  if (geo !== "CELL") return geo;
  // Only our own code runs in the cell. The schema refuses this too.
  if (vendorKind !== "first-party") return "UNKNOWN";
  return claim === "metadata" ? cell.metadata : cell.atRest;
}

function checkLocation(
  name: string,
  claim: LocationClaim,
  resolvedGeo: Geo,
  allowed: readonly AllowableGeo[],
  minEnforcement: Enforcement
): readonly DecisionReason[] {
  const reasons: DecisionReason[] = [];
  if (resolvedGeo === "UNKNOWN") {
    reasons.push(
      reason(
        "data-policy",
        `policy.${name}_unknown`,
        `The ${name.replaceAll("_", " ")} location is unknown, and unknown means deny.`
      )
    );
  } else if (resolvedGeo === "NONE" && name !== "at_rest") {
    // Nothing is kept is a claim about storage. Anything else has to be somewhere.
    reasons.push(
      reason(
        "data-policy",
        `policy.${name}_unknown`,
        `NONE says nothing about the ${name.replaceAll("_", " ")} location, and unknown means deny.`
      )
    );
  } else if (resolvedGeo !== "NONE" && !geoAllowed(resolvedGeo, allowed)) {
    reasons.push(
      reason(
        "data-policy",
        `policy.${name}_geo_not_allowed`,
        `${resolvedGeo} is outside the allowed ${name.replaceAll("_", " ")} locations: ${allowed.join(", ") || "none"}.`
      )
    );
  }
  if (enforcementRank[claim.enforcement] < enforcementRank[minEnforcement]) {
    reasons.push(
      reason(
        "data-policy",
        `policy.${name}_enforcement_below_minimum`,
        `The ${name.replaceAll("_", " ")} claim is ${claim.enforcement}, and this market requires at least ${minEnforcement}.`
      )
    );
  }
  return reasons;
}

function checkTraining(
  handling: DataHandling,
  policy: MarketPolicy
): readonly DecisionReason[] {
  if (!policy.requireNoTraining) return [];
  const { usesContentByDefault, disabledBy, contractRef, requiredParams } =
    handling.training;
  // A guarantee that rests on a setting nobody declared a check for is only a hope.
  if (
    disabledBy === "account-setting" &&
    handling.requiredAttestations.length === 0
  ) {
    return [
      reason(
        "data-policy",
        "policy.training_needs_attestation",
        "This no-training claim rests on an account setting, and no attestation is declared for it."
      ),
    ];
  }
  if (usesContentByDefault === false) return [];
  if (usesContentByDefault === "unknown") {
    return [
      reason(
        "data-policy",
        "policy.training_unknown",
        "Whether this vendor trains on content is unknown, and unknown means deny."
      ),
    ];
  }
  // An empty parameter list or an empty reference proves nothing.
  const provenOptOut =
    (disabledBy === "request-param" &&
      Object.keys(requiredParams ?? {}).length > 0) ||
    ((disabledBy === "contract" || disabledBy === "account-setting") &&
      Boolean(contractRef?.trim()));
  return provenOptOut
    ? []
    : [
        reason(
          "data-policy",
          "policy.training_not_excluded",
          `This vendor trains by default, and its opt-out (${disabledBy}) is not proven.`
        ),
      ];
}

const attestationLifetimeMs = 90 * 24 * 60 * 60 * 1000;

/** The moment an attestation made on a date stops counting. */
export function attestationExpiresAt(at: string) {
  return Date.parse(`${at}T23:59:59.999Z`) + attestationLifetimeMs;
}

/**
 * An account setting the code cannot see, confirmed by a person. The detail names
 * the check, so the doctor can say exactly what to go and look at.
 */
function attestationProblem(
  required: DataHandling["requiredAttestations"][number],
  attestation: ControlPlane["attestations"][string] | undefined,
  now: number
) {
  const toDo = `Check ${required.check}. It must read "${required.expected}".`;
  if (!attestation) {
    return {
      code: "policy.attestation_missing",
      detail: `No attestation "${required.id}" is recorded. ${toDo}`,
    };
  }
  if (attestation.value !== required.expected) {
    return {
      code: "policy.attestation_false",
      detail: `Attestation "${required.id}" records "${attestation.value}". ${toDo}`,
    };
  }
  if (Date.parse(attestation.at) > now) {
    return {
      code: "policy.attestation_future_dated",
      detail: `Attestation "${required.id}" is dated ${attestation.at}, in the future. ${toDo}`,
    };
  }
  if (now > attestationExpiresAt(attestation.at)) {
    return {
      code: "policy.attestation_expired",
      detail: `Attestation "${required.id}" from ${attestation.at} is older than 90 days. ${toDo}`,
    };
  }
  return undefined;
}

/** Unresolved attestations for one adapter, for the engine and the doctor. */
export function attestationProblems(
  handling: DataHandling,
  attestations: ControlPlane["attestations"],
  now: number
) {
  return handling.requiredAttestations.flatMap((required) => {
    const problem = attestationProblem(
      required,
      ownEntry(attestations, required.id),
      now
    );
    return problem ? [{ ...problem, id: required.id }] : [];
  });
}

function checkZdr(
  handling: DataHandling,
  policy: MarketPolicy,
  features: readonly string[]
): readonly DecisionReason[] {
  if (!policy.requireZdrFor.includes(handling.port)) return [];
  const reasons: DecisionReason[] = [];
  const { defaultContentDays, metadataDays } = handling.retention;
  const statedInWords = {
    unknown: "unknown",
    "until-deleted": "until_deleted",
    "no-fixed-limit": "open_ended",
  } as const;
  const inWords = ownEntry<string>(statedInWords, String(defaultContentDays));
  if (inWords !== undefined) {
    reasons.push(
      reason(
        "data-policy",
        `policy.retention_${inWords}`,
        `This market requires zero data retention, and this vendor states content retention as "${String(defaultContentDays)}".`
      )
    );
  }
  if (metadataDays === "unknown") {
    reasons.push(
      reason(
        "data-policy",
        "policy.metadata_retention_unknown",
        "This market requires zero data retention, and this vendor does not state how long it keeps metadata."
      )
    );
  }
  if (!handling.retention.zdr.available) {
    reasons.push(
      reason(
        "data-policy",
        "policy.zdr_unavailable",
        `This market requires zero data retention on "${handling.port}", and this vendor offers none.`
      )
    );
  } else if (!handling.retention.zdr.activeForUs) {
    reasons.push(
      reason(
        "data-policy",
        "policy.zdr_not_active",
        "Zero data retention exists on paper and is not active for this organisation."
      )
    );
  }
  for (const feature of features) {
    if (ownEntry(handling.features, feature)?.breaksZdr) {
      reasons.push(
        reason(
          "data-policy",
          "policy.feature_breaks_zdr",
          `Feature "${feature}" breaks zero data retention.`
        )
      );
    }
  }
  return reasons;
}

function marketCountriesAllowed(
  market: MarketConfig,
  allowedCountries: readonly string[]
) {
  return (
    market.countries.length > 0 &&
    market.countries.every((country) => allowedCountries.includes(country))
  );
}

function checkFeatures(
  handling: DataHandling,
  market: MarketConfig,
  features: readonly string[]
): readonly DecisionReason[] {
  const reasons: DecisionReason[] = [];
  if (
    handling.policyGated &&
    !marketCountriesAllowed(market, handling.policyGated.allowedCountries)
  ) {
    reasons.push(
      reason(
        "data-policy",
        "policy.policy_gated",
        `Vendor policy does not allow this market (${handling.policyGated.source}).`
      )
    );
  }
  for (const feature of features) {
    const declared = ownEntry(handling.features, feature);
    if (!declared) {
      reasons.push(
        reason(
          "data-policy",
          "policy.feature_undeclared",
          `Adapter "${handling.adapterId}" declares nothing about feature "${feature}", and unknown means deny.`
        )
      );
      continue;
    }
    if (
      declared.policyGated &&
      !marketCountriesAllowed(market, declared.policyGated.allowedCountries)
    ) {
      reasons.push(
        reason(
          "data-policy",
          "policy.policy_gated",
          `Vendor policy does not allow feature "${feature}" in this market (${declared.policyGated.source}).`
        )
      );
    }
    const forbidden = declared.forbiddenIn ?? [];
    if (
      forbidden.includes("GLOBAL") ||
      market.countries.some((country) =>
        geoAllowed(`country:${country}`, forbidden)
      ) ||
      // A market of places alone seats people from many countries and names none, so any country
      // a vendor forbids may be one of theirs: it fails closed (CBA1).
      (market.placesOnly &&
        forbidden.some((place) => place.startsWith("country:")))
    ) {
      reasons.push(
        reason(
          "data-policy",
          "policy.feature_forbidden_in_market",
          `Feature "${feature}" is forbidden in this market.`
        )
      );
    }
  }
  return reasons;
}

interface DataPolicyVerdict {
  readonly reasons: readonly DecisionReason[];
  readonly exceptions: readonly NamedExceptionUse[];
}

/**
 * Evaluate one declaration against one market's policy. A feature's override
 * replaces the base claim, since features are where handling silently differs.
 */
function decideDataPolicy(input: {
  readonly handling: DataHandling;
  readonly market: MarketConfig;
  readonly cell: ControlPlane["cell"];
  readonly attestations: ControlPlane["attestations"];
  readonly features: readonly string[];
  readonly now: number;
  /** This call holds what a person wrote. */
  readonly carriesWords: boolean;
  /** Who this market is open to today, which only our own people's status changes. */
  readonly standing: MarketStatus;
}): DataPolicyVerdict {
  const { handling, market, cell, attestations, features, now } = input;
  const { carriesWords, standing } = input;
  const policy = market.dataPolicy;
  const reasons: DecisionReason[] = [];

  const expiresAt = Date.parse(`${handling.reviewBy}T23:59:59.999Z`);
  if (!(now <= expiresAt)) {
    reasons.push(
      reason(
        "data-policy",
        "policy.review_expired",
        `The declaration for "${handling.adapterId}" expired on ${handling.reviewBy}. Expired evidence denies.`
      )
    );
  }

  const declaredExceptions: readonly NamedExceptionDeclaration[] = [
    ...handling.namedExceptions,
    ...features.flatMap(
      (feature) => ownEntry(handling.features, feature)?.namedExceptions ?? []
    ),
  ].filter(
    // It speaks for a person's words at a status only our own people have, and for nothing else.
    (exception) =>
      (exception.id !== "open-retention" ||
        (carriesWords &&
          standing === "internal" &&
          retentionIsOpenEnded(handling))) &&
      // Our own testing, and nothing above it (CML10).
      (exception.id !== "founders-test" || standing === "internal")
  );
  const listedExceptions = declaredExceptions.filter((exception) =>
    policy.namedExceptions.includes(exception.id)
  );
  for (const exception of declaredExceptions) {
    if (!policy.namedExceptions.includes(exception.id)) {
      reasons.push(
        reason(
          "data-policy",
          "policy.named_exception_not_listed",
          `This data path needs the "${exception.id}" exception, and the market does not list it.`
        )
      );
    }
  }
  // Only what each exception can waive at all. Asking for more is itself a denial.
  const applied = listedExceptions.map((exception) => {
    const canWaive = exceptionWaivers[exception.id];
    for (const claim of exception.covers) {
      if (!canWaive.includes(claim)) {
        reasons.push(
          reason(
            "data-policy",
            "policy.exception_overreach",
            `The "${exception.id}" exception cannot waive the ${claim} claim.`
          )
        );
      }
    }
    return {
      id: exception.id,
      note: exception.note,
      covers: exception.covers.filter((claim) => canWaive.includes(claim)),
    };
  });
  const waived = new Set(applied.flatMap((exception) => exception.covers));
  const strict = policy.minEnforcement !== "none";

  for (const { claim, code, allow } of gatedClaims) {
    // A feature with no override of its own still runs on the base claim.
    const claims =
      features.length === 0
        ? [handling[claim]]
        : [
            ...new Set(
              features.map(
                (feature) =>
                  ownEntry(handling.features, feature)?.[claim] ??
                  handling[claim]
              )
            ),
          ];
    for (const location of claims) {
      const geo = resolveClaimGeo(
        location.geo,
        claim,
        cell,
        handling.vendor.kind
      );
      if (waived.has(claim)) {
        // An exception explains a known location. In a market that demands enforcement
        // it cannot stand in for not knowing the location at all.
        if (strict && geo === "UNKNOWN") {
          reasons.push(
            reason(
              "data-policy",
              `policy.${code}_unknown`,
              `The ${code.replaceAll("_", " ")} location is unknown, and an exception cannot waive that in a market that sets a minimum enforcement.`
            )
          );
        }
        continue;
      }
      // A market that lists GLOBAL for system data asks for no place there, so a claim
      // of GLOBAL has no boundary to enforce. Content gets no such pass: a market that
      // lists GLOBAL for processing and sets a minimum still has to mean the minimum.
      const noBoundaryAsked =
        claim === "metadata" &&
        geo === "GLOBAL" &&
        policy.allowMetadataIn.includes("GLOBAL");
      reasons.push(
        ...checkLocation(
          code,
          location,
          geo,
          policy[allow],
          noBoundaryAsked ? "none" : policy.minEnforcement
        )
      );
    }
  }

  // TLS and human access are declared always. They are gated where a market lists
  // locations for them, and in any market that sets a minimum enforcement, where
  // unknown means deny. A market with no minimum and no list only shows them.
  const unknownBlocks = (name: string, geo: Geo) =>
    strict && geo === "UNKNOWN"
      ? [
          reason(
            "data-policy",
            `policy.${name}_unknown`,
            `The ${name.replaceAll("_", " ")} location is unknown, and this market sets a minimum enforcement.`
          ),
        ]
      : [];
  const tlsGeo = resolveClaimGeo(
    handling.tlsTermination.geo,
    "tlsTermination",
    cell,
    handling.vendor.kind
  );
  reasons.push(
    ...(policy.allowTlsTerminationIn
      ? checkLocation(
          "tls_termination",
          handling.tlsTermination,
          tlsGeo,
          policy.allowTlsTerminationIn,
          "none"
        )
      : unknownBlocks("tls_termination", tlsGeo))
  );
  const humanGeo = resolveClaimGeo(
    handling.humanAccess.geo,
    "humanAccess",
    cell,
    handling.vendor.kind
  );
  reasons.push(
    ...(policy.allowHumanAccessIn
      ? checkLocation(
          "human_access",
          handling.humanAccess,
          humanGeo,
          policy.allowHumanAccessIn,
          "none"
        )
      : unknownBlocks("human_access", humanGeo))
  );

  if (!waived.has("training")) reasons.push(...checkTraining(handling, policy));
  if (carriesWords && !waived.has("retention")) {
    reasons.push(...checkOpenRetention(handling, market));
  }
  // A dev market carries synthetic data only, so it is exempt.
  if (policy.requireNoTraining && !market.devOnly) {
    for (const problem of attestationProblems(handling, attestations, now)) {
      reasons.push(reason("data-policy", problem.code, problem.detail));
    }
  }
  reasons.push(...checkZdr(handling, policy, features));
  reasons.push(...checkFeatures(handling, market, features));

  // A strict market also needs the paperwork, unless a listed exception really waives
  // something here. One that waives nothing cannot stand in for a missing agreement.
  if (
    strict &&
    handling.vendor.kind === "third-party" &&
    !applied.some((exception) => exception.covers.length > 0)
  ) {
    if (handling.subProcessors.listUrl === null) {
      reasons.push(
        reason(
          "data-policy",
          "policy.sub_processors_unknown",
          "This vendor publishes no sub-processor list we could read."
        )
      );
    }
    if (handling.dpa.url === null) {
      reasons.push(
        reason(
          "data-policy",
          "policy.dpa_unknown",
          "No data processing agreement was found for this vendor."
        )
      );
    }
  }

  return {
    reasons,
    exceptions: applied.map((exception) => ({
      id: exception.id,
      adapter: handling.adapterId,
      covers: exception.covers,
    })),
  };
}

// 5. Cell -------------------------------------------------------------------

export function decideCell(
  plane: ControlPlane,
  marketId: MarketId
): readonly DecisionReason[] {
  const market = ownEntry(plane.markets, marketId);
  if (!market) return [];
  const reasons: DecisionReason[] = [];
  if (!geoAllowed(plane.cell.atRest, market.dataPolicy.allowAtRestIn)) {
    reasons.push(
      reason(
        "cell",
        "cell.at_rest_not_allowed",
        `Cell "${plane.cell.id}" stores data in ${plane.cell.atRest}, which market "${marketId}" does not allow.`
      )
    );
  }
  if (!geoAllowed(plane.cell.metadata, market.dataPolicy.allowMetadataIn)) {
    reasons.push(
      reason(
        "cell",
        "cell.metadata_not_allowed",
        `Cell "${plane.cell.id}" keeps metadata in ${plane.cell.metadata}, which market "${marketId}" does not allow.`
      )
    );
  }
  return reasons;
}

// 6. Availability -----------------------------------------------------------

function decideAvailability(
  world: PolicyWorld,
  action: PolicyAction
): readonly DecisionReason[] {
  if (!action.adapter) return [];
  const entry = world.catalog.get(action.adapter);
  if (!entry) {
    return [
      reason(
        "availability",
        "availability.not_registered",
        `Adapter "${action.adapter}" is not in the registry.`
      ),
    ];
  }
  const { adapter } = entry;
  const reasons: DecisionReason[] = [];
  if (action.port && adapter.port !== action.port) {
    reasons.push(
      reason(
        "availability",
        "availability.wrong_port",
        `Adapter "${adapter.id}" serves "${adapter.port}", not "${action.port}".`
      )
    );
  }
  if (adapter.devOnly && world.production) {
    reasons.push(
      reason(
        "availability",
        "availability.dev_only",
        `Adapter "${adapter.id}" runs outside production only.`
      )
    );
  }
  if (adapter.status === "planned") {
    reasons.push(
      reason(
        "availability",
        "availability.not_built",
        `Adapter "${adapter.id}" is declared and its vendor code is not built yet.`
      )
    );
  }
  if (world.envFor) {
    const availability = adapter.availability(world.envFor(adapter));
    if (!availability.available && availability.missingEnv.length > 0) {
      reasons.push(
        reason(
          "availability",
          "availability.missing_env",
          `Adapter "${adapter.id}" is missing: ${availability.missingEnv.join(", ")}.`,
          { missingEnv: availability.missingEnv }
        )
      );
    } else if (!availability.available && adapter.status === "built") {
      // Any other reason an adapter gives for not serving counts just the same.
      reasons.push(
        reason(
          "availability",
          `availability.${availability.reason}`,
          `Adapter "${adapter.id}" reports that it is unavailable.`
        )
      );
    }
  }
  return reasons;
}

// The whole decision --------------------------------------------------------

function adapterPolicyVerdict(
  world: PolicyWorld,
  action: PolicyAction,
  market: MarketConfig
): DataPolicyVerdict {
  if (!action.adapter) return { reasons: [], exceptions: [] };
  const entry = world.catalog.get(action.adapter);
  if (!entry) {
    return {
      reasons: [
        reason(
          "data-policy",
          "policy.declaration_missing",
          `No data-handling declaration exists for "${action.adapter}".`
        ),
      ],
      exceptions: [],
    };
  }
  if (!entry.handling) {
    return {
      reasons: [
        reason(
          "data-policy",
          "policy.declaration_invalid",
          `The declaration for "${action.adapter}" is invalid: ${entry.declarationIssues.join("; ")}`
        ),
      ],
      exceptions: [],
    };
  }
  return decideDataPolicy({
    handling: entry.handling,
    market,
    cell: world.plane.cell,
    attestations: world.plane.attestations,
    features: action.features ?? [],
    now: world.now,
    // The guard reads people's forwarded messages, mail and files, so the same zero-retention rule
    // holds for it as for a model (round l12, LJ3): a content-screen call counts as carrying words.
    carriesWords:
      (entry.adapter.port === "llm" ||
        entry.adapter.port === "content-screen") &&
      action.carriesPersonWords !== false,
    standing: marketStanding(world, action.market).status,
  });
}

/**
 * The channels an adapter on the channel port serves in this market. A caller that
 * names only the adapter still answers to each channel's toggle and rules.
 */
function channelsOfAdapter(
  plane: ControlPlane,
  marketId: MarketId,
  adapter: string
): readonly ChannelId[] {
  return chainCandidates(plane, marketId, "channel").flatMap((candidate) =>
    candidate.adapter === adapter && candidate.channel
      ? [candidate.channel]
      : []
  );
}

/** Run every step in order. Any failure denies, and unknown means deny. */
export function decide(world: PolicyWorld, given: PolicyAction): Decision {
  const port = adapterPort(world, given);
  const action = port === given.port ? given : { ...given, port };
  if (port === "channel" && action.adapter && !action.channel) {
    const channels = channelsOfAdapter(
      world.plane,
      action.market,
      action.adapter
    );
    const decisions = channels.map((channel) =>
      decideOne(world, { ...action, channel })
    );
    const refused = decisions.find((decision) => decision.outcome !== "allow");
    const [first] = decisions;
    if (refused) return refused;
    if (first) return first;
  }
  return decideOne(world, action);
}

function decideOne(world: PolicyWorld, action: PolicyAction): Decision {
  const market = ownEntry(world.plane.markets, action.market);
  const marketReasons = decideMarketStatus(world, action);
  if (!market) {
    return {
      outcome: "deny",
      reasons: marketReasons,
      deniedAt: "market",
      exceptions: [],
      policyVersion: world.policyVersion,
      storage: "dedupe-only",
    };
  }

  const rules = decideRules(world.plane, action);
  const dataPolicy = adapterPolicyVerdict(world, action, market);
  const denials = [
    ...marketReasons,
    ...decideToggles(world, action),
    ...(rules.effect === "deny" ? rules.reasons : []),
    ...dataPolicy.reasons,
    ...decideCell(world.plane, action.market),
    ...decideAvailability(world, action),
  ];
  const { status } = marketStanding(world, action.market);
  const storage =
    status === "off" || status === "hold" || status === "deny"
      ? "dedupe-only"
      : "normal";
  const [first] = denials;
  const base = {
    exceptions: dataPolicy.exceptions,
    policyVersion: world.policyVersion,
    storage,
    rule: rules.rule,
  } as const;

  if (first) {
    return {
      ...base,
      outcome: "deny",
      reasons: denials,
      deniedAt: first.step,
    };
  }
  if (rules.effect === "require_approval") {
    return { ...base, outcome: "require_approval", reasons: rules.reasons };
  }
  return {
    ...base,
    outcome: "allow",
    reasons: [
      rules.rule === undefined
        ? reason("rules", "allow.no_rule_needed", "Every check passed.")
        : reason(
            "rules",
            "allow.by_rule",
            `Every check passed, and rule "${rules.rule}" allows this.`,
            { rule: rules.rule }
          ),
    ],
  };
}
