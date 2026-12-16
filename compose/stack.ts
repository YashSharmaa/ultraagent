/**
 * The composition root. It builds policy-gated ports for a market from the
 * control plane and the adapter registry, and holds the instances they share.
 */
import { overridesWithLocalHelpers } from "@config/stacks";
import { closedBeta, costLimits } from "@config/settings";
import { measuredSeeds, promptSeeds } from "@config/prompts/seeds";
import type { RegistryRows, Seed } from "@core/control-plane/registry/types";
import { artifactDigest } from "@core/control-plane/registry/digest";
import type {
  RegisteredSource,
  RegisteredText,
} from "@core/ports/registered-text";
import type { SpendConfig } from "@core/control-plane/types";
import type { WeatherPort } from "@core/ports/weather";
import { gatedWeatherPort } from "./gated-ports/weather";
import type { AgentPeersPort } from "@core/ports/agent-peers";
import { gatedAgentPeersPort } from "./gated-ports/agent-peers";
import type { SmsCodePort } from "@core/ports/sms-code";
import { gatedSmsCodePort } from "./gated-ports/sms-code";
import { gatedAppsPort } from "./gated-ports/apps";
import type { GifsPort } from "@core/ports/gifs";
import { gatedGifsPort } from "./gated-ports/gifs";
import type { SoundPort } from "@core/ports/sound";
import { gatedSoundPort } from "./gated-ports/sound";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import {
  decideDoor,
  decideMailDoor,
  decideMailPushDoor,
} from "@core/control-plane/door";
import type { PolicyAdapter, PolicyWorld } from "@core/control-plane/decide";
import { controlPlaneReferenceIssues } from "@core/control-plane/doctor";
import type { Signoff } from "@core/compliance/ladder";
import type { OverrideEntry } from "@core/control-plane/overrides";
import { deploymentAdapters } from "@core/telemetry/deployment";
import { isTelemetryCode } from "@core/telemetry/sanitize";
import type {
  HeldConnection,
  HeldDropReason,
} from "@core/speed/speculation/counts";
import { noMarket } from "@core/control-plane/types";
import type {
  ChannelId,
  ControlPlane,
  Decision,
  DecisionRow,
  MarketId,
  PortId,
} from "@core/control-plane/types";
import type { BlobPort } from "@core/ports/blob";
import type { BrowserPort } from "@core/ports/browser";
import type { CalendarPort } from "@core/ports/calendar";
import type { ChannelPort } from "@core/ports/channel";
import type { ContactsPort } from "@core/ports/contacts";
import type { DocumentPort } from "@core/ports/document";
import type { ImagePort } from "@core/ports/image";
import type { ConnectorPort, ConnectorProvider } from "@core/ports/connector";
import type { MailPort } from "@core/ports/mail";
import type { PayoutsPort } from "@core/ports/payouts";
import type { MediaPort } from "@core/ports/media";
import type { NotesPort } from "@core/ports/notes";
import type { CrmPort } from "@core/ports/crm";
import type { MarketingPort } from "@core/ports/marketing";
import type { AppCatalogPort } from "@core/ports/apps";
import type { SocialPort } from "@core/ports/social";
import type { VideoLinkPort } from "@core/ports/video-links";
import type { TeamChatPort } from "@core/ports/team-chat";
import type { FilesPort } from "@core/ports/files";
import type { TasksPort } from "@core/ports/tasks";
import type {
  CodeHostPort,
  IssueTrackerPort,
  MeetingNotesPort,
} from "@core/ports/work-apps";
import type {
  FlightsPort,
  PlacesPort,
  ReservationsPort,
  RidesPort,
  StaysPort,
  TicketsPort,
} from "@core/ports/booking/verticals";
import type { BookingPort } from "@core/ports/booking/offers";
import type { AppointmentQuery } from "@core/ports/booking/appointments";
import type { AgeAssurancePort } from "@core/ports/age";
import type { AnchorPort } from "@core/ports/anchor";
import { PortUnsupportedError } from "@core/ports/common";
import type {
  AdapterDeps,
  AdapterEnv,
  Ctl,
  PromptsAt,
} from "@core/ports/common";
import type { AdapterFor, AnyAdapterDefinition } from "@core/ports/catalog";
import type { ComputePort } from "@core/ports/compute";
import type { AgentMailPort } from "@core/ports/agent-mail";
import type { LlmPort } from "@core/ports/llm";
import type { PageReadPort } from "@core/ports/page-read";
import type { SearchPort } from "@core/ports/search";
import type { VoicePort } from "@core/ports/voice";
import { ControlPlaneSource } from "./control-plane-source";
import { DecisionRecorder } from "./decision-recorder";
import type { DecisionSink } from "./decision-recorder";
import { buildDoor } from "./door";
import { egressSocket } from "./egress";
import type { ChannelDoor } from "./door";
import { AdapterInstances, PortGate } from "./gate";
import type { AdapterDefinitionsByPort, GateRuntime } from "./gate";
import { internalSubjectsReader } from "./internal-subjects";
import type { InternalSubjectsState } from "./internal-subjects";
import { gatedAgePort } from "./gated-ports/age";
import { gatedBlobPort, releasedBlobPort } from "./gated-ports/blob";
import { gatedBrowserPort } from "./gated-ports/browser";
import { gatedComputePort } from "./gated-ports/compute";
import {
  gatedMemorySearchPort,
  gatedOcrPort,
} from "./gated-ports/memory-search";
import type { GatedMemorySearch, GatedOcr } from "./gated-ports/memory-search";
import {
  gatedContentScreenPort,
  guardQueues,
  screenVerdicts,
} from "./gated-ports/content-screen";
import type { KeptVerdicts } from "@core/content-screen/screen";
import type {
  GatedContentScreen,
  GuardQueues,
} from "./gated-ports/content-screen";
import { gatedAgentMailPort } from "./gated-ports/agent-mail";
import { withPaymentSwitches } from "./pay-mandates";
import { withTravelSwitches } from "./travel-switches";
import { gatedOnDemandPorts } from "./gated-ports/on-demand";
import { gatedPartnerPorts } from "./gated-ports/partners";
import { gatedBookingPorts } from "./gated-ports/booking";
import { connectorTermsOf } from "./gated-ports/connector-terms";
import { gatedConnectorPorts } from "./gated-ports/connectors";
import { gatedDocumentPort } from "./gated-ports/document";
import { gatedImagePort } from "./gated-ports/image";
import { gatedPaymentsPort } from "./gated-ports/payments";
import type { GatedPayments } from "./gated-ports/payments";
import { gatedChannelPort } from "./gated-ports/channel";
import { gatedLlmPort } from "./gated-ports/llm";
import { gatedMediaPort } from "./gated-ports/media";
import { gatedPageReadPort } from "./gated-ports/page-read";
import { gatedVideoLinkPort } from "./gated-ports/video-links";
import { gatedSearchPort } from "./gated-ports/search";
import { createResearchShared, forgetHeldReads } from "./research";
import type { ResearchShared } from "./research";
import { gatedVoicePort } from "./gated-ports/voice";
import { createLedger } from "./ledger";
import type { AuditLedger, LedgerWriter } from "./ledger";
import { createMeter } from "./metering";
import type { CostLedgerRow, Meter, MeterOptions } from "./metering";
import { createSendRecorder } from "./sends";
import type { DeliveredInput, SendRecorder, SourceInput } from "./sends";
import { closedListsFor } from "./observability";
import { createTelemetryHub } from "./telemetry";
import type { TelemetryHub } from "./telemetry";
import { createCallWatches } from "./watch";
import { openRegistrySource } from "./registry-source";
import type { RegistrySource } from "./registry-source";
import { sessionLedgerKey } from "@shared/identity/subject-hash";

type PartnerPorts = ReturnType<typeof gatedPartnerPorts>;

interface GatedStack {
  readonly market: MarketId;
  readonly llm: LlmPort;
  readonly channel: ChannelPort;
  readonly voice: VoicePort;
  readonly search: SearchPort;
  readonly pageRead: PageReadPort;
  readonly browser: BrowserPort;
  readonly mail: MailPort;
  readonly calendar: CalendarPort;
  readonly contacts: ContactsPort;
  /** Google's own connection. Any provider's, by name, is `connectorFor`. */
  readonly connector: ConnectorPort;
  readonly connectorFor: (provider: ConnectorProvider) => ConnectorPort;
  readonly teamChat: TeamChatPort;
  readonly notes: NotesPort;
  /** Their CRM, on the provider that issued the grant (HubSpot first, then Attio and Affinity). */
  readonly crm: CrmPort;
  /** Their marketing tool, on the provider that issued the grant (HubSpot's; B2HSM1). */
  readonly marketing: MarketingPort;
  /** Their other apps through a connection service's catalogue (the apps plan, CMB3). */
  readonly apps: AppCatalogPort;
  /** A social network's official API, on the provider that issued the grant (LinkedIn, 8G). */
  readonly social: SocialPort;
  /** Their own work files (Google Docs, Sheets and Slides through `drive.file`; 9E, WA1). */
  readonly files: FilesPort;
  /** Their own to-do lists (Google Tasks; 9E, WA6). */
  readonly tasks: TasksPort;
  /** Their meeting notes (Granola), an issue tracker (Linear) and a code host (GitHub; 9E). */
  readonly meetingNotes: MeetingNotesPort;
  readonly issues: IssueTrackerPort;
  readonly codeHost: CodeHostPort;
  /** A payments processor's payouts to their bank, read only (Stripe by a restricted key; 9B). */
  readonly payouts: PayoutsPort;
  /** A shared video's own page: its words where it hands them over, or its film (AC4, 8C). */
  readonly videoLinks: Pick<VideoLinkPort, "read">;
  /** Other agents over A2A, at the domain a person names (P4, P5; AGP5, AGP6). */
  readonly agentPeers: AgentPeersPort;
  /** The sign-up page's code by text message, where `smsSignUp` is on (SMS2). */
  readonly smsCode: SmsCodePort;
  readonly payments: GatedPayments;
  readonly media: MediaPort;
  readonly blob: BlobPort;
  /** The store as a deletion reads it, whatever the market now allows (A2G3). */
  readonly blobForDeletion: BlobPort;
  readonly age: AgeAssurancePort;
  readonly document: DocumentPort;
  readonly image: ImagePort;
  /** Sound effects, instrumental music and cleaned recordings (B5, MNS1 to MNS4). */
  readonly sound: SoundPort;
  readonly flights: FlightsPort;
  readonly stays: StaysPort;
  readonly reservations: ReservationsPort;
  readonly places: PlacesPort;
  /** Today's and tomorrow's weather from a forecast source (F16, KH6). */
  readonly weather: WeatherPort;
  /** Reaction GIFs, by the vendor's address; off for testers (MCH6, FD1). */
  readonly gifs: GifsPort;
  readonly rides: RidesPort;
  readonly tickets: TicketsPort;
  /** The appointment search and links; a provider's own interface is `appointmentPartners`. */
  readonly appointments: BookingPort<AppointmentQuery>;
  /** Round two's partners, every one the market may use now, each call pinned and decided (R2X4). */
  readonly reservationPartners: PartnerPorts["reservationPartners"];
  readonly appointmentPartners: PartnerPorts["appointmentPartners"];
  readonly travelPartners: PartnerPorts["travelPartners"];
  readonly mandatePayments: PartnerPorts["mandatePayments"];
  /** Food, grocery and ride providers, every one the market may use now, each call pinned (ORT4). */
  readonly onDemand: ReturnType<typeof gatedOnDemandPorts>["onDemand"];
  /**
   * A machine for a code job, behind `codeExecution` (decision HX30). Only the code agent's sandbox
   * opens one: every other agent keeps the blob store's, which has no shell.
   */
  readonly compute: ComputePort;
  /** Memory search's local models and local OCR, each call decided on the market (MS, WMS4). */
  readonly memorySearch: GatedMemorySearch;
  readonly ocr: GatedOcr;
  /**
   * The content screen (GU1, WGD1): untrusted text read on this machine for orders aimed at an
   * assistant. Throws the gate's refusal where the market has no screen listed.
   */
  readonly contentScreen: GatedContentScreen;
  /** The agent's own address: a forwarded mail read, and a mail sent with a yes. */
  readonly agentMail: Omit<AgentMailPort, "receiveWebhook">;
  /** Decide an action with no adapter attached, such as a tool call. */
  authorize(
    action: Parameters<PortGate["decide"]>[0],
    ctl: Ctl
  ): Promise<Decision>;
  /**
   * Whether a port has anything this market may use, without calling it; given the features a call
   * needs, whether that call would find one (the sign-up page's code by text, SMS4).
   */
  available(
    port: PortId,
    ctl: Ctl,
    terms?: Pick<NonNullable<Parameters<PortGate["available"]>[2]>, "features">
  ): Promise<boolean>;
  /**
   * Whether this provider's account could be connected here now: its own connector, with the
   * feature it needs, and never another provider's (a CRM's key page says nothing of Google's).
   */
  connectable(provider: ConnectorProvider, ctl: Ctl): Promise<boolean>;
  /** Work on a vendor's own client, under the same decision, ceiling, span and cost row. */
  throughOwnClient: PortGate["throughOwnClient"];
}

export interface CompositionOptions {
  readonly file: ControlPlane;
  readonly registry: readonly AnyAdapterDefinition[];
  /** Reads one environment variable. Adapters only ever see what they declared. */
  readonly readEnv: (name: string) => string | undefined;
  readonly production: boolean;
  readonly readDbOverrides?: () => Promise<readonly OverrideEntry[]>;
  /** What people have signed off on, for the status ladder. */
  readonly readSignoffs?: () => Promise<readonly Signoff[]>;
  readonly decisionSink?: DecisionSink;
  readonly onRecordError?: (cause: unknown) => void;
  readonly fetch?: typeof fetch;
  /**
   * The helper jobs' own way out in a test run, by port (`helperEgress`, decision LHG1). Left out,
   * as in production, they go out through `fetch` as every adapter does.
   */
  readonly helperFetch?: GateRuntime["helperFetch"];
  /** A socket for an adapter that speaks over one (FI8). Left out, the runtime's own WebSocket. */
  readonly openSocket?: AdapterDeps["openSocket"];
  /** For an adapter that fetches what someone named. See `PinnedEgress`. */
  readonly pinnedEgress?: AdapterDeps["pinnedEgress"];
  /** What the deployment's own records say about a conversation, for an adapter to ask. */
  readonly conversationActivity?: AdapterDeps["conversationActivity"];
  /** Writes one row to the audit ledger. Left out, nothing is kept, and nothing blocks. */
  readonly ledgerWriter?: LedgerWriter;
  /** This deployment's own Postgres, for the adapter that writes telemetry there. */
  readonly telemetrySink?: AdapterDeps["telemetrySink"];
  /**
   * The record of what an adapter made at a vendor that keeps it, which the clearing job deletes
   * there (DVC1). Left out, nothing is recorded.
   */
  readonly vendorItems?: AdapterDeps["vendorItems"];
  /**
   * Each account's vendor quota, shared by every process of the server (GQS1). Left out, each
   * adapter keeps it in this process alone.
   */
  readonly quotaLedger?: AdapterDeps["quotaLedger"];
  /** A vendor says this account has no credit or no working key. An operator has to hear. */
  readonly onAccountFailure?: GateRuntime["onAccountFailure"];
  /** A paid call on the deployment's own key answered (decision BAL4). */
  readonly onAccountAnswered?: GateRuntime["onAccountAnswered"];
  readonly onBrowserClosed?: GateRuntime["onBrowserClosed"];
  readonly writeCost?: (row: CostLedgerRow) => Promise<void>;
  readonly readSpend?: MeterOptions["readSpend"];
  readonly writeDelivered?: (rows: readonly DeliveredInput[]) => Promise<void>;
  readonly writeSources?: (rows: readonly SourceInput[]) => Promise<void>;
  /** Where something this layer holds on behalf of a turn could not be written. A line, no words. */
  readonly onObservabilityError?: (line: string) => void;
  readonly now?: () => number;
  readonly refreshMs?: number;
  /** For a tool that reads config during an outage. A server never sets this. */
  readonly whenUnreadable?: "refuse" | "show-what-is-readable";
  /** The prompt registry's rows. Left out, its seeds and the env's kills alone. */
  readonly readRegistryRows?: () => Promise<RegistryRows>;
  /**
   * Words a test, an eval or a script measures that no live registry serves, such as a fixture's
   * own (`tests/helpers/registered-text.ts`): the runtime gate holds text filled from exactly these
   * seeds, each by its id, version and digest, as it holds the deployed seeds' (decision PRG95),
   * and, with them, the eval and script seeds on disk (`measuredSeeds`), which a composition left
   * without it never holds (PRG98). Read at each check, so a fixture made after the composition
   * counts. A production composition refuses it, and no file that ships may name it
   * (`local-registry/no-registered-text-mint`).
   */
  readonly measuredPrompts?: () => readonly Seed[];
  /** What a version set stands for, written once per set served (`prompt_sets`). */
  readonly recordPromptSet?: (
    set: string,
    members: readonly string[]
  ) => Promise<void>;
  /**
   * Which of these digests the registry's ledger at the model's door holds for one conversation
   * (`session_words`, registry batch 7b, decision PRG246; scoped since its cold check, PRG261): what
   * the door handed that conversation's sessions, or, for `null`, a session of none. Left out, the
   * ledger holds none, so every user text a session's call carries is unknown.
   */
  readonly knownSessionWords?: (
    digests: readonly string[],
    conversationId: string | null
  ) => Promise<ReadonlySet<string>>;
  /**
   * The ledger's own key, which the door digests each paragraph under (decision PRG266). Left out,
   * the one `sessionLedgerKey` makes from `SESSION_WORDS_KEY`, as the door takes it.
   */
  readonly ledgerKey?: () => Uint8Array;
}

export interface Composition {
  /**
   * The ports for a market. `asDeployment` is for work that a turn already admitted
   * started, such as a subagent's model call: there is no subject in hand to look up,
   * and the beta allowlist was checked when the turn began. Everything else still applies.
   */
  stackFor(
    market: MarketId,
    options?: { readonly asDeployment?: boolean }
  ): GatedStack;
  /**
   * The way in for a channel's webhooks, when one is open. A raw channel adapter never
   * leaves this module: everything else reaches a channel through a market's stack.
   */
  openDoor(channel: ChannelId): Promise<ChannelDoor | undefined>;
  /**
   * The way in for mail to the agent's own address: its webhook verified, and the domain it
   * receives for. Undefined where no market has `agentEmail` on, or no adapter can serve it.
   */
  openMailDoor(): Promise<
    | {
        readonly adapter: string;
        readonly receive: AgentMailPort["receiveWebhook"];
        readonly domain: () => string | undefined;
      }
    | undefined
  >;
  /**
   * The way in for a mailbox's push (GPU3): the push verified, and nothing else of the adapter.
   * Undefined where no market has `mailPush` on, or no mail adapter's push is wired.
   */
  openMailPushDoor(): Promise<
    | {
        readonly adapter: string;
        readonly receive: NonNullable<MailPort["receivePush"]>;
      }
    | undefined
  >;
  /** Someone declined before any market was known. A code, never who they are. */
  recordPreMarketDecline(reason: string): void;
  /** The operators this deployment lists, and anything wrong with that list. */
  internalSubjects(): InternalSubjectsState;
  readonly source: ControlPlaneSource;
  /** The prompt registry, cached, with one view pinned per turn (design 4). */
  readonly prompts: RegistrySource;
  /** A snapshot for `explain` and the doctor, with live env availability. */
  world(): Promise<PolicyWorld>;
  /** Wait for decision rows already recorded to reach the sink. */
  flushDecisions(): Promise<void>;
  /** Where anything that has to be on the record goes. See `core/audit/events.ts`. */
  readonly ledger: AuditLedger;
  /** Spans and metrics. Nothing here is ever waited for by a person. */
  readonly telemetry: TelemetryHub;
  /** Each person's spend, and what it means for their next turn. */
  readonly meter: Meter;
  /**
   * The day a person spends within, as the meter holds them to it: a closed-beta tester's own at
   * `internal` (CBT4), the market's for everyone else. Work that reserves money before it starts
   * (a job, a routine's run, a hand-back, a second look) asks this, so what it is granted is what
   * the meter will let it spend (the registry release's fourth small truth, PRG212).
   */
  spendFor(market: string, subject: string): SpendConfig | undefined;
  /** The store a checkpoint is anchored in, when one can serve this deployment. */
  anchor(): Promise<
    { readonly adapter: string; readonly port: AnchorPort } | undefined
  >;
  /**
   * The email port for our own mail, when one may serve this deployment (MS7): the status page's,
   * only to an address that confirmed and only what `compose/status.ts` writes, and the landing
   * site's list's welcome note, only to a lead whose consent named it (WLM3).
   */
  statusMail(): Promise<
    { readonly adapter: string; readonly port: AgentMailPort } | undefined
  >;
  /** Wait for everything buffered to be offered to wherever it goes. */
  flushObservability(): Promise<void>;
  /**
   * Drop what this process holds of this person's reads (SXS2-S1-1): every kind, their cached
   * searches and pages included, on an erasure (the default) or a forget; only their calendar's or
   * mail's, as `only` names, on a disconnect or a mailbox's push. Each lives 10 minutes at most, so
   * a replica that never hears of the erasure holds them no longer than that.
   */
  forgetResearchOf(
    subject: string,
    why?: HeldDropReason,
    only?: readonly HeldConnection[]
  ): void;
}

function definitionsByPort(
  registry: readonly AnyAdapterDefinition[]
): AdapterDefinitionsByPort {
  const select = <P extends PortId>(port: P) => {
    const entries = registry.flatMap((definition): [string, AdapterFor<P>][] =>
      isForPort(definition, port) ? [[definition.id, definition]] : []
    );
    return new Map(entries);
  };
  return {
    llm: select("llm"),
    channel: select("channel"),
    voice: select("voice"),
    search: select("search"),
    "page-read": select("page-read"),
    browser: select("browser"),
    mail: select("mail"),
    calendar: select("calendar"),
    contacts: select("contacts"),
    connector: select("connector"),
    "team-chat": select("team-chat"),
    notes: select("notes"),
    crm: select("crm"),
    marketing: select("marketing"),
    apps: select("apps"),
    social: select("social"),
    files: select("files"),
    tasks: select("tasks"),
    "meeting-notes": select("meeting-notes"),
    issues: select("issues"),
    "code-host": select("code-host"),
    payouts: select("payouts"),
    "video-links": select("video-links"),
    payments: select("payments"),
    media: select("media"),
    blob: select("blob"),
    telemetry: select("telemetry"),
    anchor: select("anchor"),
    age: select("age"),
    document: select("document"),
    image: select("image"),
    sound: select("sound"),
    flights: select("flights"),
    stays: select("stays"),
    reservations: select("reservations"),
    places: select("places"),
    weather: select("weather"),
    gifs: select("gifs"),
    rides: select("rides"),
    tickets: select("tickets"),
    "agent-mail": select("agent-mail"),
    compute: select("compute"),
    telephony: select("telephony"),
    "call-agent": select("call-agent"),
    "mandate-payments": select("mandate-payments"),
    "content-screen": select("content-screen"),
    "memory-search": select("memory-search"),
    ocr: select("ocr"),
    food: select("food"),
    groceries: select("groceries"),
    "ride-orders": select("ride-orders"),
    appointments: select("appointments"),
    parcels: select("parcels"),
    "store-orders": select("store-orders"),
    "agent-peers": select("agent-peers"),
    "sms-code": select("sms-code"),
  };
}

function isForPort<P extends PortId>(
  definition: AnyAdapterDefinition,
  port: P
): definition is AnyAdapterDefinition & AdapterFor<P> {
  return definition.port === port;
}

function gatedStack(
  gate: PortGate,
  research: ResearchShared,
  telemetry: TelemetryHub,
  screenQueues: GuardQueues,
  keptScreenVerdicts: KeptVerdicts
): GatedStack {
  const llm = gatedLlmPort(gate);
  return {
    market: gate.market,
    llm,
    channel: gatedChannelPort(gate),
    voice: gatedVoicePort(gate),
    search: gatedSearchPort(gate, research),
    pageRead: gatedPageReadPort(gate, research),
    browser: gatedBrowserPort(gate, research),
    compute: gatedComputePort(gate, telemetry),
    memorySearch: gatedMemorySearchPort(gate),
    ocr: gatedOcrPort(gate),
    // The screen's own second read of what it held asks the market's decision layer (C3).
    contentScreen: gatedContentScreenPort(
      gate,
      screenQueues,
      keptScreenVerdicts,
      llm
    ),
    agentMail: gatedAgentMailPort(gate),
    media: gatedMediaPort(gate),
    blob: gatedBlobPort(gate),
    blobForDeletion: releasedBlobPort(gate),
    age: gatedAgePort(gate),
    document: gatedDocumentPort(gate),
    image: gatedImagePort(gate),
    sound: gatedSoundPort(gate),
    ...gatedConnectorPorts(gate, research),
    ...gatedBookingPorts(gate),
    ...gatedPartnerPorts(gate),
    ...gatedOnDemandPorts(gate),
    weather: gatedWeatherPort(gate, research),
    apps: gatedAppsPort(gate),
    gifs: gatedGifsPort(gate),
    payments: gatedPaymentsPort(gate),
    videoLinks: gatedVideoLinkPort(gate),
    agentPeers: gatedAgentPeersPort(gate),
    smsCode: gatedSmsCodePort(gate),
    authorize: (action, ctl) => gate.decide(action, ctl),
    available: (port, ctl, terms) => gate.available(port, ctl, terms),
    connectable: (provider, ctl) =>
      gate.available("connector", ctl, connectorTermsOf(provider)),
    throughOwnClient: (port, adapter, ctl, work) =>
      gate.throughOwnClient(port, adapter, ctl, work),
  };
}

/**
 * One refused account is one incident and one line (AL6, OV12). The wire sees the vendor's 401,
 * 402 or 403 as it comes back, and then the adapter says its account failed, so a second report of
 * the same adapter in the same market within a few seconds is the same cause, and goes nowhere.
 * The adapter's own reading names the kind the wire could not (decision BAL2), so a report with a
 * kind is a cause of its own and still goes through after the wire's.
 */
function oneReportPerCause(
  report: CompositionOptions["onAccountFailure"],
  now: () => number
): CompositionOptions["onAccountFailure"] {
  if (!report) return undefined;
  const sameCauseMs = 5000;
  const last = new Map<string, { at: number; host: string | undefined }>();
  return (adapter, market, kind, host) => {
    const key = `${adapter}\n${market}\n${kind ?? ""}`;
    const at = now();
    const before = last.get(key);
    // Another host of the same adapter may be another vendor's account (RAP3): a cause of its own.
    // A report that names no host is the adapter's own reading of what the wire already said.
    const sameAccount =
      before !== undefined &&
      (host === undefined || before.host === undefined || before.host === host);
    if (before !== undefined && sameAccount && at - before.at < sameCauseMs) {
      return;
    }
    last.set(key, { at, host: host ?? before?.host });
    report(adapter, market, kind, host);
  };
}

/**
 * The market a decision's count may name. A row before any market (`noMarket`) names none, and nor
 * does one of the plane's tables (`__default__`, `__held__`, `__deny__`), which a loop over every
 * market asks too: no code starts with an underscore, so as a label the hub would drop it as a leak
 * and page (AL8, decision B4Y). The row itself keeps the market.
 */
function countedMarket(market: string) {
  return market !== noMarket && isTelemetryCode(market) ? market : undefined;
}

/**
 * A closed-beta tester's day (CBT4): `closedBeta` in config/settings.ts, or a day of their own set
 * by `beta set --day` (CBA12), within the market's either way: clamped here, where it is read.
 */
function testerSpend(
  spend: SpendConfig | undefined,
  ownDay?: number
): SpendConfig {
  const cap = ownDay ?? closedBeta.testerDailyCeilingMicros;
  if (spend === undefined) {
    return {
      ceilingMicros: cap,
      window: "day",
      degradeAt: closedBeta.testerDegradeAt,
      degradeRoutes: {},
      unknownCallMicros: costLimits.unknownCallMicros,
    };
  }
  return {
    ...spend,
    window: "day",
    ceilingMicros:
      spend.window === "day" ? Math.min(spend.ceilingMicros, cap) : cap,
  };
}

/**
 * The deployed seeds as one view, with no row, no env kill and no turn: the words every kill sends
 * an artifact back to, which a system text reads where the registry cannot be read (batch 2,
 * PRG47). Made by the registry's own cached source, here at the composition root, since nothing
 * else may make registered text (PRG85, PRG90).
 */
export const deployedPrompts = openRegistrySource({
  seeds: promptSeeds,
  readEnvOverrides: () => undefined,
  now: Date.now,
}).deployed;

/** A seed's exact words as the gate asks after them: `id@version#digest`, the digest its own. */
const measuredDigests = new WeakMap<Seed, string>();
function measuredKey(seed: Seed) {
  let digest = measuredDigests.get(seed);
  if (digest === undefined) {
    digest = artifactDigest(seed);
    measuredDigests.set(seed, digest);
  }
  return `${seed.id}@${String(seed.version)}#${digest}`;
}

/**
 * What the runtime gate holds as registered beside the live registry (decisions PRG95 and PRG98):
 * nothing in production, and nothing in a test's or a development composition that does not
 * measure. Only a composition created with `measuredPrompts` (an eval's, a script's, or a test's
 * that measures fixtures) holds the seeds on disk that evals and scripts are measured on
 * (`measuredSeeds`, reviewed by deploy and never served, which no file that ships can make a view
 * of), and the seeds it names for itself. An eval's judge words its whole question through a
 * trusted slot, so held by every composition it would register any words a helper put there (the
 * provenance round's cold check, M1). Each is held by its own words' digest, worked out here, so a
 * seed copied from one of them with other words is still stray.
 */
function measuredHolds(
  production: boolean,
  measured: CompositionOptions["measuredPrompts"]
): (source: RegisteredSource) => boolean {
  if (production) {
    if (measured !== undefined) {
      throw new Error(
        "A production composition holds the live registry alone, never words a test or an eval measures."
      );
    }
    return () => false;
  }
  if (measured === undefined) return () => false;
  let onDisk: ReadonlySet<string> | undefined;
  return (source) => {
    const key = `${source.id}@${String(source.version)}#${source.digest}`;
    onDisk ??= new Set(measuredSeeds.map(measuredKey));
    return (
      onDisk.has(key) || measured().some((seed) => measuredKey(seed) === key)
    );
  };
}

export function createComposition(options: CompositionOptions): Composition {
  const now = options.now ?? Date.now;
  const measured = measuredHolds(options.production, options.measuredPrompts);
  const catalog = buildAdapterCatalog(options.registry);
  // A processor's and a travel partner's live switch come from the settings file alone, never the
  // environment (PM8, A2D5).
  const adapterEnv = withTravelSwitches(withPaymentSwitches(options.readEnv));
  const envFor = (adapter: PolicyAdapter): AdapterEnv =>
    Object.fromEntries(
      [...adapter.requiredEnv, ...adapter.optionalEnv].map((name) => [
        name,
        adapterEnv(name),
      ])
    );
  const source = new ControlPlaneSource({
    file: options.file,
    declarations: options.registry.map((definition) => definition.handling),
    // With the local helper models' one switch under it, where it is set (round l12, L4, LL2).
    readEnvOverrides: () =>
      overridesWithLocalHelpers(
        options.readEnv("CONTROL_PLANE_OVERRIDES"),
        options.readEnv("LOCAL_HELPER_MODELS")
      ),
    extraIssues: (plane) => controlPlaneReferenceIssues(plane, catalog),
    now,
    readDbOverrides: options.readDbOverrides,
    readSignoffs: options.readSignoffs,
    refreshMs: options.refreshMs,
    whenUnreadable: options.whenUnreadable,
  });
  const prompts = openRegistrySource({
    // The deployed seeds only: no caller hands the composition words to register (PRG85).
    seeds: promptSeeds,
    readEnvOverrides: () => options.readEnv("CONTROL_PLANE_OVERRIDES"),
    readRows: options.readRegistryRows,
    recordSet: options.recordPromptSet,
    now,
    refreshMs: options.refreshMs,
    whenUnreadable: options.whenUnreadable,
  });
  const artifactSetOf = (turnKey: string | undefined) =>
    prompts.pinnedSet(turnKey);
  /**
   * An adapter call's registry words (registry batch 6, decision PRG190): the view its turn pinned,
   * or the current one for a call with no turn, so the guard's policy, a reader's instructions and
   * the route's notes on one turn come from one version set; and where the registry cannot be read,
   * the deployed seeds, which every kill sends an artifact back to and which are byte for byte the
   * words each of these calls carried before batch 6 moved them, as a system text reads them where
   * the registry cannot be read (PRG47). The fallback serves no words less reviewed than a kill.
   */
  const adapterPrompts = async (at: PromptsAt) => {
    try {
      return await prompts.forTurn(at.trace?.turnKey, {
        market: at.market,
        population: at.trace?.population,
      });
    } catch {
      return prompts.deployed;
    }
  };
  const internalSubjects = internalSubjectsReader(
    options.readEnv,
    options.production
  );
  const reportProblem =
    options.onObservabilityError ??
    ((line: string) => {
      console.error(line);
    });
  const telemetry = createTelemetryHub({
    now,
    world: () => world(),
    // Every label and span dimension closed where it is written, as the rollups hold it (LA6).
    // The file's plane, and what the running plane adds to it: an attestation the host's derived
    // layer names, a market or model an override brings (AL8, 2026-11-30).
    lists: closedListsFor({
      plane: options.file,
      registry: options.registry,
      running: () => source.latest?.plane,
    }),
    // Only ever asked from a timer or a flush, so `instances` is there by then.
    port: (adapter) => instances.instance("telemetry", adapter),
    onExportError: (adapter, code) => {
      reportProblem(`[telemetry] ${adapter} refused a batch: ${code}`);
    },
    // Our own database is the record, and production always has one.
    discard: options.telemetrySink === undefined,
  });
  const ledger = createLedger({
    writer: options.ledgerWriter,
    telemetry,
    now,
    onError: reportProblem,
  });
  const adapterHosts = new Map<string, string>();
  /**
   * A person's day of spend, as the meter and everything that reserves money read it. A closed-beta
   * tester stands at `internal` with the founders and gets what they get, within a day of their own
   * (the founders' answer (b), CBT4): never above the market's own day, and a cap even where the
   * market sets none. The founders keep the market's ceiling.
   */
  const spendOfSubject = (market: string, subject: string) => {
    const entry =
      source.latest && Object.hasOwn(source.latest.plane.markets, market)
        ? source.latest.plane.markets[market]
        : undefined;
    if (
      entry?.status !== "internal" ||
      internalSubjects().hashes.has(subject)
    ) {
      return entry?.spend;
    }
    // A tester at founder level spends the market's effective day as the founders do, and never
    // stands with them as an operator (CBA12, FD2(b)); a day of their own stays inside it.
    const terms =
      entry.beta.terms !== undefined && Object.hasOwn(entry.beta.terms, subject)
        ? entry.beta.terms[subject]
        : undefined;
    // Where the market names no day, the file's founder-level day bounds both (CBA12).
    const most = entry.spend?.ceilingMicros ?? closedBeta.founderLevelDayMicros;
    const ownDay =
      terms?.dayMicros === undefined
        ? undefined
        : Math.min(terms.dayMicros, most);
    if (terms?.level === "founder") {
      return entry.spend === undefined
        ? testerSpend(undefined, ownDay ?? most)
        : { ...entry.spend, ceilingMicros: ownDay ?? most };
    }
    return testerSpend(entry.spend, ownDay);
  };
  const meter = createMeter({
    now,
    telemetry,
    hostOf: (adapter) => adapterHosts.get(adapter),
    pricing: (adapter) =>
      options.registry.find((definition) => definition.id === adapter)?.pricing,
    write: options.writeCost,
    readSpend: options.readSpend,
    artifactSetOf,
    onError: () => {
      reportProblem("[cost] a cost row could not be written or read");
      telemetry.metric("audit.write_failures", 1, { type: "cost" });
    },
    // A row that can never be written is set aside, and counted as the gap AL9 reads, while the
    // rows behind it are written; the answer it came from never waited on it (CMC4).
    onRefused: (reason) => {
      reportProblem(`[cost] a cost row was refused and set aside: ${reason}`);
      telemetry.metric("audit.write_failures", 1, { type: "cost" });
    },
    spendConfig: (market, subject) => spendOfSubject(market, subject),
  });
  const watches = createCallWatches({
    telemetry,
    meter,
    now,
    cell: () => source.latest?.plane.cell.id,
    artifactSetOf,
  });
  const sends: SendRecorder = createSendRecorder({
    ledger,
    telemetry,
    writeDelivered: options.writeDelivered,
    writeSources: options.writeSources,
    policyVersion: () => source.latest?.version,
    onError: () => {
      reportProblem("[trace] delivery or source rows could not be written");
      telemetry.metric("audit.write_failures", 1, { type: "delivery" });
    },
  });
  const recorder = new DecisionRecorder(
    async (rows) => {
      await options.decisionSink?.(rows);
    },
    options.onRecordError ?? (() => undefined)
  );
  // Every use, as it is made: a row with no trace is written once per change (`compose/gate.ts`),
  // so the count of uses lives here and not on the rows (2026-11-30).
  const countDecisions = (rows: readonly DecisionRow[]) => {
    for (const row of rows) {
      if (row.outcome === "deny") {
        telemetry.metric("policy.deny", 1, {
          market: countedMarket(row.market),
          step: row.reason.split(".")[0],
        });
      }
      if (row.outcome === "exception") {
        telemetry.metric("exception.use", 1, {
          market: countedMarket(row.market),
          id: row.reason,
        });
      }
    }
  };
  const runtime: GateRuntime = {
    source,
    // The runtime gate's provenance check (design 5.3, PRG94): each artifact a registered text
    // came from, live in this composition's registry, or one it measures outside production.
    promptsHold: (text: RegisteredText) =>
      text.sources.every(
        (piece) => prompts.holdsSource(piece) || measured(piece)
      ),
    sessionWordsKnown:
      options.knownSessionWords ?? (() => Promise.resolve(new Set<string>())),
    // Called where it is read: the ledger's key is held to its call (PRG283).
    ledgerKey: options.ledgerKey ?? (() => sessionLedgerKey()),
    prompts: adapterPrompts,
    catalog,
    definitions: definitionsByPort(options.registry),
    recorder,
    production: options.production,
    now,
    envFor,
    fetch: options.fetch ?? fetch,
    helperFetch: options.helperFetch,
    // Left out, connections of this composition's own over HTTP/1.1, which a vendor's socket
    // needs whatever the process's shared ones offer (`egressSocket`).
    openSocket:
      options.openSocket ??
      egressSocket({ production: options.production, traceProxy: undefined }),
    pinnedEgress: options.pinnedEgress,
    conversationActivity: options.conversationActivity,
    recordedOnce: new Set(),
    countDecisions,
    internalSubjects: () => internalSubjects().hashes,
    watches,
    meter,
    ledger,
    telemetry,
    sends,
    telemetrySink: options.telemetrySink,
    vendorItems: options.vendorItems,
    quotaLedger: options.quotaLedger,
    onAccountFailure: oneReportPerCause(options.onAccountFailure, now),
    onAccountAnswered: options.onAccountAnswered,
    onBrowserClosed: options.onBrowserClosed,
    noteHost: (adapter, host) => {
      adapterHosts.set(adapter, host);
    },
  };
  const instances = new AdapterInstances(runtime);
  // One per process, shared by every market's stack: a site's budget is the site's (RS4). Its
  // held-read store counts what it serves and drops on the hub (SXS2-S1-4).
  const research = createResearchShared(now, (name, value, labels) => {
    telemetry.metric(name, value, labels);
  });
  // One per process too: a guard host serves every market's reads (BOD10).
  const screenQueues = guardQueues();
  // And its verdicts on the exact words of a window, kept across reads (CO-3).
  const keptScreenVerdicts = screenVerdicts(now);

  const world = async (): Promise<PolicyWorld> => {
    const effective = await source.effective();
    return {
      plane: effective.plane,
      policyVersion: effective.version,
      catalog,
      now: now(),
      production: options.production,
      envFor,
      signoffs: effective.signoffs,
    };
  };

  return {
    source,
    prompts,
    spendFor: (market, subject) => spendOfSubject(market, subject),
    stackFor: (market, scope) =>
      gatedStack(
        new PortGate(runtime, instances, market, scope),
        research,
        telemetry,
        screenQueues,
        keptScreenVerdicts
      ),
    openMailDoor: async () => {
      const decision = decideMailDoor(await world());
      if (!decision.open) return undefined;
      const port = instances.instance("agent-mail", decision.adapter);
      return {
        adapter: decision.adapter,
        receive: (webhook, ctl) => port.receiveWebhook(webhook, ctl),
        domain: () => port.domain(),
      };
    },
    openMailPushDoor: async () => {
      const decision = decideMailPushDoor(await world(), (adapter) => {
        const port = instances.instance("mail", adapter);
        return port.receivePush !== undefined && port.pushReady?.() === true;
      });
      if (!decision.open) return undefined;
      const port = instances.instance("mail", decision.adapter);
      if (!port.receivePush) return undefined;
      return {
        adapter: decision.adapter,
        receive: async (webhook, ctl) => {
          if (!port.receivePush) {
            throw new PortUnsupportedError(decision.adapter, "push");
          }
          return port.receivePush(webhook, ctl);
        },
      };
    },
    openDoor: async (channel) => {
      const decision = decideDoor(await world(), channel);
      if (!decision.open) return undefined;
      return buildDoor({
        adapter: decision.adapter,
        port: instances.instance("channel", decision.adapter),
        world,
        sends,
        ledger,
      });
    },
    recordPreMarketDecline: (reason) => {
      // Each one someone at the door, so each is its own row; counted as every decision is.
      const declined: DecisionRow = {
        market: noMarket,
        port: "channel",
        adapter: null,
        rule: null,
        policyVersion: source.latest?.version ?? "unknown",
        outcome: "deny",
        reason,
        at: new Date(now()),
      };
      countDecisions([declined]);
      recorder.record([declined]);
      // A code, and nothing about who.
      void ledger.record({
        type: "policy.denied",
        actor: { kind: "system" },
        decision: "deny",
        reasonCode: reason,
        policyVersion: source.latest?.version,
      });
    },
    world,
    internalSubjects,
    flushDecisions: () => recorder.flush(),
    ledger,
    telemetry,
    meter,
    async anchor() {
      const [adapter] = deploymentAdapters(await world(), "anchor");
      return adapter
        ? { adapter, port: instances.instance("anchor", adapter) }
        : undefined;
    },
    async statusMail() {
      const [adapter] = deploymentAdapters(await world(), "agent-mail");
      return adapter
        ? { adapter, port: instances.instance("agent-mail", adapter) }
        : undefined;
    },
    flushObservability: async () => {
      await Promise.all([recorder.flush(), meter.flush(), sends.flush()]);
      await telemetry.flush();
    },
    forgetResearchOf(subject, why = "erasure", only) {
      forgetHeldReads(research, subject, why, only);
    },
  };
}
