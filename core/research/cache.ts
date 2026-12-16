/**
 * A short-lived cache for what research reads (wave 3c plan, N3): a search and a page read, each
 * keyed on every parameter that changes the request, so a "past day" search never answers a "past
 * week" one and a page read with a byte cap never answers one without. Only what came back whole
 * is kept, for minutes, in this process's memory and never on disk, and a key always carries the
 * person it was read for, so one person's searches never answer another's (a query says what
 * someone wants). The instance belongs to the composition root, as all state does.
 *
 * It holds a person's own calendar and mail reads too, and reads done ahead (the speed design's
 * first round, S1; decisions SXS2-S1-1 to SXS2-S1-4): a connection's read is keyed on every field
 * but its token, with which of their accounts it read as a reference the composition makes, and a
 * read done ahead carries its `HeldMark` until a call of theirs takes it. A forget is kept by when
 * it came, on the cache's own count, so a read that began before it never lands after it.
 */

import type { CalendarPort } from "../ports/calendar";
import type { MailPort } from "../ports/mail";
import type { PageReadRequest } from "../ports/page-read";
import type { SearchQuery } from "../ports/search";
import type { WeatherQuery } from "../ports/weather";

export const researchCacheLimits = {
  searchTtlMs: 5 * 60_000,
  pageTtlMs: 10 * 60_000,
  entries: 500,
} as const;

/** Who and where a read is for, which is part of every key. */
export interface ReadScope {
  readonly market: string;
  readonly adapter: string;
  readonly subject: string;
}

/**
 * A place's forecast's key (step S2), from every field of the query, checked against the query's
 * own type as `searchKey` is: the place, its coordinates where given, and the country.
 */
export function forecastKey(query: WeatherQuery, scope: ReadScope) {
  const fields = {
    place: query.place,
    latitude: query.latitude,
    longitude: query.longitude,
    country: query.country,
  } satisfies { readonly [K in keyof Required<WeatherQuery>]: WeatherQuery[K] };
  return JSON.stringify([
    "forecast",
    scope.market,
    scope.adapter,
    scope.subject,
    fields.place ?? null,
    fields.latitude ?? null,
    fields.longitude ?? null,
    fields.country ?? null,
  ]);
}

/**
 * A search's key, from every field of the query. The list is checked against the query's own
 * type, so a field added there does not compile here until it is part of the key.
 */
export function searchKey(query: SearchQuery, scope: ReadScope) {
  const fields = {
    text: query.text,
    maxResults: query.maxResults,
    country: query.country,
    freshness: query.freshness,
    includeDomains: query.includeDomains,
  } satisfies { readonly [K in keyof Required<SearchQuery>]: SearchQuery[K] };
  return JSON.stringify([
    "search",
    scope.market,
    scope.adapter,
    scope.subject,
    fields.text,
    fields.maxResults ?? null,
    fields.country ?? null,
    fields.freshness ?? null,
    fields.includeDomains ?? null,
  ]);
}

/**
 * A page read's key, from every field of the request. The question asked at each redirect is not
 * part of what is fetched, but whether one is asked is, since a read that asks nothing never
 * answers one that does.
 */
export function pageKey(request: PageReadRequest, scope: ReadScope) {
  const fields = {
    url: request.url,
    maxBytes: request.maxBytes,
    mayFollow: request.mayFollow !== undefined,
    // A fresh read is never looked up or kept, so it is never part of a key.
    fresh: false,
  } satisfies {
    readonly [K in keyof Required<PageReadRequest>]:
      | string
      | number
      | boolean
      | undefined;
  };
  return JSON.stringify([
    "page",
    scope.market,
    scope.adapter,
    scope.subject,
    fields.url,
    fields.maxBytes ?? null,
    fields.mayFollow,
  ]);
}

type CalendarRange = Parameters<CalendarPort["listEvents"]>[0];
type FreeBusyRequest = Parameters<CalendarPort["freeBusy"]>[0];
type MailQuery = Parameters<MailPort["search"]>[0];

/** Who and where a read of one of their accounts is for. The account is a reference, never its token. */
export interface HeldScope extends ReadScope {
  readonly account: string;
}

/**
 * A calendar range's key, from every field of the request but the token, which `scope.account`
 * stands for. Checked against the request's own type, as `searchKey` is.
 */
export function calendarRangeKey(range: CalendarRange, scope: HeldScope) {
  const fields = {
    calendarId: range.calendarId,
    timeMin: range.timeMin,
    timeMax: range.timeMax,
    maxResults: range.maxResults,
  } satisfies {
    readonly [
      K in keyof Required<Omit<CalendarRange, "access">>
    ]: CalendarRange[K];
  };
  return JSON.stringify([
    "calendar",
    scope.market,
    scope.adapter,
    scope.subject,
    scope.account,
    fields.calendarId,
    fields.timeMin,
    fields.timeMax,
    fields.maxResults,
  ]);
}

/** Free and busy times' key, from every field of the request but the token. */
export function freeBusyKey(request: FreeBusyRequest, scope: HeldScope) {
  const fields = {
    calendars: request.calendars,
    timeMin: request.timeMin,
    timeMax: request.timeMax,
    timeZone: request.timeZone,
  } satisfies {
    readonly [
      K in keyof Required<Omit<FreeBusyRequest, "access">>
    ]: FreeBusyRequest[K];
  };
  return JSON.stringify([
    "free_busy",
    scope.market,
    scope.adapter,
    scope.subject,
    scope.account,
    fields.calendars,
    fields.timeMin,
    fields.timeMax,
    fields.timeZone,
  ]);
}

/**
 * A mail search's key, from every field of the query but the token. A field left out reads as it
 * does in the port: no folder, the whole list or nothing, no reply headers, nothing skipped, newest
 * first.
 */
export function mailSearchKey(query: MailQuery, scope: HeldScope) {
  const fields = {
    text: query.text,
    maxResults: query.maxResults,
    folder: query.folder,
    partial: query.partial,
    replyHeaders: query.replyHeaders,
    skipIds: query.skipIds,
    oldestFirst: query.oldestFirst,
    headersOnly: query.headersOnly,
    before: query.before,
    // Not in the key: messages held from an earlier thread read change which reads are made, never
    // what comes back (QCN30).
    held: query.held,
  } satisfies {
    readonly [K in keyof Required<Omit<MailQuery, "access">>]: MailQuery[K];
  };
  return JSON.stringify([
    "mail",
    scope.market,
    scope.adapter,
    scope.subject,
    scope.account,
    fields.text,
    fields.maxResults,
    fields.folder ?? null,
    fields.partial === true,
    fields.replyHeaders === true,
    fields.skipIds ?? [],
    fields.oldestFirst === true,
    // A read of headers alone is never served a read that kept words, nor the other way (OWN2).
    ...(fields.headersOnly === true ? ["headers-only"] : []),
    // A listing below a moment is never served one above it, so a read pages back (OWN79).
    ...(fields.before === undefined ? [] : [`before:${String(fields.before)}`]),
  ]);
}

/** The key a read is kept under for one turn of theirs alone: its own key and the turn's. */
export function turnHeldKey(key: string, turnKey: string) {
  return JSON.stringify(["turn", turnKey, key]);
}

/**
 * A read done ahead (S1), until a call of the person's takes it: its kind and what started it
 * (codes from `core/speed/speculation/kinds.ts`), the market, and when it began and landed, epoch
 * ms. Codes and times only, never what was read.
 */
export interface HeldMark {
  readonly kind: string;
  readonly trigger: string;
  readonly market: string;
  readonly startedAt: number;
  readonly landedAt: number;
}

/** How a read done ahead left untaken: past its time, pushed out by newer reads, or dropped. */
export type HeldLapse = "expired" | "evicted" | "dropped";

interface Held<V> {
  readonly value: V;
  readonly until: number;
  readonly subject: string;
  /** Which of their accounts it read, where it read one, so a write through that account drops it. */
  readonly account?: string | undefined;
  readonly held?: HeldMark | undefined;
}

/** Where a read is kept from, and what it says about itself. */
interface KeepOptions {
  readonly account?: string | undefined;
  readonly held?: HeldMark | undefined;
  /** The count `begin` gave as the read began: nothing is kept that a later forget covers. */
  readonly since?: number | undefined;
}

const subjectRef = (subject: string) => JSON.stringify(["subject", subject]);
const accountRef = (account: string) => JSON.stringify(["account", account]);

/** Least recently used goes first once it is full. A read past its time is a miss. */
export class ResearchCache<V> {
  readonly #held = new Map<string, Held<V>>();
  /** When each person's reads, and each account's, were last forgotten, on `#count`. */
  readonly #forgotten = new Map<string, number>();
  /** One more on every forget, so a read can tell whether one came after it began. */
  #count = 0;
  readonly #ttlMs: number;
  readonly #entries: number;
  readonly #onLapse: ((mark: HeldMark, lapse: HeldLapse) => void) | undefined;

  constructor(
    ttlMs: number,
    entries: number = researchCacheLimits.entries,
    /** Told when a read done ahead leaves untaken, with its mark: codes and times only. */
    onLapse?: (mark: HeldMark, lapse: HeldLapse) => void
  ) {
    this.#ttlMs = ttlMs;
    this.#entries = entries;
    this.#onLapse = onLapse;
  }

  get(key: string, now: number): V | undefined {
    return this.take(key, now)?.value;
  }

  /**
   * What is kept under a key, and the mark of a read done ahead, which the take clears: it is the
   * caller's to count, and the entry stays as any other read would.
   */
  take(key: string, now: number) {
    const entry = this.#held.get(key);
    if (!entry) return undefined;
    this.#held.delete(key);
    if (entry.until <= now) {
      this.#lapse(entry, "expired");
      return undefined;
    }
    this.#held.set(key, entry.held ? { ...entry, held: undefined } : entry);
    return { value: entry.value, held: entry.held };
  }

  /** The same, and the entry goes with it: what one call takes, no other can. */
  claim(key: string, now: number) {
    const taken = this.take(key, now);
    if (taken) this.#held.delete(key);
    return taken;
  }

  /** What is kept under a key, unexpired, left as it is: its order, and any mark it has. */
  peek(key: string, now: number): V | undefined {
    const entry = this.#held.get(key);
    return entry !== undefined && entry.until > now ? entry.value : undefined;
  }

  /** The count a read begins at, which `set` and `unforgotten` take as `since`. */
  begin() {
    return this.#count;
  }

  /** Whether nothing of this person's, or of this account's, was forgotten after `since`. */
  unforgotten(since: number, subject: string, account?: string) {
    const after = (ref: string) => (this.#forgotten.get(ref) ?? 0) > since;
    return (
      !after(subjectRef(subject)) &&
      (account === undefined || !after(accountRef(account)))
    );
  }

  /** Kept unless a forget came after `since`; says whether it was. */
  set(
    key: string,
    subject: string,
    value: V,
    now: number,
    options: KeepOptions = {}
  ) {
    if (
      options.since !== undefined &&
      !this.unforgotten(options.since, subject, options.account)
    ) {
      return false;
    }
    this.sweep(now);
    const before = this.#held.get(key);
    this.#held.delete(key);
    if (before) this.#lapse(before, "evicted");
    this.#held.set(key, {
      value,
      until: now + this.#ttlMs,
      subject,
      account: options.account,
      held: options.held,
    });
    while (this.#held.size > this.#entries) {
      const [oldest] = this.#held.entries();
      if (oldest === undefined) break;
      this.#held.delete(oldest[0]);
      this.#lapse(oldest[1], "evicted");
    }
    return true;
  }

  /**
   * Everything read for this person goes, as on erasure, and nothing they began reading before
   * now is kept once it lands. Says how many went. A read done ahead that goes is told as dropped
   * unless `told` is false: a drop their own request caused, a forget or an erasure, is no count.
   */
  forget(subject: string, told = true) {
    this.#noteForgotten(subjectRef(subject));
    return this.#drop((held) => held.subject === subject, told);
  }

  /** Everything read through one account goes, whoever read it, as on a write through it. */
  forgetAccount(account: string) {
    this.#noteForgotten(accountRef(account));
    return this.#drop((held) => held.account === account, true);
  }

  /** What has passed its time goes, a read done ahead counted as expired. */
  sweep(now: number) {
    for (const [key, held] of this.#held) {
      if (held.until <= now) {
        this.#held.delete(key);
        this.#lapse(held, "expired");
      }
    }
  }

  get size() {
    return this.#held.size;
  }

  #drop(matches: (held: Held<V>) => boolean, told: boolean) {
    let dropped = 0;
    for (const [key, held] of this.#held) {
      if (!matches(held)) continue;
      this.#held.delete(key);
      dropped += 1;
      if (told) this.#lapse(held, "dropped");
    }
    return dropped;
  }

  #noteForgotten(ref: string) {
    this.#count += 1;
    this.#forgotten.delete(ref);
    this.#forgotten.set(ref, this.#count);
    // A forget older than every read still on its way says nothing, so the oldest may go.
    while (this.#forgotten.size > this.#entries * 4) {
      const [oldest] = this.#forgotten.keys();
      if (oldest === undefined) break;
      this.#forgotten.delete(oldest);
    }
  }

  #lapse(held: Held<V>, lapse: HeldLapse) {
    if (held.held) this.#onLapse?.(held.held, lapse);
  }
}
