/**
 * The trip copilot (wave 9, 9C; decisions TR1 onwards, bets F5 and D5). A trip is one thing we
 * carry for a person, with its own #n: the flights a ticket of theirs names, each leg read off the
 * ticket and kept only where the ticket says it word for word (TR2), pinned at the top of their chat
 * as one itinerary that changes in place (TR3), with check-in when it opens (TR4), the leg's status
 * page watched on the day, faster than hourly only with their yes (TR5), a card of other flights
 * when a delay is long or a flight is cancelled, booking nothing without a yes (TR6), a leave-by time
 * from where they are (TR7), their receipts kept as the trip's expenses and made into a workbook by a
 * code job (TR8), and the itinerary pinned in a group of theirs only when they say so (TR9).
 *
 * What a trip holds is facts and codes: airports, flight numbers, times as the ticket wrote them, a
 * booking reference. Never a passenger's name, a fare, a seat or anything else a ticket carries.
 * Pure.
 */
import { z } from "zod";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;

export const tripLimits = {
  /** Flights a trip holds, at most. */
  legs: 6,
  /** Trips open at once, a person. */
  open: 8,
  /** Check-in opens this long before a flight leaves, where the airline's own window is not known. */
  checkInHours: 24,
  /** Status reads start this long before a leg leaves. */
  watchFromMs: 6 * hourMs,
  /** And stop this long after it was due to leave, or as soon as it has left. */
  watchUntilMs: 3 * hourMs,
  /** Hourly by default, faster only with their yes, never under 15 minutes (as a monitor, MN2). */
  everyMinutes: 60,
  fasterMinutes: 15,
  minEveryMinutes: 15,
  maxEveryMinutes: 1440,
  /** They are asked whether to watch faster this long before the leg leaves, once. */
  askFasterMs: 6 * hourMs,
  /** A delay this long is said. */
  tellDelayMinutes: 15,
  /** A delay already said is said again when it moves this much. */
  tellChangeMinutes: 15,
  /** A delay this long, or a cancellation, brings a card of other flights that day. */
  cardDelayMinutes: 120,
  /** The least time to change planes that is safe, where nothing better is known. */
  connectionMinutes: 60,
  /** Reads that fail in a row before the status watch stops and says so once (MN6). */
  failuresToStop: 6,
  /** A trip is over this long after its last flight lands. */
  endsAfterMs: 6 * hourMs,
  /** A receipt is the trip's from the day before it to two days after its last flight. */
  receiptDaysBefore: 1,
  receiptDaysAfter: 2,
  /** Receipts a trip keeps, at most. */
  expenses: 60,
  /** Other flights on the card, at most. */
  options: 3,
} as const;

/**
 * `offered`: found in their mail and offered once, not yet theirs. `active`: carried. `paused`:
 * they paused it, so nothing is said and nothing is read. `done`: over. `cancelled`: they stopped
 * it, or it was never taken up.
 */
export const tripStatuses = [
  "offered",
  "active",
  "paused",
  "done",
  "cancelled",
] as const;
export type TripStatus = (typeof tripStatuses)[number];

/** Where a trip came from: a forward in chat, a file they sent, or their own mail (WT8). */
export const tripSources = ["forward", "file", "mail"] as const;
export type TripSource = (typeof tripSources)[number];

const wallClock = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u;

/** One flight, as the ticket gives it. Times are the airport's own wall clock, as printed. */
export const tripLegSchema = z.strictObject({
  /** The airline's two-character code: "QF", "6E", "AI". */
  carrier: z
    .string()
    .regex(/^[A-Z0-9]{2}$/u)
    .refine((code) => /[A-Z]/u.test(code)),
  /** The flight's number, without leading zeros: "1", "2134". */
  number: z.string().regex(/^[1-9]\d{0,3}[A-Z]?$/u),
  /** IATA airport codes. */
  from: z.string().regex(/^[A-Z]{3}$/u),
  to: z.string().regex(/^[A-Z]{3}$/u),
  /** When it leaves, on the clock where it leaves: "2026-11-12T09:15". */
  departs: z.string().regex(wallClock),
  /** When it lands, on the clock where it lands, where the ticket says. */
  arrives: z.string().regex(wallClock).optional(),
  /** The terminal it leaves from, as written: "T1", "Terminal 2". */
  terminal: z.string().trim().min(1).max(16).optional(),
  /**
   * The page read for its status on the day (TR5): one they gave us, or the airline's own from
   * config where we know it. Never one a ticket or a mail named.
   */
  statusPage: z.url().max(500).optional(),
});
export type TripLeg = z.infer<typeof tripLegSchema>;

export const tripLegsSchema = z
  .array(tripLegSchema)
  .min(1)
  .max(tripLimits.legs);

/** What a status page says of a flight, by code, in a closed list. */
const flightStates = [
  "scheduled",
  "on_time",
  "delayed",
  "boarding",
  "departed",
  "landed",
  "diverted",
  "cancelled",
] as const;
export type FlightState = (typeof flightStates)[number];

const clockSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);

/** The last status read of one leg, with the page and the time it was read, so a line can cite it. */
const legStatusSchema = z.strictObject({
  state: z.enum(flightStates),
  /** When it is now expected to leave, on the clock where it leaves, as the page said. */
  departs: clockSchema.optional(),
  delayMinutes: z.number().int().min(0).max(2880).optional(),
  gate: z.string().trim().min(1).max(12).optional(),
  terminal: z.string().trim().min(1).max(16).optional(),
  /** Epoch ms of the read. */
  readAt: z.number().int(),
  /** The site it was read on, by its name: "qantas.com". */
  site: z.string().min(1).max(80),
});
export type LegStatus = z.infer<typeof legStatusSchema>;

/** What was said about one leg, so the same thing is never said twice. */
const legToldSchema = z.strictObject({
  delayMinutes: z.number().int().min(0).max(2880).optional(),
  cancelled: z.boolean().optional(),
  diverted: z.boolean().optional(),
  gate: z.string().max(12).optional(),
  /** The card of other flights went. */
  card: z.boolean().optional(),
  /** A connection was said to be at risk. */
  connection: z.boolean().optional(),
});
export type LegTold = z.infer<typeof legToldSchema>;

/** Indexes of legs, for what is said once a leg. */
const legIndexes = z
  .array(z.number().int().min(0).max(tripLimits.legs))
  .max(12);

/** Everything a trip remembers having said or read. Read back through this on every read. */
export const tripStateSchema = z.strictObject({
  checkInSaid: legIndexes.default([]),
  fasterAsked: legIndexes.default([]),
  pageAsked: legIndexes.default([]),
  leaveBySaid: legIndexes.default([]),
  status: z.record(z.string(), legStatusSchema).default({}),
  told: z.record(z.string(), legToldSchema).default({}),
  /** When each leg's page was last tried, read or not, so reads keep to their interval (MN2). */
  triedAt: z.record(z.string(), z.number().int()).default({}),
  /** Status reads that failed in a row. */
  failures: z.number().int().min(0).max(100).default(0),
  /** The status watch stopped after its reads kept failing, and they were told. */
  watchStopped: z.boolean().default(false),
  /** The end was said, with what its expenses came to. */
  endSaid: z.boolean().default(false),
  /** When a trip found in their mail was offered to them. */
  offeredAt: z.number().int().optional(),
  /**
   * The flights as an earlier ticket for the same booking had them, newest last, kept when a retimed
   * ticket moved them (ON-RECOGNITION, decision FC11): what it was, so the same old ticket sent
   * again changes nothing back.
   */
  retimedFrom: z.array(tripLegsSchema).max(3).default([]),
  /**
   * What an errand about this trip settled (er-r56, plan round 5's trip day): the one line of our
   * own words its close said, and when, so the day's line repeats it. Written only by that close,
   * newest last; a forget that names its words takes it.
   */
  answers: z
    .array(
      z.strictObject({
        said: z.string().min(1).max(200),
        at: z.number().int(),
      })
    )
    .max(3)
    .default([]),
});
export type TripState = z.infer<typeof tripStateSchema>;

/**
 * A trip's state as stored, read back through its schema: a state that cannot be read starts again
 * empty, rather than stopping the trip.
 */
export function tripStateOf(
  stored: Partial<TripState> | null | undefined
): TripState {
  const parsed = tripStateSchema.safeParse(stored ?? {});
  return parsed.success ? parsed.data : tripStateSchema.parse({});
}

/** A trip as the copilot reads it: its row's facts, without what only the database needs. */
export interface TripView {
  readonly id: string;
  readonly status: TripStatus;
  readonly title: string;
  readonly reference?: string | undefined;
  /** The airline as the ticket names it: "Qantas". */
  readonly airline?: string | undefined;
  readonly legs: readonly TripLeg[];
  readonly everyMinutes: number;
  readonly fasterAgreed: boolean;
  readonly state: TripState;
}

/** "QF1": a leg's flight, as people write it. */
export function flightOf(leg: Pick<TripLeg, "carrier" | "number">) {
  return `${leg.carrier}${leg.number}`;
}

/** Whether the trip is still something we carry. */
export function tripIsOpen(status: TripStatus) {
  return status === "offered" || status === "active" || status === "paused";
}
