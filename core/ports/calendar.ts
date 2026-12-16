import type { Ctl } from "./common";
import type { ConnectorAccess } from "./connector";

/** Their own answer to an invitation. Left out where the calendar says nothing, as on an event they made alone. */
export type CalendarSelfResponse =
  | "accepted"
  | "tentative"
  | "declined"
  | "unanswered";

/**
 * What kind of entry it is, as the calendar says: an ordinary event, or one of the entries that
 * are not something they took part in (a focus block, an out-of-office, where they work today, an
 * entry made from a booking in their mail) or a birthday. Decision EQ41.
 */
export const calendarEventKinds = [
  "event",
  "focus",
  "out_of_office",
  "working_location",
  "from_mail",
  "birthday",
] as const;
export type CalendarEventKind = (typeof calendarEventKinds)[number];

export interface CalendarEvent {
  readonly id: string;
  readonly summary: string;
  /** An RFC 3339 time, or a date for an all-day event. */
  readonly start: string;
  readonly end: string;
  readonly location: string | undefined;
  /** Words whoever made the event wrote. */
  readonly description: string | undefined;
  readonly attendees: readonly string[];
  readonly organizer: string | undefined;
  readonly status: string | undefined;
  /** Its video call's link, a Meet or a Teams one, where it has one (GAP-86). */
  readonly videoLink?: string | undefined;
  /** Their own answer to it, where they were invited (EQ41). */
  readonly selfResponse?: CalendarSelfResponse | undefined;
  /** They made it themselves. Undefined where the calendar does not say. */
  readonly organizerIsSelf?: boolean | undefined;
  /** One of a series, such as a weekly standup. */
  readonly recurring?: boolean | undefined;
  /** What kind of entry it is. Undefined reads as an ordinary event. */
  readonly kind?: CalendarEventKind | undefined;
  /** They marked it private or confidential (or Outlook's personal), so nobody else reads its details. */
  readonly isPrivate?: boolean | undefined;
  /** The zone the event itself is set in, as IANA names it, where the calendar says. */
  readonly timeZone?: string | undefined;
  /** The event's own page at the calendar, for "Open event" in a reply (SXS2-C2-6). */
  readonly link?: string | undefined;
  /**
   * The calendar's own word that `attendees` is every guest (nx-figures, OWN217): Google's
   * `attendeesOmitted` unset, guests who may see one another, and an address for each, so a count
   * of them is all of them. Undefined where the calendar does not say, and then nothing reads the
   * guests as all.
   */
  readonly attendeesWhole?: boolean | undefined;
}

/**
 * A calendar's events as one read hands them over (nx-figures, OWN217): `more`, the calendar's own
 * word on whether more events in the range followed this page, true where it gave a next page and
 * false where it gave none. Absent, it did not say, and nothing reads the events as all.
 */
export type CalendarEventsListed = readonly CalendarEvent[] & {
  readonly more?: boolean | undefined;
};

export interface CalendarEventInput {
  readonly summary: string;
  readonly start: string;
  readonly end: string;
  readonly timeZone?: string | undefined;
  readonly location?: string | undefined;
  readonly description?: string | undefined;
  readonly attendees: readonly string[];
  /**
   * Give it a video call: Google Meet on Google, Teams on Outlook, made by the calendar itself
   * with no new scope (7G). Only on a new event.
   */
  readonly videoLink?: boolean | undefined;
}

export interface CalendarBusy {
  readonly calendar: string;
  readonly busy: readonly { readonly start: string; readonly end: string }[];
}

/** Their own calendar, read on demand. Writes are gated before they reach here. */
export interface CalendarPort {
  listEvents(
    range: {
      readonly access: ConnectorAccess;
      readonly calendarId: string;
      readonly timeMin: string;
      readonly timeMax: string;
      readonly maxResults: number;
    },
    ctl: Ctl
  ): Promise<CalendarEventsListed>;
  freeBusy(
    request: {
      readonly access: ConnectorAccess;
      readonly calendars: readonly string[];
      readonly timeMin: string;
      readonly timeMax: string;
      readonly timeZone: string;
    },
    ctl: Ctl
  ): Promise<readonly CalendarBusy[]>;
  createEvent(
    request: {
      readonly access: ConnectorAccess;
      readonly calendarId: string;
      readonly event: CalendarEventInput;
      /** Stable per approved call, so a retry makes one event and not two. */
      readonly idempotencyId: string;
    },
    ctl: Ctl
  ): Promise<CalendarEvent>;
  /**
   * A change sends only what it names. Its `attendees` are guests to add: each adapter reads the
   * event's guests first and keeps every one, so a change never takes anyone off (cold audit 74).
   */
  updateEvent(
    request: {
      readonly access: ConnectorAccess;
      readonly calendarId: string;
      readonly eventId: string;
      readonly changes: Partial<CalendarEventInput>;
    },
    ctl: Ctl
  ): Promise<CalendarEvent>;
  /** An event already gone counts as deleted. */
  deleteEvent(
    request: {
      readonly access: ConnectorAccess;
      readonly calendarId: string;
      readonly eventId: string;
    },
    ctl: Ctl
  ): Promise<void>;
}

/**
 * The guests a change adds to those already on an event: each address once, and none already there,
 * compared without regard to case. Nobody already on it is ever left out by a change.
 */
export function addedGuests(
  current: readonly string[],
  asked: readonly string[]
): readonly string[] {
  const seen = new Set(current.map((address) => address.toLowerCase()));
  const added: string[] = [];
  for (const address of asked) {
    const key = address.trim().toLowerCase();
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    added.push(address.trim());
  }
  return added;
}
