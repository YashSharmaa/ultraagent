/**
 * Appointments, a booking vertical of its own (round 2b, builder AP, decisions APT1 to APT12): a
 * doctor, a haircut, a massage, a cleaner or a handyman, at a time that suits, for the person or
 * someone in their care. It sits beside `verticals.ts` and reuses its shapes: the search and the
 * link are a `BookingPort<AppointmentQuery>`, as every other vertical's are, and the whole life of
 * a booking (find a slot, book it after a yes, read it back, move it, cancel it within its policy)
 * is an `AppointmentPartnerPort`, the same lifecycle as round 2's `BookingPartnerPort` with a
 * service, a staff member and a duration on each slot, so it folds into that port at merge.
 *
 * No vendor nouns live here. Each provider is an adapter under `adapters/appointments/<vendor>/`,
 * OFF until the founders sign its agreement and add its key. `appointments` is not yet a `PortId`
 * (integration request AP-1), so `defineAppointmentAdapter` validates each declaration against a
 * stand-in port, as round 2's telephony does, and every other claim is checked.
 *
 * Health bookings carry sensitive data (APT4): a client carries only what the provider's own form
 * requires, a visit reason is one of the provider's own ids and never words, and a health booking
 * carries no free-text note at all.
 */
import type { DataHandlingInput } from "../../control-plane/types";
import type {
  BookingPolicy,
  PartnerAbilities,
  PartnerBookingStatus,
} from "../booking-partner";
import { PortUnsupportedError, defineAdapter } from "../common";
import type { AdapterDefinition, AdapterDeps, Ctl } from "../common";
import type { BookingPort, Money } from "./offers";

/** What kind of appointment, which decides what may be asked and kept (APT4). */
export type AppointmentCategory = "health" | "beauty" | "wellness" | "home";

/** Who it is for. Never a name here: the booking step asks for what the provider needs. */
export interface ForWhom {
  readonly relation: "self" | "child" | "dependant" | "other";
  /** How many people, for a couples' massage or two haircuts. One for nearly everything. */
  readonly count: number;
}

export interface AppointmentQuery {
  readonly category: AppointmentCategory;
  /** What it is, in plain words: "GP", "dentist", "haircut", "deep clean", "flat-pack assembly". */
  readonly service: string;
  /** A named place or person, where they have one in mind. */
  readonly provider?: string | undefined;
  /** The vendor's own id for the place, when another vendor or an earlier search found it. */
  readonly providerId?: string | undefined;
  /** A suburb, a city or an address, in words, for a link. */
  readonly near?: string | undefined;
  readonly point?:
    | { readonly latitude: number; readonly longitude: number }
    | undefined;
  /** Local to the place, YYYY-MM-DDTHH:MM: the earliest and latest start that suit. */
  readonly window: { readonly from: string; readonly to: string };
  readonly forWhom: ForWhom;
  /** ISO 3166 alpha-2, so a link opens the market's own site. */
  readonly regionCode?: string | undefined;
  readonly maxResults: number;
}

/**
 * A market's appointments chain holds links and partners alike (AP-1, MKI1): a partner adapter's
 * port carries its partner face, which the appointment lifecycle drives after a yes, as a
 * restaurant partner's does on `reservations`.
 */
export interface AppointmentsPort extends BookingPort<AppointmentQuery> {
  readonly partner?: AppointmentPartnerPort | undefined;
}

/** A slot search on one provider's own interface. */
export interface AppointmentSlotQuery {
  /** The provider's id for the place, or the place and practitioner together where it pairs them. */
  readonly locationId: string;
  readonly serviceId?: string | undefined;
  readonly staffId?: string | undefined;
  /** Local, YYYY-MM-DDTHH:MM. */
  readonly from: string;
  readonly to: string;
  /** A health provider asks whether they have been seen there before. */
  readonly patientType?: "new" | "existing" | undefined;
}

export interface AppointmentSlot {
  readonly locationId: string;
  readonly serviceId?: string | undefined;
  readonly staffId?: string | undefined;
  /** Local, YYYY-MM-DDTHH:MM, the place's own clock. */
  readonly at: string;
  /** ISO 8601 with the offset, where the provider gives one: what goes back to it to book. */
  readonly startsAt?: string | undefined;
  readonly durationMinutes?: number | undefined;
  readonly price?: Money | undefined;
  /** The provider's token for this slot, where it gives one (a version, a segment list). */
  readonly token?: string | undefined;
  readonly policy: BookingPolicy;
}

export interface AppointmentBooking {
  /** The provider's own record of it, used to read it back, move it and cancel it. */
  readonly bookingId: string;
  /** What the person quotes to the place. Often the same as `bookingId`. */
  readonly confirmationCode: string;
  readonly locationId: string;
  readonly serviceId?: string | undefined;
  readonly staffId?: string | undefined;
  /** Local, YYYY-MM-DDTHH:MM. */
  readonly at: string;
  readonly status: PartnerBookingStatus;
  readonly policy: BookingPolicy;
  /** The provider's version of the record, for a write that must name the one it changes. */
  readonly version?: number | undefined;
  readonly manageLink?: string | undefined;
}

/** A detail of the person's that a provider's booking form may take (APT4). */
export type ClientField =
  | "email"
  | "phone"
  | "bornOn"
  | "sexAtBirth"
  | "address"
  | "insurance";

/** What a provider's own booking form takes: the fields it requires, and those it may take. */
export interface ClientNeeds {
  readonly required: readonly ClientField[];
  /** Sent on a health booking only when the person chose to give it for this booking. */
  readonly optional?: readonly ClientField[] | undefined;
}

/** Only what a provider's own booking form requires, picked by `clientFor` (APT4). */
export interface AppointmentClient {
  readonly givenName: string;
  readonly familyName: string;
  readonly email?: string | undefined;
  readonly phone?: string | undefined;
  /** YYYY-MM-DD, only where a health provider's form requires it. */
  readonly bornOn?: string | undefined;
  /** Only where a health provider's form requires it. */
  readonly sexAtBirth?: "male" | "female" | undefined;
  readonly address?:
    | {
        readonly line1: string;
        readonly city: string;
        readonly region: string;
        readonly postcode: string;
      }
    | undefined;
  readonly insurance?:
    | {
        readonly planId?: string | undefined;
        readonly memberId?: string | undefined;
        readonly selfPay?: boolean | undefined;
      }
    | undefined;
  /** The provider's own customer id, once one exists. */
  readonly providerClientId?: string | undefined;
}

export interface AppointmentBookRequest {
  readonly slot: AppointmentSlot;
  readonly client: AppointmentClient;
  /** A visit reason from the provider's own list, by its id. Never words (APT4). */
  readonly reasonId?: string | undefined;
  /** Not for health (APT4). Their words, untrusted on the other side. */
  readonly note?: string | undefined;
  /** One per approved action, so a retry never books twice. */
  readonly idempotencyKey: string;
}

export interface AppointmentChangeRequest {
  readonly booking: AppointmentBooking;
  readonly to: AppointmentSlot;
  readonly idempotencyKey: string;
}

export interface AppointmentCancelRequest {
  readonly booking: AppointmentBooking;
  readonly idempotencyKey: string;
}

export interface AppointmentPartnerPort {
  /** The adapter id, for the record and the doctor. */
  readonly partner: string;
  /** How the provider names itself, for the receipt and its attribution. */
  readonly supplier: string;
  readonly can: PartnerAbilities;
  /**
   * The client fields its own booking form takes. The lifecycle sends these and nothing else,
   * whatever the person gave (MKV2).
   */
  readonly needs: ClientNeeds;
  availability(
    query: AppointmentSlotQuery,
    ctl: Ctl
  ): Promise<readonly AppointmentSlot[]>;
  book(request: AppointmentBookRequest, ctl: Ctl): Promise<AppointmentBooking>;
  /** Null when the provider has no such booking. */
  lookup(bookingId: string, ctl: Ctl): Promise<AppointmentBooking | null>;
  change(
    request: AppointmentChangeRequest,
    ctl: Ctl
  ): Promise<AppointmentBooking>;
  cancel(
    request: AppointmentCancelRequest,
    ctl: Ctl
  ): Promise<AppointmentBooking>;
}

type AppointmentHandling = Omit<DataHandlingInput, "port"> & {
  readonly port: "appointments";
};

export type AppointmentAdapterDefinition = AdapterDefinition<
  "appointments",
  AppointmentsPort
>;

/** A partner's own interface on the chain: it finds nothing by itself and books only after a yes. */
export function appointmentPartnerSeat(
  partner: AppointmentPartnerPort
): AppointmentsPort {
  return {
    books: false,
    partner,
    search: () =>
      Promise.resolve({ offers: [], partial: true, attributions: [] }),
    book: () =>
      Promise.reject(new PortUnsupportedError(partner.partner, "booking")),
  };
}

/** The declaration is validated at import by `defineAdapter` (AP-1, landed by MKI1). */
export function defineAppointmentAdapter(options: {
  readonly handling: AppointmentHandling;
  readonly requiredEnv?: readonly string[];
  readonly optionalEnv?: readonly string[];
  /** The adapter's folder, where its id is not its folder's name. */
  readonly family?: string;
  readonly create: (deps: AdapterDeps) => AppointmentsPort;
}): AppointmentAdapterDefinition {
  return defineAdapter<"appointments", AppointmentsPort>({
    handling: options.handling,
    requiredEnv: options.requiredEnv,
    optionalEnv: options.optionalEnv,
    family: options.family,
    create: options.create,
  });
}

/** The offset of an IANA zone at an instant, in minutes east of UTC. Pure, by `Intl`. */
function offsetMinutes(instant: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instant));
  const of = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  const wall = Date.UTC(
    of("year"),
    of("month") - 1,
    of("day"),
    of("hour"),
    of("minute"),
    of("second")
  );
  return Math.round((wall - instant) / 60_000);
}

/** A place's wall clock, YYYY-MM-DDTHH:MM, as an instant in UTC (ISO 8601, `Z`). */
export function wallToInstant(local: string, timeZone: string) {
  const asUtc = Date.parse(`${local.slice(0, 16)}:00Z`);
  const first = asUtc - offsetMinutes(asUtc, timeZone) * 60_000;
  const settled = asUtc - offsetMinutes(first, timeZone) * 60_000;
  return new Date(settled).toISOString().replace(".000Z", "Z");
}

/** An instant, as the place's wall clock, YYYY-MM-DDTHH:MM. */
export function instantToWall(iso: string, timeZone: string) {
  const instant = Date.parse(iso);
  return new Date(instant + offsetMinutes(instant, timeZone) * 60_000)
    .toISOString()
    .slice(0, 16);
}

/** An instant, written on the place's own clock with its offset: 2026-12-02T10:00:00-05:00. */
export function instantAtPlace(iso: string, timeZone: string) {
  const instant = Date.parse(iso);
  const offset = offsetMinutes(instant, timeZone);
  const sign = offset < 0 ? "-" : "+";
  const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0");
  const minutes = String(Math.abs(offset) % 60).padStart(2, "0");
  return `${new Date(instant + offset * 60_000).toISOString().slice(0, 19)}${sign}${hours}:${minutes}`;
}
