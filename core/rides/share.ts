/**
 * Sharing a ride's status with someone, only when the person asks (round 2b, builder RD,
 * decision RDE7): "let Sam know when I'm on my way". It sends what a contact needs to know the
 * person is safe and nothing more: their first name, the app, the driver's first name, the car
 * and plate, the time left, and the provider's own share link where it has one. Never the
 * pick-up code (that is the rider's), the fare, or an address unless they said so. A few
 * messages, at the stages that matter, and it ends by itself when the ride does.
 *
 * Sending goes through the channel tools like any message to a third party, with its own yes
 * (integration request RD-5); this decides only what is said and when.
 */
import type { RideStage, RideStatus } from "../ports/booking/rides";

/** The stages a contact hears about, once each. */
const milestones: ReadonlySet<RideStage> = new Set([
  "driver_assigned",
  "driver_en_route",
  "started",
  "completed",
  "cancelled",
  "no_driver",
]);

const ends: ReadonlySet<RideStage> = new Set([
  "completed",
  "cancelled",
  "no_driver",
]);

export interface TripShare {
  /** The ride's order record id. */
  readonly orderRecordId: string;
  /** A keyed reference to the contact, never a number or a name. */
  readonly contactRef: string;
  /** What the person calls themselves to that contact: "Yash". */
  readonly riderName: string;
  /** Only when the person said so: the place they're going, in their own words. */
  readonly destination?: string | undefined;
  /** Stages already told, so each is told once. */
  readonly told: readonly RideStage[];
  readonly ended: boolean;
}

export type ShareStart =
  | { readonly ok: true; readonly share: TripShare }
  | {
      readonly ok: false;
      readonly reason: "not_asked" | "ride_over" | "no_contact";
    };

/**
 * Starts sharing, only on the person's own request for this ride and this contact. A ride that
 * is over is not shared.
 */
export function startTripShare(input: {
  readonly orderRecordId: string;
  readonly askedByPerson: boolean;
  readonly contactRef: string;
  readonly riderName: string;
  readonly destination?: string | undefined;
  readonly stage: RideStage;
}): ShareStart {
  if (!input.askedByPerson) return { ok: false, reason: "not_asked" };
  if (!input.contactRef.trim()) return { ok: false, reason: "no_contact" };
  if (ends.has(input.stage)) return { ok: false, reason: "ride_over" };
  return {
    ok: true,
    share: {
      orderRecordId: input.orderRecordId,
      contactRef: input.contactRef,
      riderName: input.riderName.trim().split(/\s+/u)[0] ?? "",
      destination: input.destination,
      told: [],
      ended: false,
    },
  };
}

/** What the contact is told at this stage. */
export function tripShareMessage(
  share: TripShare,
  status: RideStatus,
  supplier: string
): string {
  const rider = share.riderName || "Your contact";
  const driver = status.driver?.name;
  const car = [status.driver?.vehicle, status.driver?.plate]
    .filter(Boolean)
    .join(", ");
  const eta =
    status.etaMinutes === undefined
      ? ""
      : `, about ${String(status.etaMinutes)} min`;
  const to = share.destination ? ` to ${share.destination}` : "";
  const follow = status.shareLink
    ? ` Follow the trip: ${status.shareLink}`
    : "";
  const { stage } = status;
  if (stage === "driver_assigned" || stage === "driver_en_route") {
    return `${rider} booked a ${supplier} ride${to}. Driver ${driver ?? "assigned"}${car ? `, ${car}` : ""}.${follow}`;
  }
  if (stage === "started") {
    return `${rider} is in the ${supplier} ride${to}${eta}${driver ? ` with ${driver}` : ""}${car ? ` (${car})` : ""}.${follow}`;
  }
  if (stage === "completed") return `${rider} has arrived${to}.`;
  if (stage === "cancelled" || stage === "no_driver") {
    return `${rider}'s ${supplier} ride was cancelled. I'll stop the updates.`;
  }
  return `${rider}'s ${supplier} ride: driver ${driver ?? "on the way"}.`;
}

/** The share after a reading, and what the contact is told, if anything. */
export interface ShareStep {
  readonly share: TripShare;
  readonly message: string | null;
}

/**
 * The next message for the contact, if this stage is one they hear about and have not heard. The
 * share ends at the ride's end, and an ended share says nothing more.
 */
export function shareUpdate(
  share: TripShare,
  status: RideStatus,
  supplier: string
): ShareStep {
  if (share.ended) return { share, message: null };
  const stage = status.stage;
  const toldAssigned =
    share.told.includes("driver_assigned") ||
    share.told.includes("driver_en_route");
  const repeat =
    share.told.includes(stage) ||
    ((stage === "driver_assigned" || stage === "driver_en_route") &&
      toldAssigned);
  if (!milestones.has(stage) || repeat) {
    return {
      share: ends.has(stage) ? { ...share, ended: true } : share,
      message: null,
    };
  }
  return {
    share: { ...share, told: [...share.told, stage], ended: ends.has(stage) },
    message: tripShareMessage(share, status, supplier),
  };
}

/** The person can stop it at any time; it also stops itself at the end. */
export function stopTripShare(share: TripShare): TripShare {
  return { ...share, ended: true };
}
