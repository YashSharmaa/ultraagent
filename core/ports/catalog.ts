import type { WeatherPort } from "./weather";
import type { AgentPeersPort } from "./agent-peers";
import type { SmsCodePort } from "./sms-code";
import type { AppCatalogPort, AppRelayPort } from "./apps";
import type { GifsPort } from "./gifs";
import type { SoundPort } from "./sound";
import type { PortId } from "../control-plane/types";
import type { AgeAssurancePort } from "./age";
import type { AgentMailPort } from "./agent-mail";
import type { AnchorPort } from "./anchor";
import type { BlobPort } from "./blob";
import type { BrowserPort } from "./browser";
import type { CallAgentPort } from "./call-agent";
import type { CalendarPort } from "./calendar";
import type { ChannelPort } from "./channel";
import type { AdapterDefinition, AdapterDeps } from "./common";
import type { ComputePort } from "./compute";
import type { ContactsPort } from "./contacts";
import type { ContentScreenPort } from "./content-screen";
import type { PayoutsPort } from "./payouts";
import type { CrmPort } from "./crm";
import type { MarketingPort } from "./marketing";
import type { DocumentPort } from "./document";
import type { FilesPort } from "./files";
import type { ImagePort } from "./image";
import type { ConnectorPort } from "./connector";
import type { LlmPort } from "./llm";
import type { MailPort } from "./mail";
import type { MandatePaymentsPort } from "./mandate-payments";
import type { MediaPort } from "./media";
import type { MemorySearchModels } from "./memory-search";
import type { NotesPort } from "./notes";
import type { OcrPort } from "./ocr";
import type { PageReadPort } from "./page-read";
import type { PaymentsPort } from "./payments";
import type {
  FlightsPort,
  PlacesPort,
  ReservationsPort,
  RidesPort,
  StaysPort,
  TicketsPort,
} from "./booking/verticals";
import type { AppointmentsPort } from "./booking/appointments";
import type { GroceryPort } from "./booking/groceries";
import type { OnDemandPort } from "./booking/on-demand";
import type { RidePort } from "./booking/rides";
import type { ParcelsPort } from "./parcels";
import type { SearchPort } from "./search";
import type { StoreOrdersPort } from "./store-orders";
import type { SocialPort } from "./social";
import type { TasksPort } from "./tasks";
import type { TeamChatPort } from "./team-chat";
import type { TelephonyPort } from "./telephony";
import type { TelemetryPort } from "./telemetry";
import type { VideoLinkPort } from "./video-links";
import type { VoicePort } from "./voice";
import type {
  CodeHostPort,
  IssueTrackerPort,
  MeetingNotesPort,
} from "./work-apps";

/** Which interface each port id stands for. */
export interface PortMap {
  readonly llm: LlmPort;
  readonly channel: ChannelPort;
  readonly voice: VoicePort;
  readonly search: SearchPort;
  readonly "page-read": PageReadPort;
  readonly browser: BrowserPort;
  readonly mail: MailPort;
  readonly calendar: CalendarPort;
  readonly contacts: ContactsPort;
  readonly connector: ConnectorPort;
  readonly "team-chat": TeamChatPort;
  readonly notes: NotesPort;
  readonly crm: CrmPort;
  // HubSpot's marketing side on the same sign-in as its CRM (B2B round, B2HSM1).
  readonly marketing: MarketingPort;
  readonly social: SocialPort;
  readonly files: FilesPort;
  readonly tasks: TasksPort;
  readonly "meeting-notes": MeetingNotesPort;
  readonly payouts: PayoutsPort;
  readonly issues: IssueTrackerPort;
  readonly "code-host": CodeHostPort;
  readonly "video-links": VideoLinkPort;
  readonly payments: PaymentsPort;
  readonly media: MediaPort;
  readonly blob: BlobPort;
  readonly telemetry: TelemetryPort;
  readonly anchor: AnchorPort;
  readonly age: AgeAssurancePort;
  readonly document: DocumentPort;
  readonly image: ImagePort;
  readonly flights: FlightsPort;
  readonly stays: StaysPort;
  readonly reservations: ReservationsPort;
  readonly places: PlacesPort;
  readonly weather: WeatherPort;
  readonly gifs: GifsPort;
  readonly sound: SoundPort;
  readonly rides: RidesPort;
  readonly tickets: TicketsPort;
  readonly "agent-mail": AgentMailPort;
  readonly compute: ComputePort;
  readonly telephony: TelephonyPort;
  readonly "call-agent": CallAgentPort;
  readonly "mandate-payments": MandatePaymentsPort;
  readonly "content-screen": ContentScreenPort;
  readonly "memory-search": MemorySearchModels;
  readonly ocr: OcrPort;
  // Round 2b (MKI1).
  readonly food: OnDemandPort;
  readonly groceries: GroceryPort;
  readonly "ride-orders": RidePort;
  readonly appointments: AppointmentsPort;
  readonly parcels: ParcelsPort;
  readonly "store-orders": StoreOrdersPort;
  // A person's other apps through a connection service's catalogue (apps plan 3.1, CMB3), and the
  // relay our own Outlook adapters' requests take on an account it holds (OLK3), which only
  // `compose/gated-ports/connectors.ts` reaches: `stack.apps` is the catalogue alone.
  readonly apps: AppCatalogPort & AppRelayPort;
  // Other agents over A2A (P4, P5).
  readonly "agent-peers": AgentPeersPort;
  // The sign-up page's code by text message (SMS2).
  readonly "sms-code": SmsCodePort;
}

/**
 * A port's adapter. `TDeps` is what it is built from: `AdapterDepsWithPrompts` for one whose calls
 * send the registry's words (PRG203), which still stands among any adapter's.
 */
export type AdapterFor<
  TPortId extends PortId,
  TDeps extends AdapterDeps = AdapterDeps,
> = AdapterDefinition<TPortId, PortMap[TPortId], TDeps>;

export type AnyAdapterDefinition = { [K in PortId]: AdapterFor<K> }[PortId];
