/**
 * What a read done ahead at triage asks, for each kind, made from the person's own message by code,
 * never by a model (the speed design's first round, step S2, candidate (b); decision SXS2-S2-2):
 *
 * - a public lookup: their own words, only where `plainSearchQuery` passes them (one plain question
 *   with nothing of theirs in it), as the plain-search lookup asks them;
 * - the weather: the city of their own zone, with their country, as the weather tool and the lookup
 *   ask it, only where their words carry nothing that may name a place and the zone is one city's
 *   (`weatherPlaceOf`, EVA11). Never a place read from their words, and never put in the turn's
 *   note: a zone's city stands in for a place their words may name, or one said before ("and
 *   tomorrow?"), so only the weather tool's own call, with the place the model read, takes it
 *   (decision SXS2-S2-10);
 * - a day of their calendar, and their free and busy times: the day they name (today or tomorrow),
 *   else today, on their own clock, as the calendar tool's defaults would ask it.
 *
 * Each request is built by the same builder its own call uses (`plainSearchRequest`,
 * `forecastRequest`), so the read ahead and the person's own call ask the very same thing and the
 * call takes what was read. Words passed on, or anything not theirs, give no read (fail closed). Pure.
 */
import type { CalendarPort } from "../../ports/calendar";
import type { SearchQuery } from "../../ports/search";
import type { WeatherQuery } from "../../ports/weather";
import { dayStartOf } from "../../proactive/decide";
import { isForwardedBody, ownWordsOfBody } from "../../turn/inbound-body";
import {
  forecastRequest,
  plainSearchQuery,
  plainSearchRequest,
  weatherPlaceOf,
} from "../../turn/lookup";
import type { SpeculationKind } from "./kinds";

const dayMs = 24 * 60 * 60_000;

/** The calendar tool's own defaults for a list of events (`agent/tools/calendar.ts`). */
const calendarDefaults = { calendarId: "primary", maxResults: 20 } as const;

type ListRange = Omit<Parameters<CalendarPort["listEvents"]>[0], "access">;
type FreeBusyRequest = Omit<Parameters<CalendarPort["freeBusy"]>[0], "access">;

/** One kind's request, as its own call would make it, less any token. */
export type FirstReadArguments =
  | { readonly kind: "public_lookup"; readonly query: SearchQuery }
  | { readonly kind: "weather"; readonly query: WeatherQuery }
  | { readonly kind: "calendar_day"; readonly range: ListRange }
  | { readonly kind: "calendar_free"; readonly request: FreeBusyRequest };

/** The message the read is for, and what the caller knows of where they are. */
export interface FirstReadMessage {
  /** The stored body of their one message, notes and any quote included. */
  readonly body: string;
  readonly attachments: readonly unknown[];
  /** Their zone, IANA, where known. */
  readonly zone?: string | undefined;
  /** Their own country as their chat holds it, for the forecast's place. */
  readonly country?: string | null | undefined;
  /** Their market's one country, for a search (`searchCountryOf`). */
  readonly searchCountry?: string | undefined;
  readonly now: number;
}

/** "tomorrow" named anywhere in their words, else today. */
const namesTomorrow = /\btomorrow\b|\bkal\b/iu;

/** Their day on their own clock, start and end, as the calendar asks for it. */
function dayOf(message: FirstReadMessage, words: string) {
  if (message.zone === undefined) return undefined;
  const today = dayStartOf({
    timezone: message.zone,
    country: undefined,
    now: message.now,
  });
  const start = namesTomorrow.test(words) ? today + dayMs : today;
  return {
    timeMin: new Date(start).toISOString(),
    timeMax: new Date(start + dayMs).toISOString(),
  };
}

export function firstReadArguments(
  kind: SpeculationKind,
  message: FirstReadMessage
): FirstReadArguments | undefined {
  // Words passed on can claim anything, and a quote or a note in the message is not theirs.
  if (isForwardedBody(message.body)) return undefined;
  const words = ownWordsOfBody(message.body).trim();
  if (words === "" || words !== message.body.trim()) return undefined;
  switch (kind) {
    case "public_lookup": {
      const query = plainSearchQuery([
        { body: message.body, attachments: message.attachments },
      ]);
      return query === undefined
        ? undefined
        : {
            kind,
            query: plainSearchRequest(query, {
              now: message.now,
              zone: message.zone,
              country: message.searchCountry,
            }),
          };
    }
    case "weather": {
      if (message.attachments.length > 0) return undefined;
      const place = weatherPlaceOf(words, message.zone);
      return place === undefined
        ? undefined
        : { kind, query: forecastRequest(place, message.country) };
    }
    case "calendar_day": {
      const day = dayOf(message, words);
      return day === undefined
        ? undefined
        : { kind, range: { ...calendarDefaults, ...day } };
    }
    case "calendar_free": {
      const day = dayOf(message, words);
      return day === undefined || message.zone === undefined
        ? undefined
        : {
            kind,
            request: {
              calendars: [calendarDefaults.calendarId],
              ...day,
              timeZone: message.zone,
            },
          };
    }
    default: {
      // Every kind has its request above: one added to the list does not compile until it does.
      const unbuilt: never = kind;
      return unbuilt;
    }
  }
}
