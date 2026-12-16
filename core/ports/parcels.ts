/**
 * Where a parcel is, read from the courier that carries it (round 2b, builder PU, decision PUX2).
 * A purchase follow-up asks this port, and only with a tracking number taken from the person's own
 * order mail or their own words: never their name, address, email or phone. Each courier is an
 * adapter under `adapters/parcels/<courier>/`, OFF until the founders add its key; an aggregator
 * (one key, many couriers) stands behind the couriers' own APIs; a link to the courier's own
 * tracking page is the last route and always there.
 *
 * `parcels` and `store-orders` are `PortId`s (PU-1, landed by the integrate stage, decision MKI1),
 * so a definition here is an ordinary `defineAdapter` one, in its own market chain.
 */
import type { DataHandlingInput, PortId } from "../control-plane/types";
import { defineAdapter } from "./common";
import type { AdapterDefinition, AdapterDeps, Ctl } from "./common";

/** Every courier a follow-up knows by name, in the three launch markets. */
export const courierIds = [
  "usps",
  "ups",
  "fedex",
  "dhl",
  "auspost",
  "delhivery",
  "bluedart",
] as const;
export type CourierId = (typeof courierIds)[number];

/**
 * Where a parcel stands, in our words. A courier's own status maps onto one of these, and one we
 * cannot map is `unknown`, never a guess (the founders' rule: fail closed).
 */
export const parcelStages = [
  "label_created",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "exception",
  "returned_to_sender",
  "unknown",
] as const;
export type ParcelStage = (typeof parcelStages)[number];

export interface ParcelEvent {
  /** ISO 8601, as the courier gave it. */
  readonly at?: string | undefined;
  readonly stage: ParcelStage;
  /** A city or a facility, as the courier names it. Untrusted. */
  readonly where?: string | undefined;
  /** The courier's own words for the event, briefly. Untrusted. */
  readonly says: string;
}

export interface ParcelQuery {
  readonly carrier: CourierId;
  /** Exactly as printed on the order mail, spaces taken out. */
  readonly trackingNumber: string;
}

/** One reading, with where it came from: the proof a delivery update is built on. */
export interface ParcelReading {
  readonly carrier: CourierId;
  readonly trackingNumber: string;
  readonly stage: ParcelStage;
  /** Newest first, at most 10. */
  readonly events: readonly ParcelEvent[];
  /** ISO 8601 date or datetime, the courier's own estimate. */
  readonly estimatedDelivery?: string | undefined;
  readonly deliveredAt?: string | undefined;
  /** Which adapter read it. */
  readonly source: string;
  /** The courier's own tracking page for this parcel, for the person to open. */
  readonly link?: string | undefined;
}

export interface ParcelsPort {
  /** The couriers this adapter can read. */
  readonly carriers: readonly CourierId[];
  /** Whether it reads from the courier (`api`) or only hands a link (`link`). */
  readonly reads: "api" | "link";
  track(query: ParcelQuery, ctl: Ctl): Promise<ParcelReading>;
}

/** A definition on one of round 2b's ports: `defineAdapter`, named by its port (MKI1). */
export type OffChainAdapterDefinition<
  TPortId extends PortId,
  TPort,
> = AdapterDefinition<TPortId, TPort>;

/** Validated at import by `defineAdapter`: a declaration that does not parse fails loud. */
export function defineOffChainAdapter<TPortId extends PortId, TPort>(options: {
  readonly port: TPortId;
  readonly handling: Omit<DataHandlingInput, "port"> & {
    readonly port: TPortId;
  };
  readonly requiredEnv: readonly string[];
  readonly optionalEnv?: readonly string[];
  readonly devOnly?: boolean;
  /** The adapter's folder, where its id is not its folder's name. */
  readonly family?: string;
  readonly create: (deps: AdapterDeps) => TPort;
}): AdapterDefinition<TPortId, TPort> {
  return defineAdapter<TPortId, TPort>({
    handling: options.handling,
    requiredEnv: options.requiredEnv,
    optionalEnv: options.optionalEnv,
    devOnly: options.devOnly,
    family: options.family,
    create: options.create,
  });
}

export type ParcelsAdapterDefinition = OffChainAdapterDefinition<
  "parcels",
  ParcelsPort
>;

export function defineParcelsAdapter(
  options: Omit<
    Parameters<typeof defineOffChainAdapter<"parcels", ParcelsPort>>[0],
    "port"
  >
): ParcelsAdapterDefinition {
  return defineOffChainAdapter({ ...options, port: "parcels" });
}

/** The newest ten, newest first, whatever order a courier sends them in. */
export function newestFirst(events: readonly ParcelEvent[]) {
  return events
    .map((event, index) => ({ event, index }))
    .toSorted((a, b) => {
      const at = Date.parse(b.event.at ?? "") - Date.parse(a.event.at ?? "");
      return Number.isNaN(at) ? a.index - b.index : at;
    })
    .map(({ event }) => event)
    .slice(0, 10);
}

/** The stage a reading stands at: its newest event's, or unknown with none. */
export function stageOf(events: readonly ParcelEvent[]): ParcelStage {
  return events[0]?.stage ?? "unknown";
}
