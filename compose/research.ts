/**
 * What research reads share in one process: a short cache of searches and pages, and every site's
 * rate limit (wave 3c plan, N3). One instance per composition, so the state is the composition
 * root's, and every market's stack holds the same one: a site's budget is the site's, whoever asks.
 *
 * And the held-read store (the speed design's first round, S1; decisions SXS2-S1-1 to SXS2-S1-4):
 * where a market's `speculation` is on, a person's own calendar ranges, free and busy times and
 * mail searches, each kept for the turn that read it, and reads done ahead, each kept for the first
 * turn of theirs that takes it, in this process's memory only and dropped by a write through that
 * account, a mailbox's push, a forget, a disconnect and an erasure.
 */
import { createHmac, randomBytes } from "node:crypto";
import { speculation } from "@config/settings";
import { SiteRateLimiter, siteRateLimits } from "@core/net/ratelimit";
import type { SiteReader } from "@core/net/ratelimit";
import { ResearchCache, researchCacheLimits } from "@core/research/cache";
import type { HeldLapse, HeldMark } from "@core/research/cache";
import { readSiteOf } from "@core/research/read-set";
import type { CalendarBusy, CalendarEvent } from "@core/ports/calendar";
import type { ConnectorAccess } from "@core/ports/connector";
import type { MailSearchResult } from "@core/ports/mail";
import type { ReadablePage } from "@core/ports/page-read";
import type { SearchResults } from "@core/ports/search";
import type { Weather } from "@core/ports/weather";
import type { MetricName, TelemetryFields } from "@core/ports/telemetry";
import { countedDropReasons } from "@core/speed/speculation/counts";
import type {
  HeldConnection,
  HeldDropReason,
  HeldStoreKind,
} from "@core/speed/speculation/counts";

/** A page as it was read, and each redirect it took, which every later reader is asked about. */
export interface CachedPage {
  readonly page: ReadablePage;
  readonly hops: readonly (readonly [from: string, to: string])[];
}

/** A read on its way, with the count its cache gave as it began (`ResearchCache.begin`). */
interface OnItsWay<V> {
  readonly since: number;
  readonly value: Promise<V>;
}

/** One kind of read the held-read store keeps, and the reads of it on their way (S1). */
export interface HeldStore<V> {
  readonly cache: ResearchCache<V>;
  readonly reading: Map<string, OnItsWay<V>>;
}

/** Where the store's counts go, the composition's telemetry hub: codes, counts and times only. */
type HeldCount = (
  name: MetricName,
  value: number,
  labels: TelemetryFields
) => void;

export interface ResearchShared {
  readonly now: () => number;
  readonly searches: ResearchCache<SearchResults>;
  readonly pages: ResearchCache<CachedPage>;
  readonly sites: SiteRateLimiter;
  /**
   * Reads on their way, by cache key, so the same page asked for twice at once is fetched once:
   * four product pages of one store read side by side each had the fine print read the same three
   * policy pages, and a store's firewall answered 429 (decision SH2).
   */
  readonly reading: Map<string, Promise<CachedPage>>;
  /**
   * Searches on their way where the market's `speculation` is on, so one asked again while it
   * runs, a read done ahead included, is waited for rather than asked again (SXS2-S1-1).
   */
  readonly searching: Map<string, OnItsWay<SearchResults>>;
  /** A person's own calendar ranges, free and busy times and mail searches, and reads ahead. */
  readonly calendar: HeldStore<readonly CalendarEvent[]>;
  readonly freeBusy: HeldStore<readonly CalendarBusy[]>;
  readonly mail: HeldStore<MailSearchResult>;
  /**
   * A place's forecast where the market's `speculation` is on, theirs or read ahead of them at
   * triage (step S2), kept a short while for any turn of theirs, as a search is.
   */
  readonly forecasts: HeldStore<Weather>;
  /**
   * Which of their accounts a token reads, as a keyed reference only this process can make: an
   * HMAC under a key made at start and never kept, so a key of the store names no token. An account
   * the app-connection service holds carries no token of ours (OLK2), so it is named by the
   * service's account id instead, and one person's held Outlook is never another's (SXR3I-6).
   */
  readonly accountRef: (access: ConnectorAccess) => string;
  readonly count: HeldCount;
}

export function createResearchShared(
  now: () => number,
  count: HeldCount = () => undefined
): ResearchShared {
  // A read done ahead that leaves untaken is counted by its kind and what started it.
  const lapsed = (mark: HeldMark, lapse: HeldLapse) => {
    count("speculation.outcome", 1, {
      market: mark.market,
      kind: mark.kind,
      trigger: mark.trigger,
      outcome: lapse,
    });
  };
  const store = <V>(ttlMs: number): HeldStore<V> => ({
    cache: new ResearchCache<V>(ttlMs, researchCacheLimits.entries, lapsed),
    reading: new Map(),
  });
  const accountKey = randomBytes(32);
  return {
    now,
    searches: new ResearchCache(
      researchCacheLimits.searchTtlMs,
      researchCacheLimits.entries,
      lapsed
    ),
    pages: new ResearchCache(researchCacheLimits.pageTtlMs),
    sites: new SiteRateLimiter(),
    reading: new Map(),
    searching: new Map(),
    calendar: store(speculation.ttlMs.calendar),
    freeBusy: store(speculation.ttlMs.calendar),
    mail: store(speculation.ttlMs.mail),
    forecasts: store(speculation.ttlMs.forecast),
    accountRef: (access) =>
      createHmac("sha256", accountKey)
        .update(
          access.heldAt === undefined
            ? `${access.provider ?? "google"}\n${access.accessToken}`
            : `held\n${access.heldAt.app}\n${access.heldAt.accountId}`
        )
        .digest("base64url")
        .slice(0, 32),
    count,
  };
}

/** A read's place in a held store (S1). */
interface HeldSlot {
  /** Where this read is kept: its turn's own key, or, for a read done ahead, `ahead`. */
  readonly key: string;
  /** Where a read done ahead of this one is kept, which a turn's read takes and keeps as its own. */
  readonly ahead: string;
  readonly subject: string;
  /** Which of their accounts it reads (`accountRef`), where it reads one. */
  readonly account?: string | undefined;
}

/** What came of a read through a held store. */
interface Through<V> {
  readonly value: V;
  /**
   * `kept`, what was kept for it; `joined`, the same read on its way; `read`, its own; `skipped`, a
   * read done ahead of one already kept or on its way, which reads nothing.
   */
  readonly served: "kept" | "joined" | "read" | "skipped";
  /** The mark of a read done ahead this call took, for the call to count. */
  readonly held?: HeldMark | undefined;
  /** When a call that took a read ahead still on its way began to wait for it, epoch ms. */
  readonly joinedAt?: number | undefined;
}

/** Why a signal ended, as the error its own read would have thrown. */
function endedBy(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error
    ? reason
    : new DOMException("The caller's limit ended the wait.", "AbortError");
}

/**
 * What a read on its way comes to, waited for no longer than the caller's signal allows: a wait for
 * another caller's read, a read done ahead with its own ten seconds above all, ends when the caller's
 * own limit does, as its own read would have (the S2 cold check found a turn's 300 ms call held
 * for 3,952 ms, its note's 2.5 s limit and the plain search's 6 s with it). Its reason is thrown.
 */
function withinSignal<V>(
  value: Promise<V>,
  signal: AbortSignal | undefined
): Promise<V> {
  if (signal === undefined) return value;
  if (signal.aborted) return Promise.reject(endedBy(signal));
  const { promise, reject } = Promise.withResolvers<never>();
  const stop = () => {
    reject(endedBy(signal));
  };
  signal.addEventListener("abort", stop, { once: true });
  return Promise.race([value, promise]).finally(() => {
    signal.removeEventListener("abort", stop);
  });
}

/**
 * One read through a held store (S1). A turn's read takes what its turn kept, or a read done ahead
 * of it, which is then its turn's and nobody else's; else waits for the same read on its way; else
 * reads, and keeps what it read for its turn. A read done ahead reads only where nothing is kept or
 * on its way, and is kept with its mark under `slot.ahead`. Nothing is kept that a forget since the
 * read began covers, and a read on its way that a forget covers is never waited for. A wait for a
 * read on its way ends with the caller's signal, and nothing is read once that signal has ended.
 */
export async function readThrough<V>(
  store: HeldStore<V>,
  slot: HeldSlot,
  now: () => number,
  read: () => Promise<V>,
  options: {
    /** A read done ahead, by its kind, what started it and the market. */
    readonly ahead?: Pick<HeldMark, "kind" | "trigger" | "market"> | undefined;
    /** Whether what came back may be kept: a search that found nothing is not. */
    readonly keeps?: ((value: V) => boolean) | undefined;
    /** The caller's own signal, which every wait here ends with (`withinSignal`). */
    readonly signal?: AbortSignal | undefined;
  } = {}
): Promise<Through<V>> {
  const { cache, reading } = store;
  const fresh = (since: number) =>
    cache.unforgotten(since, slot.subject, slot.account);
  const keepAsOwn = (value: V, since: number) =>
    cache.set(slot.key, slot.subject, value, now(), {
      account: slot.account,
      since,
    });
  if (options.ahead === undefined) {
    const own = cache.take(slot.key, now());
    if (own) return { value: own.value, served: "kept", held: own.held };
    if (slot.ahead !== slot.key) {
      const since = cache.begin();
      const ahead = cache.claim(slot.ahead, now());
      if (ahead) {
        keepAsOwn(ahead.value, since);
        return { value: ahead.value, served: "kept", held: ahead.held };
      }
    }
  } else {
    const kept = cache.peek(slot.key, now());
    if (kept !== undefined) return { value: kept, served: "skipped" };
  }
  const waitedOn = [...new Set([slot.key, slot.ahead])].find((each) => {
    const onItsWay = reading.get(each);
    return onItsWay !== undefined && fresh(onItsWay.since);
  });
  const other = waitedOn === undefined ? undefined : reading.get(waitedOn);
  if (waitedOn !== undefined && other !== undefined) {
    if (options.ahead !== undefined) {
      return {
        value: await withinSignal(other.value, options.signal),
        served: "skipped",
      };
    }
    const joinedAt = now();
    // The caller's limit ending throws from here, so nothing is read on a signal already over.
    const landed = await withinSignal(
      other.value.then(
        (value) => ({ value }),
        () => undefined
      ),
      options.signal
    );
    // A read that failed, or one a forget covered while it ran, is not taken: this one reads.
    if (landed !== undefined && fresh(other.since)) {
      if (waitedOn === slot.key) {
        const taken = cache.take(waitedOn, now());
        return {
          value: landed.value,
          served: "joined",
          held: taken?.held,
          joinedAt,
        };
      }
      const claimed = cache.claim(waitedOn, now());
      keepAsOwn(landed.value, other.since);
      return {
        value: landed.value,
        served: "joined",
        held: claimed?.held,
        joinedAt,
      };
    }
  }
  options.signal?.throwIfAborted();
  const since = cache.begin();
  const startedAt = now();
  const value = read();
  const flight = { since, value };
  reading.set(slot.key, flight);
  void value
    .finally(() => {
      if (reading.get(slot.key) === flight) reading.delete(slot.key);
    })
    .catch(() => undefined);
  const found = await value;
  if (options.keeps?.(found) ?? true) {
    cache.set(slot.key, slot.subject, found, now(), {
      account: slot.account,
      since,
      held:
        options.ahead === undefined
          ? undefined
          : { ...options.ahead, startedAt, landedAt: now() },
    });
  }
  return { value: found, served: "read" };
}

/**
 * How a person's own read was served, and what a read ahead it took saved them (SXS2-S1-4): the
 * whole read where it was kept, and the part done before they asked where it was on its way.
 */
export function countThrough(
  research: ResearchShared,
  kind: HeldStoreKind,
  market: string,
  through: Through<unknown>
) {
  const outcome =
    through.served === "kept"
      ? "hit"
      : through.served === "joined"
        ? "joined"
        : "miss";
  research.count("read.cache", 1, { market, kind, outcome });
  const mark = through.held;
  if (mark === undefined) return;
  const labels = { market, kind: mark.kind, trigger: mark.trigger };
  research.count("speculation.outcome", 1, {
    ...labels,
    outcome: "used_reuse",
  });
  const savedMs =
    through.joinedAt === undefined
      ? mark.landedAt - mark.startedAt
      : through.joinedAt - mark.startedAt;
  research.count("speculation.saved_ms", Math.max(0, savedMs), labels);
}

/** A read done ahead that read nothing, the same read being kept or on its way already. */
export function countSkipped(
  research: ResearchShared,
  ahead: Pick<HeldMark, "kind" | "trigger" | "market">,
  through: Through<unknown>
) {
  if (through.served !== "skipped") return;
  research.count("speculation.outcome", 1, {
    market: ahead.market,
    kind: ahead.kind,
    trigger: ahead.trigger,
    outcome: "skipped",
  });
}

/**
 * What this process holds of a person's reads goes, with why (SXS2-S1-1): every kind, pages
 * included, on an erasure or a forget; only a connection's own on a disconnect or a push. A push's
 * drop is counted by kind, never by whose.
 */
export function forgetHeldReads(
  research: ResearchShared,
  subject: string,
  why: HeldDropReason,
  only?: readonly HeldConnection[]
) {
  const caches: readonly (readonly [
    HeldStoreKind,
    { forget(subject: string, told: boolean): number },
    HeldConnection | undefined,
  ])[] = [
    ["search", research.searches, undefined],
    ["page", research.pages, undefined],
    ["calendar", research.calendar.cache, "calendar"],
    ["free_busy", research.freeBusy.cache, "calendar"],
    ["mail", research.mail.cache, "mail"],
    ["forecast", research.forecasts.cache, undefined],
  ];
  // A drop their own request caused (a forget, a disconnect, an erasure) is one person's request,
  // like a rights request, so it is no count: only a push's is (SXS2-S1-4).
  const counted = countedDropReasons.find((reason) => reason === why);
  for (const [kind, cache, connection] of caches) {
    if (
      only !== undefined &&
      (connection === undefined || !only.includes(connection))
    ) {
      continue;
    }
    const dropped = cache.forget(subject, counted !== undefined);
    if (dropped > 0 && counted !== undefined) {
      research.count("read.cache", dropped, {
        kind,
        outcome: "dropped",
        reason: counted,
      });
    }
  }
}

/** The site an address is paced as, when it is a web address at all. */
function pacedSiteOf(address: string) {
  if (!URL.canParse(address)) return undefined;
  const { protocol, hostname } = new URL(address);
  if (protocol !== "http:" && protocol !== "https:") return undefined;
  return { site: readSiteOf(hostname), host: hostname };
}

/**
 * Waits this address's turn at its site's budget, the one research reads take from too, so a
 * browser going back to a site again and again meets the same limit (the Resy case, decision
 * RS4). Says nothing when it may go, and whose limit it was when nothing should go now: the
 * site's own 429 to this reader, with how long it is left alone, or our own pacing (CO-1).
 */
export async function siteTurn(
  research: ResearchShared,
  address: string,
  subject: string | undefined,
  signal: AbortSignal,
  reader: SiteReader
): Promise<
  | {
      readonly by: "site" | "us";
      readonly retryInMs: number;
      readonly host: string;
    }
  | undefined
> {
  const paced = pacedSiteOf(address);
  if (paced === undefined) return undefined;
  const verdict = research.sites.take(
    paced.site,
    subject,
    research.now(),
    reader
  );
  if (!verdict.go) {
    return {
      by: verdict.closed ? "site" : "us",
      retryInMs: verdict.retryInMs,
      host: paced.host,
    };
  }
  if (verdict.waitMs > 0 && !signal.aborted) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, verdict.waitMs);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
    });
  }
  return undefined;
}

/**
 * The site answered this reader 429 on this address: that reader leaves it alone for our usual
 * while, and every other reader goes on as before (CO-1). The browser reads no `Retry-After`.
 */
export function siteSaidTooMany(
  research: ResearchShared,
  address: string,
  reader: SiteReader
) {
  const paced = pacedSiteOf(address);
  if (paced === undefined) return;
  research.sites.backOff(
    paced.site,
    research.now(),
    siteRateLimits.backOffMs,
    reader
  );
}
