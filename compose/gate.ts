/**
 * Every port call passes through here. The gate re-reads the effective control
 * plane on each call, so a toggle or a stricter policy applies to work already in
 * flight, and it builds fallback chains only from adapters that passed everything.
 */
import { costs } from "@config/costs";
import { placesStopped, seatedHere, termsOf } from "@core/beta/invite";
import { contentScreenConfig, vendorCalls } from "@config/settings";
import { isAuditCode } from "@core/audit/events";
import type { AuditEventInput } from "@core/audit/events";
import { effectiveLlmRoute, resolveChain } from "@core/control-plane/chain";
import type { ChainEntry, ChainOptions } from "@core/control-plane/chain";
import { readHeldBack } from "@core/browser/domains";
import { realSitesOpen } from "@core/browser/real-sites";
import {
  chainCandidates,
  decide,
  featureOnIn,
  toolEntryOf,
} from "@core/control-plane/decide";
import type {
  AdapterCatalog,
  PolicyAction,
  PolicyAdapter,
  PolicyWorld,
} from "@core/control-plane/decide";
import { noMarket } from "@core/control-plane/types";
import type {
  ChannelId,
  Decision,
  DecisionRow,
  LlmRoute,
  LlmRouteSpec,
  MarketId,
  PortId,
} from "@core/control-plane/types";
import {
  ApprovalRequiredError,
  EmptyChainError,
  PortDeadlineError,
  PortDeniedError,
  PortError,
} from "@core/ports/common";
import { outcomeUnknownCode } from "@core/ports/acting";
import type { AdapterDeps, AdapterEnv, Ctl } from "@core/ports/common";
import type { AdapterFor, PortMap } from "@core/ports/catalog";
import type {
  AccountFailureKind,
  ModelCallAdmission,
  ModelCallInspection,
  ModelObservation,
  ToolCallInspection,
} from "@core/ports/llm";
import {
  accountFailureCode,
  accountFailureOfCause,
  LlmUnavailableError,
} from "@core/ports/llm";
import type { RegisteredText } from "@core/ports/registered-text";
import { sessionWordsDigest } from "@core/ports/session-words";
import type { SpanName, TelemetryFields } from "@core/ports/telemetry";
import {
  readAheadAt,
  readAheadRefused,
  readAheadWork,
} from "@core/speed/speculation/kinds";
import type { ReadAheadMethod } from "@core/speed/speculation/kinds";
import { moveReasonOfDenial, moveReasonOfFailure } from "@core/telemetry/moves";
import { modelCode } from "@core/telemetry/sanitize";
import type { RouteMoveReason } from "@core/telemetry/moves";
import type { ControlPlaneSource } from "./control-plane-source";
import type { DecisionRecorder } from "./decision-recorder";
import type { AuditLedger } from "./ledger";
import { billedToUs } from "./metering";
import type { Meter } from "./metering";
import type { SendRecorder } from "./sends";
import type { TelemetryHub } from "./telemetry";
import { actingMarked, notedEgress, notedFetch } from "./acting-calls";
import { watchedFetch } from "./watch";
import type { CallWatches } from "./watch";

export type GateAction = Omit<
  ChainOptions,
  "betaAllowlisted" | "internalSubject" | "personFeaturesOff"
> & {
  /** What this call is called in a trace. `none` is for one that accounts for itself. */
  readonly span?: SpanName | "none" | undefined;
  /** Goes ahead at a person's ceiling. Only reading for danger does: see `DecideRequest`. */
  readonly pastTheCeiling?: true | undefined;
  /**
   * Which of the chain may serve this call, where not every adapter can: a grant one vendor
   * issued must never reach another, so a connection's call never falls over to a different
   * vendor. What it admits still has to pass everything, and an empty chain is the typed error.
   */
  readonly admits?: ((adapter: string) => boolean) | undefined;
  /**
   * The one method of the port this call runs, where the gated port lets a read done ahead run it:
   * only a read some kind names (`core/speed/speculation/kinds.ts`). A call written as a read ahead
   * goes on only where this is its own kind's method; left out, every read ahead is refused
   * (decision SXS2-S1-6). A person's own call goes on as ever, whatever this says.
   */
  readonly readAheadMethod?: ReadAheadMethod | undefined;
};

/** Ports where each call spends money, and so stop at a person's ceiling. */
const spendGuardedPorts: ReadonlySet<PortId> = new Set([
  "llm",
  "voice",
  "search",
  "page-read",
  "browser",
  "image",
  // A machine held for a code job is priced by the minute, and one that reports no use counts
  // against the ceiling as an unknown (HX36, S-COST-3).
  "compute",
  // A call is priced by the minute on both the carrier and the voice (VOX6, VOX7).
  "telephony",
  "call-agent",
  // Billed per call on our key (`config/costs.ts`): made sound by the second, and the travel and
  // places searches (AFB1).
  "sound",
  "places",
  "flights",
  "stays",
  // The helper jobs, billed per call on our key since round l12 (LG1, LM3, LO4). The guard's own
  // reading goes past the ceiling, as reading for danger does (`gatedContentScreenPort`, LL3).
  "content-screen",
  "memory-search",
  "ocr",
  // A tool call through the apps port is billed per call on our key (the apps plan, 3.2).
  "apps",
]);

/**
 * Whether a port's calls stop at a person's ceiling. `compose/tests/metering.test.ts` holds every
 * port billed on our key to it.
 */
export function isSpendGuardedPort(port: PortId) {
  return spendGuardedPorts.has(port);
}

/** What a port's calls are called in a trace, unless the call says otherwise. */
const portSpans: Partial<Readonly<Record<PortId, SpanName>>> = {
  voice: "voice.transcribe",
  search: "search.query",
  "page-read": "page.read",
  // A shared video's page is a page read like any other (AC4).
  "video-links": "page.read",
  browser: "browser.step",
  mail: "connector.call",
  calendar: "connector.call",
  contacts: "connector.call",
  connector: "connector.call",
  "team-chat": "connector.call",
  notes: "connector.call",
  marketing: "connector.call",
  files: "connector.call",
  tasks: "connector.call",
  "meeting-notes": "connector.call",
  issues: "connector.call",
  "code-host": "connector.call",
  // A processor's payouts to their bank, on their own restricted key (9B, MO13).
  payouts: "connector.call",
  payments: "connector.call",
  "mandate-payments": "connector.call",
  flights: "connector.call",
  stays: "connector.call",
  reservations: "connector.call",
  places: "connector.call",
  weather: "connector.call",
  gifs: "connector.call",
  "agent-peers": "connector.call",
  "sms-code": "connector.call",
  // A made file, as media's span names it (B5).
  sound: "media.normalize",
  rides: "connector.call",
  tickets: "connector.call",
  // Round 2b (MKI1).
  food: "connector.call",
  groceries: "connector.call",
  "ride-orders": "connector.call",
  appointments: "connector.call",
  parcels: "connector.call",
  "store-orders": "connector.call",
  media: "media.normalize",
  blob: "media.normalize",
  document: "document.render",
  image: "image.generate",
  channel: "delivery.say",
};

/**
 * What makes a decision with no trace the same as the last one: the policy version, the market,
 * the port, the adapter and the reason. A sweep with no trace asked the same thing on the same terms
 * every 20 seconds and wrote a ledger row each time (the Now board's `channel.capabilities`, about
 * 8,800 exception rows a day; an hourly blob sweep's 180 denials, about 4,350 a day; 2026-11-30).
 * Each use is still counted on `exception.use` and `policy.deny`.
 */
function tracelessKey(row: DecisionRow) {
  return [
    row.policyVersion,
    row.market,
    row.port ?? "",
    row.adapter ?? "",
    row.reason,
  ].join(":");
}

/** Only an exception or a deny with no trace is recorded once per change. */
function onceAChange(row: DecisionRow) {
  return (
    row.traceId === undefined &&
    (row.outcome === "exception" || row.outcome === "deny")
  );
}

/** What a decision row is on the ledger. An adapter's failure is not on it: that is a metric. */
function policyEventOf(
  row: DecisionRow,
  subject: string | undefined
): AuditEventInput | undefined {
  const fields = {
    actor: { kind: "system" as const },
    market: row.market === noMarket ? undefined : row.market,
    adapter: row.adapter ?? undefined,
    rule: row.rule ?? undefined,
    traceId: row.traceId,
    policyVersion: row.policyVersion,
    reasonCode: isAuditCode(row.reason) ? row.reason : "unspecified",
    decision: row.outcome,
    at: row.at.getTime(),
  };
  switch (row.outcome) {
    // A deny can be about someone never let in, who leaves a hash and no more, so it goes on
    // the system's own chain, where the trace id is the only way back to it. One with no trace is
    // the same each time on the same terms, so once per change says all of it (`tracelessKey`).
    case "deny":
      return {
        ...fields,
        type: "policy.denied",
        dedupeKey: row.traceId ? undefined : `denied:${tracelessKey(row)}`,
      };
    case "require_approval":
      return { ...fields, type: "policy.approval_required", subject };
    // Each call on the same terms says the same thing, so one per trace says all of it.
    case "exception":
      return {
        ...fields,
        type: "policy.exception_used",
        subject,
        dedupeKey: row.traceId
          ? `exception:${row.traceId}:${row.adapter ?? ""}:${row.reason}`
          : `exception:${tracelessKey(row)}`,
      };
    default:
      return undefined;
  }
}

/** A person is past what their market lets them spend, so nothing that costs money runs. */
class SpendCeilingError extends PortError {
  constructor() {
    super("spend.ceiling", "This person is at their spend ceiling.");
    this.name = "SpendCeilingError";
  }
}

/** Adapter definitions indexed by port, so `create` keeps its port's type. */
export type AdapterDefinitionsByPort = {
  readonly [K in PortId]: ReadonlyMap<string, AdapterFor<K>>;
};

export interface GateRuntime {
  readonly noteHost?: ((adapter: string, host: string) => void) | undefined;
  readonly source: ControlPlaneSource;
  /**
   * Whether the live prompt registry holds the exact words a registered text came from (design
   * 5.3, decision PRG94): the composition's cached source, its deployed seeds and active rows,
   * and, in a composition that is not production's, the seeds it measures (PRG95).
   */
  readonly promptsHold: (text: RegisteredText) => boolean;
  /**
   * Which of these digests the registry's ledger at the model's door holds for one conversation:
   * texts the door handed its sessions (registry batch 7b, decision PRG246; PRG261).
   */
  readonly sessionWordsKnown: (
    digests: readonly string[],
    conversationId: string | null
  ) => Promise<ReadonlySet<string>>;
  /**
   * The ledger's own key (decision PRG266): made from `SESSION_WORDS_KEY` alone, which the door
   * digests under too, so the route reports each text by the digest the door wrote.
   */
  readonly ledgerKey: () => Uint8Array;
  /**
   * The prompt registry's words for one adapter call (registry batch 6, decision PRG190): the
   * turn's pinned view where the call carries a turn, the current view where it carries none, and
   * the deployed seeds where the registry cannot be read, as a system text reads them (PRG47).
   */
  readonly prompts: NonNullable<AdapterDeps["prompts"]>;
  readonly catalog: AdapterCatalog;
  readonly definitions: AdapterDefinitionsByPort;
  readonly recorder: DecisionRecorder;
  readonly production: boolean;
  readonly now: () => number;
  readonly envFor: (adapter: PolicyAdapter) => AdapterEnv;
  readonly fetch: typeof fetch;
  /**
   * A test run's way out for the helper jobs alone, by port (`helperEgress`, decision LHG1): none in
   * production, and undefined for every other port, which keeps `fetch`.
   */
  readonly helperFetch?:
    | ((port: PortId) => typeof fetch | undefined)
    | undefined;
  readonly openSocket?: AdapterDeps["openSocket"];
  readonly pinnedEgress: AdapterDeps["pinnedEgress"];
  readonly conversationActivity: AdapterDeps["conversationActivity"];
  /** Denials a model call repeats every step, recorded once per policy version. */
  readonly recordedOnce: Set<string>;
  /** Each decision that is not an allow, counted as it is made, recorded or not. */
  readonly countDecisions: (rows: readonly DecisionRow[]) => void;
  /** The operators this deployment lets into a market at status `internal`. */
  readonly internalSubjects: () => ReadonlySet<string>;
  readonly watches: CallWatches;
  readonly meter: Meter;
  readonly ledger: AuditLedger;
  readonly telemetry: TelemetryHub;
  readonly sends: SendRecorder;
  /** This deployment's own Postgres, for the adapter that writes telemetry there. */
  readonly telemetrySink: AdapterDeps["telemetrySink"];
  /** The record of what an adapter made at a vendor that keeps it (DVC1). */
  readonly vendorItems?: AdapterDeps["vendorItems"];
  /** Each account's vendor quota, shared by every process of the server (GQS1). */
  readonly quotaLedger?: AdapterDeps["quotaLedger"];
  /**
   * A vendor says this account has no credit or no working key. An operator has to hear. `kind`
   * says which where the vendor's answer named it (decision BAL2), and is left out where it did not.
   */
  readonly onAccountFailure?:
    | ((
        adapter: string,
        market: string,
        kind?: AccountFailureKind,
        host?: string
      ) => void)
    | undefined;
  /**
   * An adapter on the deployment's own key had a paid call answered, sent at `sentAt` (decision
   * BAL4): the account alarm's proof that the vendor takes our calls again. `host` names which
   * vendor's account it was where the adapter spends more than one (RAP3).
   */
  readonly onAccountAnswered?:
    | ((adapter: string, sentAt: number, host?: string) => void)
    | undefined;
  /**
   * A person's browser closed after this long open, for their own usage counts (OV8): by the
   * subject the call was made for, never by what it did.
   */
  readonly onBrowserClosed?:
    | ((closed: {
        readonly subject: string;
        readonly market: string;
        readonly ms: number;
      }) => void)
    | undefined;
}

/**
 * The way out an adapter on this port is given: a helper job's own in a test run that names one
 * (decision LHG1), else the composition's, which every other port always takes.
 */
export function wayOutFor(
  runtime: Pick<GateRuntime, "fetch" | "helperFetch">,
  port: PortId
): typeof fetch {
  return runtime.helperFetch?.(port) ?? runtime.fetch;
}

/**
 * On whose credential an adapter calls, from `config/costs.ts`. An adapter with no row there is
 * not known to be ours, so its refusals are counted and never page.
 */
function credentialOf(adapter: string) {
  return Object.hasOwn(costs.adapters, adapter)
    ? costs.adapters[adapter]?.credential
    : undefined;
}

/**
 * The ports that take a person's money (RAP14): a 402 there is their card or bank declining (an
 * off-session decline on Stripe, a declined card on Square), never our own credit run out.
 */
const paymentPorts: ReadonlySet<PortId> = new Set([
  "payments",
  "mandate-payments",
]);

/**
 * What the wire's account watch takes for one adapter (AL6, BAL2, BAL4, RAP1, RAP3, RAP11, RAP14):
 * whose key it calls with (`config/costs.ts`, OV7, OV12), since our own code fetching a page
 * someone named is no vendor refusing us and only the deployment's key is our account; the routes
 * whose refusals are their own; whether its own mapper reads a 403 as our key refused; and whether
 * its port takes payments, where a 402 is the payer's.
 */
export function accountWatchOf(
  adapter: string,
  definition: {
    readonly port: PortId;
    readonly routeOnlyRefusals?: ((url: URL) => boolean) | undefined;
    readonly forbiddenIsTheKey?: true | undefined;
  },
  runtime: Pick<GateRuntime, "onAccountFailure" | "onAccountAnswered" | "now">
) {
  const ours = credentialOf(adapter) === "deployment";
  return {
    countRefusals: credentialOf(adapter) !== "none",
    onAccountRefused: ours
      ? (market: string, kind: AccountFailureKind, host: string) => {
          // The kind the wire read (BAL2, RAP1), and the host, whose account it is (RAP3).
          runtime.onAccountFailure?.(adapter, market, kind, host);
        }
      : undefined,
    onAccountAnswered:
      ours && runtime.onAccountAnswered !== undefined
        ? (sentAt: number, host: string) => {
            runtime.onAccountAnswered?.(adapter, sentAt, host);
          }
        : undefined,
    now: runtime.now,
    routeOnly: definition.routeOnlyRefusals,
    forbiddenIsTheKey: definition.forbiddenIsTheKey === true,
    paymentRequiredIsThePayer: paymentPorts.has(definition.port),
  };
}

/**
 * A model route's first adapter that this call cannot use, and why (decision BM4): policy kept it
 * off, or it failed, so the route went to the next one in its chain.
 */
export interface RouteMove {
  readonly adapter: string;
  readonly reason: RouteMoveReason;
}

/** What a failed call's error says, as a move's reason reads it: an LLM's own reason or a code. */
export function failureReasonOf(cause: unknown) {
  if (cause instanceof LlmUnavailableError) return cause.reason;
  return cause instanceof PortError ? cause.code : "unexpected";
}

/** One adapter a chain may use for this call, and how its use gets recorded. */
export interface GateSeat<P extends PortId> {
  readonly adapter: string;
  readonly port: () => PortMap[P];
  /**
   * On a model route's first seat, the route's own first adapter where policy kept it off this
   * call: the route has already moved to this seat (BM4).
   */
  readonly passedOver?: RouteMove | undefined;
  /** It is about to serve this call, on whatever exceptions it declares. */
  readonly used: () => void;
  readonly failed: (cause: unknown) => void;
  /** This control with the accounting seam on it, for what this adapter goes on to bill. */
  readonly metered: (ctl: Ctl) => Ctl;
}

type InstancesByPort = {
  [K in PortId]: Map<string, PortMap[K]>;
};

/** Live adapter instances, shared across markets for the life of a composition. */
export class AdapterInstances {
  readonly #runtime: GateRuntime;
  readonly #instances: InstancesByPort = {
    llm: new Map(),
    channel: new Map(),
    voice: new Map(),
    search: new Map(),
    "page-read": new Map(),
    browser: new Map(),
    mail: new Map(),
    calendar: new Map(),
    contacts: new Map(),
    connector: new Map(),
    "team-chat": new Map(),
    notes: new Map(),
    crm: new Map(),
    marketing: new Map(),
    apps: new Map(),
    social: new Map(),
    files: new Map(),
    tasks: new Map(),
    "meeting-notes": new Map(),
    issues: new Map(),
    "code-host": new Map(),
    payouts: new Map(),
    "video-links": new Map(),
    payments: new Map(),
    media: new Map(),
    blob: new Map(),
    telemetry: new Map(),
    anchor: new Map(),
    age: new Map(),
    document: new Map(),
    image: new Map(),
    flights: new Map(),
    stays: new Map(),
    reservations: new Map(),
    places: new Map(),
    weather: new Map(),
    gifs: new Map(),
    sound: new Map(),
    rides: new Map(),
    tickets: new Map(),
    "agent-mail": new Map(),
    // The coding workspace's machines (HX-A's port), gated here like any other.
    compute: new Map(),
    // Round two's ports (R2X): each serves nothing until its keys, its feature and its chain.
    telephony: new Map(),
    "call-agent": new Map(),
    "mandate-payments": new Map(),
    "content-screen": new Map(),
    "memory-search": new Map(),
    ocr: new Map(),
    // Round 2b (MKI1): each serves nothing until its keys and its market's chain.
    food: new Map(),
    groceries: new Map(),
    "ride-orders": new Map(),
    appointments: new Map(),
    parcels: new Map(),
    "store-orders": new Map(),
    // Other agents over A2A (P4, P5): a card, a message, an inbound caller's key set.
    "agent-peers": new Map(),
    // The sign-up page's code by text message (SMS2).
    "sms-code": new Map(),
  };

  constructor(runtime: GateRuntime) {
    this.#runtime = runtime;
  }

  /** Read per call, so a model switched by override applies to the next call. */
  #routeFor(table: string, route: LlmRoute, market: MarketId): LlmRouteSpec {
    const plane = this.#runtime.source.latest?.plane;
    if (!plane) {
      throw new PortError(
        "control_plane.not_loaded",
        "The control plane has not loaded yet."
      );
    }
    try {
      return effectiveLlmRoute(plane, market, table, route);
    } catch (cause) {
      throw new PortError(
        "route.missing",
        `Market "${market}" has no "${route}" route on "${table}".`,
        { cause }
      );
    }
  }

  instance<P extends PortId>(port: P, adapter: string): PortMap[P] {
    const instances: Map<string, PortMap[P]> = this.#instances[port];
    const existing = instances.get(adapter);
    if (existing) return existing;
    const definition = this.#definition(port, adapter);
    const created = definition.create({
      // Only what this adapter declared, so it cannot read another vendor's secret.
      env: this.#runtime.envFor(definition),
      // How each request that could change something ended, for a call that acts (ONP9).
      fetch: notedFetch(
        watchedFetch({
          fetch: wayOutFor(this.#runtime, port),
          adapter,
          telemetry: () => this.#runtime.telemetry,
          noteHost: this.#runtime.noteHost,
          ...accountWatchOf(adapter, definition, this.#runtime),
        })
      ),
      openSocket: this.#runtime.openSocket,
      pinnedEgress: notedEgress(this.#runtime.pinnedEgress),
      now: this.#runtime.now,
      // One account's requests in flight and the tries again (GRL1), from the settings file.
      vendorCalls,
      // The screen's tuning from the same file, never from the environment (AF6).
      contentScreen: contentScreenConfig,
      conversationActivity: this.#runtime.conversationActivity,
      telemetrySink: this.#runtime.telemetrySink,
      vendorItems: this.#runtime.vendorItems,
      quotaLedger: this.#runtime.quotaLedger,
      // The registry's words for each call, read from this composition's own source (PRG190).
      prompts: this.#runtime.prompts,
      routeFor: (route, market) =>
        this.#routeFor(definition.routesFrom, route, market),
    });
    // A call that acts for a person whose answer was lost reads as one that may have gone (ONP9).
    const marked = actingMarked(port, created);
    instances.set(adapter, marked);
    return marked;
  }

  #definition<P extends PortId>(port: P, adapter: string): AdapterFor<P> {
    const definitions: ReadonlyMap<string, AdapterFor<P>> = this.#runtime
      .definitions[port];
    const definition = definitions.get(adapter);
    if (!definition) {
      throw new PortError(
        "adapter.not_registered",
        `Adapter "${adapter}" is not registered for "${port}".`
      );
    }
    return definition;
  }
}

/** The market-scoped gate behind one `stackFor(market)`. */
export class PortGate {
  readonly #runtime: GateRuntime;
  readonly #instances: AdapterInstances;
  readonly #market: MarketId;
  readonly #asDeployment: boolean;

  constructor(
    runtime: GateRuntime,
    instances: AdapterInstances,
    market: MarketId,
    options: { readonly asDeployment?: boolean } = {}
  ) {
    this.#runtime = runtime;
    this.#instances = instances;
    this.#market = market;
    this.#asDeployment = options.asDeployment === true;
  }

  get market() {
    return this.#market;
  }

  async #world(): Promise<PolicyWorld> {
    const effective = await this.#runtime.source.effective();
    return {
      plane: effective.plane,
      policyVersion: effective.version,
      catalog: this.#runtime.catalog,
      now: this.#runtime.now(),
      production: this.#runtime.production,
      envFor: this.#runtime.envFor,
      signoffs: effective.signoffs,
    };
  }

  #row(
    world: PolicyWorld,
    port: PortId | null,
    ctl: Ctl,
    fields: Pick<DecisionRow, "adapter" | "rule" | "outcome" | "reason">
  ): DecisionRow {
    const row: DecisionRow = {
      market: this.#market,
      port,
      policyVersion: world.policyVersion,
      at: new Date(this.#runtime.now()),
      ...fields,
    };
    return ctl.trace ? { ...row, traceId: ctl.trace.traceId } : row;
  }

  /**
   * A decision row, and the same thing on the ledger, where it belongs to someone. Every use is
   * counted (`exception.use`, `policy.deny`); an exception or a deny with no trace is written once
   * per change for each person it is about, here and, by its dedupe key, on the ledger.
   */
  #record(rows: readonly DecisionRow[], ctl: Ctl) {
    this.#runtime.countDecisions(rows);
    const kept = rows.filter((row) => this.#firstSince(row, ctl));
    this.#runtime.recorder.record(kept);
    for (const row of kept) {
      const event = policyEventOf(row, ctl.correlationHash);
      if (event) void this.#runtime.ledger.record(event);
    }
  }

  /** Whether this row says something the last one on the same terms has not. */
  #firstSince(row: DecisionRow, ctl: Ctl) {
    if (!onceAChange(row)) return true;
    // An exception's row goes on the person's own chain, so each person's says it once; a deny's
    // goes on the system's chain, which names nobody.
    const whose =
      row.outcome === "exception" ? (ctl.correlationHash ?? "") : "";
    const seen = `once:${row.outcome}:${tracelessKey(row)}:${whose}`;
    if (this.#runtime.recordedOnce.has(seen)) return false;
    if (this.#runtime.recordedOnce.size > 10_000) {
      this.#runtime.recordedOnce.clear();
    }
    this.#runtime.recordedOnce.add(seen);
    return true;
  }

  #recordDecision(
    world: PolicyWorld,
    port: PortId | null,
    adapter: string | null,
    decision: Decision,
    ctl: Ctl
  ) {
    if (decision.outcome === "allow") return;
    this.#record(
      [
        this.#row(world, port, ctl, {
          adapter,
          // The rule that decided this, not an allow rule that a later step overruled.
          rule: decision.reasons[0]?.rule ?? null,
          outcome: decision.outcome,
          reason: decision.reasons[0]?.code ?? "unspecified",
        }),
      ],
      ctl
    );
  }

  /** A denial no adapter was there to carry: nothing listed, or no such market. */
  #recordEmptyChain(
    world: PolicyWorld,
    port: PortId,
    resolution: { readonly error: EmptyChainError | null },
    ctl: Ctl
  ) {
    const first = resolution.error?.reasons[0];
    this.#record(
      [
        this.#row(world, port, ctl, {
          adapter: null,
          rule: first?.rule ?? null,
          outcome: "deny",
          reason: first?.code ?? "chain.empty",
        }),
      ],
      ctl
    );
  }

  /**
   * The same denial comes up on every step of every turn, so the first time per
   * policy version says all there is to say. The set is bounded by what config names.
   */
  #recordOnce(
    world: PolicyWorld,
    port: PortId | null,
    key: string,
    ctl: Ctl,
    fields: Pick<DecisionRow, "adapter" | "rule" | "outcome" | "reason">
  ) {
    const seen = `${world.policyVersion}:${this.#market}:${key}:${fields.reason}`;
    if (this.#runtime.recordedOnce.has(seen)) return;
    if (this.#runtime.recordedOnce.size > 10_000) {
      this.#runtime.recordedOnce.clear();
    }
    this.#runtime.recordedOnce.add(seen);
    this.#record([this.#row(world, port, ctl, fields)], ctl);
  }

  #recordExceptions(
    world: PolicyWorld,
    port: PortId,
    entry: ChainEntry,
    ctl: Ctl
  ) {
    this.#record(
      entry.decision.exceptions.map((exception) =>
        this.#row(world, port, ctl, {
          adapter: exception.adapter,
          rule: null,
          outcome: "exception",
          reason: exception.id,
        })
      ),
      ctl
    );
  }

  #recordFailure(
    world: PolicyWorld,
    port: PortId,
    adapter: string,
    cause: unknown,
    ctl: Ctl
  ) {
    // The code only. An error message can carry user content.
    this.#runtime.recorder.record([
      this.#row(world, port, ctl, {
        adapter,
        rule: null,
        outcome: "error",
        reason: cause instanceof PortError ? cause.code : "adapter.unexpected",
      }),
    ]);
    if (cause instanceof PortError && cause.code === accountFailureCode) {
      this.#runtime.onAccountFailure?.(
        adapter,
        this.#market,
        accountFailureOfCause(cause)
      );
    }
  }

  /**
   * A call written as a read ahead (`work` is `speculation`; decision SXS2-S1-6) goes on only where
   * the gated port names, as `readAheadMethod`, the method its own kind reads (`readAheadAt`).
   * Every other call on every port, and every entry here that names no method, refuses it first:
   * before the plane is read, anything is decided or written, or an adapter is reached. So a read
   * ahead only ever reads what its kind reads, whichever port its control is handed to.
   */
  #refuseReadAhead(port: PortId | null, ctl: Ctl, method?: ReadAheadMethod) {
    if (ctl.trace?.work !== readAheadWork) return;
    if (
      port !== null &&
      method !== undefined &&
      readAheadAt(ctl.trace, port, method).is === "ahead"
    ) {
      return;
    }
    throw new PortError(
      readAheadRefused,
      "A read done ahead may only make the read of its own kind."
    );
  }

  #assertCtl(world: PolicyWorld, port: PortId | null, ctl: Ctl) {
    if (ctl.market !== this.#market) {
      this.#record(
        [
          this.#row(world, port, ctl, {
            adapter: null,
            rule: null,
            outcome: "deny",
            reason: "gate.market_mismatch",
          }),
        ],
        ctl
      );
      throw new PortDeniedError([
        {
          step: "market",
          code: "gate.market_mismatch",
          detail: `A call for market "${ctl.market}" reached the "${this.#market}" stack.`,
        },
      ]);
    }
    ctl.signal.throwIfAborted();
    if (ctl.deadlineAt !== undefined && this.#runtime.now() > ctl.deadlineAt) {
      throw new PortDeadlineError();
    }
  }

  #subjectAllowlisted(world: PolicyWorld, ctl: Ctl) {
    if (this.#asDeployment) return true;
    const hash = ctl.correlationHash;
    const market = world.plane.markets[this.#market];
    if (hash === undefined || market?.beta.allowlist.includes(hash) !== true) {
      return false;
    }
    // A kill of this market's places, or a tester paused by `beta set --pause`, turns them away on
    // their next call, by whatever path (CBA10, CBA12).
    if (
      placesStopped(world.plane, this.#market) ||
      termsOf(world.plane, this.#market, hash)?.paused === true
    ) {
      return false;
    }
    // In the market of places alone, the list alone is not enough: their seat must name the market
    // their own number places them in, and that market must still be seatable and stand with no
    // hold, as the plane runs now. Every path reaches this, the door's and every other (CBA3).
    return !market.placesOnly || seatedHere(world.plane, this.#market, hash);
  }

  /** Who this subject is to the market's status. Each list opens its own status only. */
  #subjectAccess(world: PolicyWorld, ctl: Ctl) {
    const hash = ctl.correlationHash;
    const betaAllowlisted = this.#subjectAllowlisted(world, ctl);
    return {
      betaAllowlisted,
      internalSubject:
        this.#asDeployment ||
        (hash !== undefined && this.#runtime.internalSubjects().has(hash)),
      // Features turned off for this tester alone, by `beta set --off` (CBA12): they only take away.
      personFeaturesOff:
        betaAllowlisted && hash !== undefined
          ? termsOf(world.plane, this.#market, hash)?.off
          : undefined,
    };
  }

  /**
   * Run a call on the first adapter that passed everything, moving down the chain
   * on a retryable failure. Nothing here can reach an adapter outside the chain.
   */
  async call<P extends PortId, T>(
    port: P,
    action: GateAction,
    ctl: Ctl,
    invoke: (
      instance: PortMap[P],
      adapter: string,
      /** The caller's control, with the trace and the accounting seam on it. */
      watched: Ctl,
      /** Closed attributes for the span, for what only the result can say. */
      note: (attributes: TelemetryFields) => void,
      /** Another adapter stands behind this one on the chain (ORV1, MFV2). */
      behindIt: boolean
    ) => Promise<T>
  ): Promise<T> {
    this.#refuseReadAhead(port, ctl, action.readAheadMethod);
    const world = await this.#world();
    this.#assertCtl(world, port, ctl);
    const {
      span,
      pastTheCeiling,
      admits,
      readAheadMethod: _ahead,
      ...choice
    } = action;
    const resolution = this.#resolved(world, port, choice, ctl);
    const chain =
      admits === undefined
        ? resolution.chain
        : resolution.chain.filter((entry) => admits(entry.adapter));
    if (chain.length === 0) {
      throw new EmptyChainError(
        this.#market,
        port,
        resolution.denied
          .filter((entry) => admits?.(entry.adapter) ?? true)
          .flatMap((entry) => entry.decision.reasons)
      );
    }
    if (!pastTheCeiling) await this.#assertSpend(world, port, ctl);
    // A model route whose first adapter policy kept off has moved before anything is tried (BM4).
    const passedOver = this.#passedOver(world, port, choice, resolution);
    let firstFailure: string | undefined;
    let firstError: Error | undefined;

    const attempt = async (index: number): Promise<T> => {
      const entry = chain[index];
      if (!entry) {
        throw new PortError(
          "chain.exhausted",
          "The chain has no more adapters."
        );
      }
      this.#recordExceptions(world, port, entry, ctl);
      const watch = this.#watch(world, port, entry.adapter, span, ctl);
      try {
        const result = await watch.run(() =>
          invoke(
            this.#instances.instance(port, entry.adapter),
            entry.adapter,
            watch.ctl,
            watch.note,
            index + 1 < chain.length
          )
        );
        watch.finish();
        const [head] = chain;
        const moved =
          passedOver ??
          (index > 0 && head && firstFailure !== undefined
            ? {
                adapter: head.adapter,
                reason: moveReasonOfFailure(firstFailure),
              }
            : undefined);
        if (
          moved &&
          port === "llm" &&
          choice.route !== undefined &&
          choice.decideFamily === undefined
        ) {
          this.noteRouteMoved(
            { route: choice.route, moved, to: entry.adapter },
            ctl
          );
        }
        return result;
      } catch (error) {
        watch.fail(error);
        if (index === 0) {
          firstFailure = failureReasonOf(error);
          firstError = error instanceof Error ? error : undefined;
        }
        this.#recordFailure(world, port, entry.adapter, error, ctl);
        const hasNext = index + 1 < chain.length;
        // A call that acts whose answer was lost may have gone through: never sent again on the
        // next adapter (ONP9), whatever `retryable` tells a desk that reads it as unclear.
        const canRetry =
          error instanceof PortError &&
          error.retryable &&
          error.code !== outcomeUnknownCode &&
          hasNext &&
          !ctl.signal.aborted &&
          (ctl.deadlineAt === undefined ||
            this.#runtime.now() <= ctl.deadlineAt);
        if (canRetry) return attempt(index + 1);
        // A model route whose adapter behind failed too ends with its own first adapter's reason,
        // as a turn's does (ORV14): never the one behind's credit or limit (MFA6).
        if (
          port === "llm" &&
          index > 0 &&
          choice.route !== undefined &&
          choice.decideFamily === undefined &&
          firstError !== undefined
        ) {
          throw firstError;
        }
        throw error;
      }
    };
    return attempt(0);
  }

  /** The adapters that passed everything, or the typed error, with denials recorded. */
  #resolved(world: PolicyWorld, port: PortId, action: GateAction, ctl: Ctl) {
    const resolution = resolveChain(world, this.#market, port, {
      ...action,
      ...this.#subjectAccess(world, ctl),
    });
    for (const entry of resolution.denied) {
      // Quick questions run on every message, and a vendor policy keeps off them is kept off the
      // same way each time, so once per policy version says all there is to say.
      if (action.decideFamily) {
        this.#recordOnce(world, port, `decide:${entry.adapter}`, ctl, {
          adapter: entry.adapter,
          rule: entry.decision.reasons[0]?.rule ?? null,
          outcome: "deny",
          reason: entry.decision.reasons[0]?.code ?? "unspecified",
        });
      } else {
        this.#recordDecision(world, port, entry.adapter, entry.decision, ctl);
      }
    }
    if (resolution.error && resolution.denied.length === 0) {
      this.#recordEmptyChain(world, port, resolution, ctl);
    }
    if (resolution.error) {
      const approval = resolution.denied.find(
        (entry) => entry.decision.outcome === "require_approval"
      );
      if (approval) throw new ApprovalRequiredError(approval.decision.rule);
      throw resolution.error;
    }
    return resolution;
  }

  /**
   * The chain as it stands now, for a caller that has to drive it. A model does: it only
   * fails once it is streaming, long after any call here returned. Each seat was decided
   * on this call, so a kill reaches work already in flight, and nothing here can reach
   * an adapter outside the chain.
   */
  async seats<P extends PortId>(
    port: P,
    action: GateAction,
    ctl: Ctl
  ): Promise<readonly GateSeat<P>[]> {
    this.#refuseReadAhead(port, ctl, action.readAheadMethod);
    const world = await this.#world();
    this.#assertCtl(world, port, ctl);
    const resolution = this.#resolved(world, port, action, ctl);
    const passedOver = this.#passedOver(world, port, action, resolution);
    return resolution.chain.map((entry, index) => ({
      adapter: entry.adapter,
      port: () => this.#instances.instance(port, entry.adapter),
      passedOver: index === 0 ? passedOver : undefined,
      used: () => {
        this.#recordExceptions(world, port, entry, ctl);
      },
      failed: (cause) => {
        this.#recordFailure(world, port, entry.adapter, cause, ctl);
      },
      metered: (scope) =>
        this.#runtime.watches.accountFor({
          port,
          adapter: entry.adapter,
          ctl: scope,
        }),
    }));
  }

  /**
   * A model route's own first adapter, where policy kept it off this call, and the first reason it
   * gave; nothing on any other port, on a quick question, or where the first adapter serves. Quick
   * questions move by design: above `internal` a vendor with no limit on what it keeps is passed
   * over for a person's words, and the next on the chain answers.
   */
  #passedOver(
    world: PolicyWorld,
    port: PortId,
    action: Pick<GateAction, "channel" | "decideFamily" | "route" | "inGroup">,
    resolution: ReturnType<typeof resolveChain>
  ): RouteMove | undefined {
    if (
      port !== "llm" ||
      action.route === undefined ||
      action.decideFamily !== undefined
    ) {
      return undefined;
    }
    const [first] = chainCandidates(
      world.plane,
      this.#market,
      port,
      action.channel,
      undefined,
      action.route,
      action.inGroup
    );
    if (!first || resolution.chain[0]?.adapter === first.adapter) {
      return undefined;
    }
    const denied = resolution.denied.find(
      (entry) => entry.adapter === first.adapter
    );
    return denied
      ? {
          adapter: first.adapter,
          reason: moveReasonOfDenial(denied.decision.reasons[0]?.code ?? ""),
        }
      : undefined;
  }

  /**
   * A model route went to the next adapter in its chain (decision BM4): one point, by the route, the
   * adapter it moved off, the one that answered and the fixed reason, which AL22 reads so the
   * founders hear why. Counts and codes only, never a word of the call.
   */
  noteRouteMoved(
    move: {
      readonly route: LlmRoute;
      readonly moved: RouteMove;
      readonly to: string;
    },
    ctl: Ctl
  ) {
    this.#runtime.telemetry.metric("model.route_moved", 1, {
      market: this.#market,
      route: move.route,
      adapter: move.moved.adapter,
      result: move.to,
      kind: move.moved.reason,
      population: ctl.trace?.population,
    });
  }

  #watch(
    world: PolicyWorld,
    port: PortId,
    adapter: string,
    span: SpanName | "none" | undefined,
    ctl: Ctl
  ) {
    const definitions: ReadonlyMap<
      string,
      Pick<AdapterFor<PortId>, "handling">
    > = this.#runtime.definitions[port];
    return this.#runtime.watches.watch({
      span: span === "none" ? undefined : (span ?? portSpans[port]),
      port,
      adapter,
      ctl,
      policyVersion: world.policyVersion,
      // Billed by what `config/costs.ts` says of the adapter, not by its port (cold audit 89).
      billed: billedToUs(
        port,
        adapter,
        definitions.get(adapter)?.handling.vendor.kind
      ),
    });
  }

  /** At their ceiling, nothing that costs money runs for this person, whoever asked. */
  async #assertSpend(world: PolicyWorld, port: PortId, ctl: Ctl) {
    if (!isSpendGuardedPort(port)) return;
    const state = await this.#runtime.meter.spendState(
      this.#market,
      ctl.correlationHash
    );
    if (state !== "ceiling") return;
    this.#runtime.telemetry.metric("cost.ceiling_hits", 1, {
      market: this.#market,
    });
    this.#recordOnce(world, port, `spend:${ctl.correlationHash ?? ""}`, ctl, {
      adapter: null,
      rule: null,
      outcome: "deny",
      reason: "spend.ceiling",
    });
    throw new SpendCeilingError();
  }

  /** The audit ledger, for a gated port that has to write before it acts. */
  get ledger() {
    return this.#runtime.ledger;
  }

  /** Where a send is recorded, whichever way it landed. */
  get sends() {
    return this.#runtime.sends;
  }

  /** Whether this is production's composition: the registry's gate throws on stray text elsewhere. */
  get production() {
    return this.#runtime.production;
  }

  /**
   * Whether the live prompt registry holds every artifact a registered text came from (design 5.3,
   * PRG94). One it does not is `stray`: filled from a seed set no live registry serves, or words
   * whose digest differs from the live one's.
   */
  promptsHold(text: RegisteredText): boolean {
    return this.#runtime.promptsHold(text);
  }

  /**
   * How many of a session's texts, by their paragraphs' digests, the registry's ledger lacks for
   * the conversation the door wrote them under: each one the door never handed that session
   * (registry batch 7b, design 3.6, decision PRG246; scoped since its cold check, PRG261). A text
   * the door handed another conversation's session is not this one's, and with no conversation
   * known, or a ledger that cannot be read, none is known, so each counts (fail closed).
   */
  /**
   * The ledger's keyed digest of a paragraph, for one binding of a model (decision PRG266): its key
   * read once, as the binding starts, so a call reports each user text by the digest the door
   * wrote, and never its words.
   */
  ledgerDigest(): (paragraph: string) => string {
    const key = this.#runtime.ledgerKey();
    return (paragraph) => sessionWordsDigest(key, paragraph);
  }

  async unknownSessionWords(
    digests: readonly string[],
    ledger: { readonly conversationId: string | null } | undefined
  ): Promise<number> {
    if (digests.length === 0) return 0;
    const known =
      ledger === undefined
        ? new Set<string>()
        : await this.#runtime
            .sessionWordsKnown(digests, ledger.conversationId)
            .catch((): ReadonlySet<string> => new Set());
    return digests.filter((digest) => !known.has(digest)).length;
  }

  /** The hub, for what only a gated port can measure, such as how long a browser stayed open. */
  get telemetry() {
    return this.#runtime.telemetry;
  }

  /** Where a person's browser time goes once it closes, for their usage counts, if anywhere. */
  get onBrowserClosed() {
    return this.#runtime.onBrowserClosed;
  }

  /** The way of paying a rail declares, so a record says how money moved. */
  paymentModeOf(adapter: string) {
    return this.#runtime.definitions.payments.get(adapter)?.paymentMode;
  }

  /** The market's status as the file and its rows stand now, for a switch kept per status (FD1). */
  async marketStatus(): Promise<string | undefined> {
    return (await this.#world()).plane.markets[this.#market]?.status;
  }

  /**
   * Whether a switch is on in this market as its rows stand now, its country's too; unknown is off.
   * For a switch that shapes how a port is called rather than whether (Web Bot Auth, P7).
   */
  async featureOn(feature: string): Promise<boolean> {
    return featureOnIn((await this.#world()).plane, this.#market, feature);
  }

  /** The test sites as the file lists them, for a browser that may reach only those (RV1). */
  async testSites(): Promise<readonly string[]> {
    return (await this.#world()).plane.browser.testSites;
  }

  /**
   * Whether this market browses real sites now (RV1), so a browser opened here may reach one
   * whatever it was opened on: a sign-in pop-up on a provider's own host, or a browser opened
   * blank and sent somewhere later. Each address it is sent to is still decided on its own.
   */
  async realSitesOpen(): Promise<boolean> {
    const world = await this.#world();
    const market = world.plane.markets[this.#market];
    return market !== undefined && realSitesOpen(world, this.#market, market);
  }

  /**
   * Whether a page read may go to this address, as its redirects are asked: no site the table
   * holds `blocked`, and none nothing automated reads (LinkedIn, until N21; XD3).
   */
  async readMayGo(address: string): Promise<boolean> {
    const world = await this.#world();
    return readHeldBack(address, world.plane.browser) === undefined;
  }

  /**
   * The market's own way out for its browsers, when the file names one (decision BR3): an http
   * proxy in its country that every request of a browser opened here leaves through.
   */
  async browserEgress(): Promise<string | undefined> {
    const world = await this.#world();
    return world.plane.markets[this.#market]?.browser?.egressProxy;
  }

  /**
   * Another market's own way out, where the file names one (decision SXSY3-2): a shop's page is
   * read from the shop's own country, so an Indian shop from India's way out. Only a market the
   * file has, by its own id; nothing else names a way out.
   */
  async browserEgressOf(market: string): Promise<string | undefined> {
    const { markets } = (await this.#world()).plane;
    return Object.hasOwn(markets, market)
      ? markets[market]?.browser?.egressProxy
      : undefined;
  }

  /**
   * Whether an adapter runs on a vendor's own network rather than this deployment's, by its own
   * declaration: a hosted browser reaches a site from addresses that are not ours (decision BR2).
   */
  runsElsewhere(port: PortId, adapter: string): boolean {
    const definitions: ReadonlyMap<
      string,
      Pick<AdapterFor<PortId>, "handling">
    > = this.#runtime.definitions[port];
    return definitions.get(adapter)?.handling.vendor.kind === "third-party";
  }

  /** The policy version in force for a row about to go on the ledger. */
  async policyVersion() {
    return (await this.#world()).policyVersion;
  }

  /** The clock the rest of this composition runs on. */
  get now() {
    return this.#runtime.now;
  }

  /**
   * Run a call on one specific adapter, for work with affinity such as an open
   * browser session. There is no fallback, and the decision is re-checked, so a
   * market that loses an adapter mid-session stops using it.
   */
  async pinned<P extends PortId, T>(
    port: P,
    adapter: string,
    action: GateAction,
    ctl: Ctl,
    invoke: (instance: PortMap[P]) => Promise<T>
  ): Promise<T> {
    this.#refuseReadAhead(port, ctl, action.readAheadMethod);
    const world = await this.#world();
    this.#assertCtl(world, port, ctl);
    const { span, readAheadMethod: _ahead, ...choice } = action;
    const decision = decide(world, {
      ...choice,
      market: this.#market,
      port,
      adapter,
      ...this.#subjectAccess(world, ctl),
    });
    this.#recordDecision(world, port, adapter, decision, ctl);
    if (decision.outcome === "require_approval") {
      throw new ApprovalRequiredError(decision.rule);
    }
    if (decision.outcome === "deny") {
      throw new PortDeniedError(decision.reasons);
    }
    this.#recordExceptions(world, port, { adapter, decision }, ctl);
    const watch = this.#watch(world, port, adapter, span, ctl);
    try {
      const result = await watch.run(() =>
        invoke(this.#instances.instance(port, adapter))
      );
      watch.finish();
      return result;
    } catch (error) {
      watch.fail(error);
      this.#recordFailure(world, port, adapter, error, ctl);
      throw error;
    }
  }

  /**
   * Let go of something an adapter is holding open, such as a browser a finished job left. It
   * reaches the adapter whatever the market now allows, because closing only ever takes away:
   * a market that went to waitlist or off mid-job must still be able to close what it opened.
   * Nothing about the market is decided, so no decision row is written: an allowed call leaves
   * none anywhere else either.
   */
  async release<P extends PortId>(
    port: P,
    adapter: string,
    ctl: Ctl,
    invoke: (
      instance: PortMap[P],
      /** The caller's control with the accounting seam on it, for what closing bills (SXSY3-6). */
      metered: Ctl
    ) => Promise<void>
  ): Promise<void> {
    this.#refuseReadAhead(port, ctl);
    const world = await this.#world();
    this.#assertCtl(world, port, ctl);
    await invoke(
      this.#instances.instance(port, adapter),
      this.#runtime.watches.accountFor({ port, adapter, ctl })
    );
  }

  /**
   * `release` on the first adapter this market lists for the port, whatever the market now allows
   * (finding 83): a deletion from the store a person's bytes were written to only takes away. A
   * market that lists none has none to reach, and that throws.
   */
  async releaseListed<P extends PortId, TResult>(
    port: P,
    ctl: Ctl,
    invoke: (instance: PortMap[P]) => Promise<TResult>
  ): Promise<TResult> {
    this.#refuseReadAhead(port, ctl);
    const world = await this.#world();
    this.#assertCtl(world, port, ctl);
    const [first] = chainCandidates(world.plane, this.#market, port);
    if (!first) {
      throw new PortError(
        "adapter.none_listed",
        `This market lists no adapter for "${port}".`
      );
    }
    return invoke(this.#instances.instance(port, first.adapter));
  }

  /**
   * Work that reaches a vendor on a client of its own, because its adapter is not built yet.
   * It answers to what a port call answers to: the decision, asked again each time so a kill
   * reaches a worker already running, a person's ceiling, a span, and the cost ledger, where
   * what nobody reported on is an unknown and never free.
   */
  async throughOwnClient<T>(
    port: PortId,
    adapter: string,
    ctl: Ctl,
    work: () => Promise<T>
  ): Promise<T> {
    this.#refuseReadAhead(port, ctl);
    const world = await this.#world();
    this.#assertCtl(world, port, ctl);
    const decision = decide(world, {
      market: this.#market,
      port,
      adapter,
      ...this.#subjectAccess(world, ctl),
    });
    this.#recordDecision(world, port, adapter, decision, ctl);
    if (decision.outcome === "require_approval") {
      throw new ApprovalRequiredError(decision.rule);
    }
    if (decision.outcome === "deny") {
      throw new PortDeniedError(decision.reasons);
    }
    await this.#assertSpend(world, port, ctl);
    this.#recordExceptions(world, port, { adapter, decision }, ctl);
    const watch = this.#watch(world, port, adapter, undefined, ctl);
    try {
      const result = await watch.run(work);
      watch.ctl.account?.({ kind: "browser", calls: 1, state: "finished" });
      watch.finish();
      return result;
    } catch (error) {
      watch.ctl.account?.({
        kind: "browser",
        state: "abandoned",
        reason: "vendor_unanswered",
      });
      watch.fail(error);
      this.#recordFailure(world, port, adapter, error, ctl);
      throw error;
    }
  }

  /**
   * Run something on every adapter a market can use, such as subscribing to
   * events. That is the deployment acting, not a subject, so a beta market's
   * allowlist does not apply here. It applies to each subject's own calls.
   */
  async everyAdapter<P extends PortId>(
    port: P,
    action: GateAction,
    ctl: Ctl,
    invoke: (instance: PortMap[P], adapter: string) => Promise<void>
  ): Promise<void> {
    this.#refuseReadAhead(port, ctl, action.readAheadMethod);
    const world = await this.#world();
    this.#assertCtl(world, port, ctl);
    const { span: _span, readAheadMethod: _ahead, ...choice } = action;
    const resolution = resolveChain(world, this.#market, port, {
      ...choice,
      betaAllowlisted: true,
      internalSubject: true,
    });
    for (const entry of resolution.denied) {
      this.#recordDecision(world, port, entry.adapter, entry.decision, ctl);
    }
    if (resolution.error) throw resolution.error;
    await Promise.all(
      resolution.chain.map((entry) =>
        invoke(this.#instances.instance(port, entry.adapter), entry.adapter)
      )
    );
  }

  /**
   * What one model call may use. The model is already bound by now, and only here is
   * it known which tools and files this call carries. A tool whose port has nothing
   * this market may use comes out of the request, so one kill reaches the wire.
   */
  async admitModelCall(
    adapter: string,
    call: ModelCallInspection,
    channel: ChannelId | undefined,
    ctl: Ctl
  ): Promise<ModelCallAdmission> {
    this.#refuseReadAhead("llm", ctl);
    const world = await this.#world();
    const base = {
      market: this.#market,
      channel,
      ...this.#subjectAccess(world, ctl),
    };
    const droppedTools: string[] = [];

    const deniedFeatures = call.features.filter((feature) => {
      const decision = decide(world, {
        ...base,
        port: "llm",
        adapter,
        features: [feature],
      });
      if (decision.outcome === "allow") return false;
      this.#recordDecision(world, "llm", adapter, decision, ctl);
      return true;
    });

    for (const hosted of call.hostedTools) {
      if (!hosted.servedBy || !hosted.port) {
        droppedTools.push(hosted.name);
        this.#recordOnce(world, "llm", `hosted:${hosted.name}`, ctl, {
          adapter,
          rule: null,
          outcome: "deny",
          reason: "tool.hosted_undeclared",
        });
        continue;
      }
      const decision = decide(world, {
        ...base,
        port: hosted.port,
        adapter: hosted.servedBy,
      });
      if (decision.outcome === "allow") {
        // Each use of a hosted tool sends data out on these terms, so each one counts.
        this.#recordExceptions(
          world,
          hosted.port,
          { adapter: hosted.servedBy, decision },
          ctl
        );
      } else {
        droppedTools.push(hosted.name);
        this.#recordOnce(world, hosted.port, hosted.servedBy, ctl, {
          adapter: hosted.servedBy,
          rule: decision.reasons[0]?.rule ?? null,
          outcome: decision.outcome,
          reason: decision.reasons[0]?.code ?? "unspecified",
        });
      }
    }

    for (const tool of call.tools) {
      const refusal = this.#toolRefusal(world, tool, base);
      if (refusal) {
        droppedTools.push(tool);
        this.#recordOnce(world, null, `tool:${tool}`, ctl, {
          adapter: null,
          rule: refusal.rule ?? null,
          outcome: "deny",
          // A tool's name comes from our own code, so it can go on the row.
          reason: `${refusal.code}:${tool}`,
        });
      }
    }
    const spend = await this.#runtime.meter.spendState(
      this.#market,
      ctl.correlationHash
    );
    if (spend === "ceiling") {
      this.#runtime.telemetry.metric("cost.ceiling_hits", 1, {
        market: this.#market,
      });
      this.#recordOnce(
        world,
        "llm",
        `spend:${ctl.correlationHash ?? ""}`,
        ctl,
        {
          adapter,
          rule: null,
          outcome: "deny",
          reason: "spend.ceiling",
        }
      );
    }
    return {
      deniedFeatures,
      droppedTools,
      refusal: spend === "ceiling" ? "spend_ceiling" : undefined,
    };
  }

  /**
   * A model has asked for a tool, and nothing has run it yet. Every tool on every route goes
   * past this, whoever wrote it, so a new one cannot forget: anything irreversible gets its
   * row before the framework sees the call, and with no row the call never reaches it.
   */
  async admitToolCall(
    adapter: string,
    call: ToolCallInspection,
    channel: ChannelId | undefined,
    ctl: Ctl
  ): Promise<void> {
    this.#refuseReadAhead(null, ctl);
    const world = await this.#world();
    // A tool this market refuses comes off the request, and a model that names it anyway is refused
    // here by name, as a grant is (`llm.tool_not_granted`): leaving it off the wire alone held only
    // as long as the framework never ran a call it was not offered (decision FC7).
    const refusal = this.#toolRefusal(world, call.toolName, {
      market: this.#market,
      channel,
      ...this.#subjectAccess(world, ctl),
    });
    if (refusal) {
      this.#recordOnce(world, null, `tool:${call.toolName}`, ctl, {
        adapter: null,
        rule: refusal.rule ?? null,
        outcome: "deny",
        // A tool's name comes from our own code, so it can go on the row.
        reason: `${refusal.code}:${call.toolName}`,
      });
      throw new PortError(
        "llm.tool_not_granted",
        "A model called a tool this market does not offer."
      );
    }
    const entry = toolEntryOf(world.plane, call.toolName);
    if (entry?.effectClass !== "irreversible") return;
    await this.#runtime.ledger.require({
      type: "action.irreversible_intent",
      actor: { kind: "agent" },
      subject: ctl.correlationHash,
      target: { kind: "tool_call", id: call.toolCallId },
      market: this.#market,
      channel,
      adapter,
      effectClass: "irreversible",
      traceId: ctl.trace?.traceId,
      policyVersion: world.policyVersion,
      reasonCode: call.toolName,
      // A vendor says what its call ids are, and nothing says they stay unique past a turn. A
      // repeat within this trace is the same call tried again, and in another it is a new one.
      dedupeKey: `intent:${ctl.trace?.traceId ?? "no-trace"}:${call.toolCallId}`,
    });
  }

  /** Model calls that went wrong on the way: what a retry or a failover looks like here. */
  noteModelObservation(
    adapter: string,
    observation: ModelObservation,
    ctl: Ctl
  ) {
    const labels = {
      market: this.#market,
      adapter,
      // As telemetry holds a model's id, a slash read as a colon (decision BM6).
      model: modelCode(observation.modelId),
    };
    switch (observation.type) {
      case "retry":
      case "hedge":
        this.#runtime.telemetry.metric("model.retries", 1, {
          ...labels,
          error_tag: observation.reason,
        });
        return;
      case "failover":
        this.#runtime.telemetry.metric("model.fallbacks", 1, {
          ...labels,
          error_tag: observation.reason,
        });
        return;
      case "vendor_refused":
        this.#runtime.telemetry.metric("model.errors", 1, {
          ...labels,
          error_tag: "vendor_refused",
          outcome: ctl.trace ? "traced" : "untraced",
        });
        return;
      case "account_failed":
        this.#runtime.telemetry.metric("model.errors", 1, {
          ...labels,
          error_tag: accountFailureCode,
          outcome: ctl.trace ? "traced" : "untraced",
        });
        this.#runtime.onAccountFailure?.(
          adapter,
          this.#market,
          observation.kind
        );
        return;
      default:
    }
  }

  #toolRefusal(
    world: PolicyWorld,
    tool: string,
    base: Pick<
      PolicyAction,
      "market" | "channel" | "betaAllowlisted" | "internalSubject"
    >
  ): { readonly code: string; readonly rule?: string | undefined } | undefined {
    const entry = toolEntryOf(world.plane, tool);
    if (!entry) return { code: "tool.undeclared" };
    const decision = decide(world, {
      ...base,
      tool,
      effectClass: entry.effectClass,
      port: entry.port,
      features: entry.feature ? [entry.feature] : undefined,
    });
    if (decision.outcome === "deny") {
      return {
        code: decision.reasons[0]?.code ?? "tool.denied",
        rule: decision.reasons[0]?.rule,
      };
    }
    // Only an irreversible tool has a question of its own to ask, so a rule tightened to "ask
    // first" refuses any other tool rather than letting it run unasked (AF5).
    if (
      decision.outcome === "require_approval" &&
      entry.effectClass !== "irreversible"
    ) {
      return {
        code: "tool.approval_unavailable",
        rule: decision.reasons[0]?.rule,
      };
    }
    if (entry.port) {
      const { chain } = resolveChain(world, this.#market, entry.port, {
        betaAllowlisted: base.betaAllowlisted,
        internalSubject: base.internalSubject,
      });
      if (chain.length === 0) return { code: "tool.port_empty" };
    }
    return undefined;
  }

  /**
   * Whether a port has anything this market may use, without calling it. Given a call's terms (a
   * provider's own adapter and the feature it needs), whether that call would find one.
   */
  async available(
    port: PortId,
    ctl: Ctl,
    terms: Pick<GateAction, "admits" | "features"> = {}
  ) {
    this.#refuseReadAhead(port, ctl);
    const world = await this.#world();
    this.#assertCtl(world, port, ctl);
    const resolution = resolveChain(world, this.#market, port, {
      features: terms.features,
      ...this.#subjectAccess(world, ctl),
    });
    const { admits } = terms;
    return admits === undefined
      ? resolution.chain.length > 0
      : resolution.chain.some((entry) => admits(entry.adapter));
  }

  /**
   * Decide an action with no adapter attached, such as a tool call. The caller
   * enforces the answer, and a denial or approval requirement is recorded here.
   */
  async decide(
    action: Omit<
      PolicyAction,
      "market" | "betaAllowlisted" | "internalSubject"
    >,
    ctl: Ctl,
    options: { readonly asDeployment?: boolean } = {}
  ): Promise<Decision> {
    this.#refuseReadAhead(action.port ?? null, ctl);
    const world = await this.#world();
    this.#assertCtl(world, action.port ?? null, ctl);
    const decision = decide(world, {
      ...action,
      market: this.#market,
      ...(options.asDeployment === true
        ? { betaAllowlisted: true, internalSubject: true }
        : this.#subjectAccess(world, ctl)),
    });
    this.#recordDecision(
      world,
      action.port ?? null,
      action.adapter ?? null,
      decision,
      ctl
    );
    return decision;
  }
}
