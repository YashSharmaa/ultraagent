/**
 * How far back a read of their records reached whole (decisions OWN2, OWN3): the stretch of time in
 * which every record of theirs was read, so a line our code writes from it ("none since", "still
 * has no answer from you", "the last meeting on") is true of their mailbox or calendar, and never
 * of a listing a cap or a failed read cut short.
 *
 * A mailbox lists newest first and a calendar earliest first, and each hands back a page at most.
 * A page that stops short covers only part of what was asked: from the oldest message it read
 * whole to the window's end, or from the window's start to the last event it held. These read the
 * newest part first, so whatever a cap leaves unread is the oldest, and say where what was read
 * whole begins. Every record outside that stretch is left out before anything is counted. The
 * 2026-11-28 cold check found a busy sent folder read only back to August beside an inbox read
 * back a year, and a busy calendar read only from January, each counted as if whole. Pure.
 */

/** A stretch of time, epoch ms, both ends inside. */
export interface Span {
  readonly from: number;
  readonly until: number;
}

/** One listing as a mailbox handed it back, newest first. */
export interface NewestFirstListing<T> {
  readonly found: readonly T[];
  /** The most it was asked for. */
  readonly asked: number;
  /** The mailbox's own word that more matched than it handed over. */
  readonly more: boolean | undefined;
  /**
   * How many of `found`, from the newest, were read with nothing listed between them left unread
   * (`MailSearchResult.wholeFirst`). Undefined: every one it found was read.
   */
  readonly wholeFirst?: number | undefined;
}

/** What of a listing was read whole, and from when. */
interface ReadWhole<T> {
  readonly whole: readonly T[];
  readonly from: number;
}

/**
 * What of one newest-first listing of a window was read whole: the messages up to the first it
 * could not read, and the moment back to which every match was read. A listing that did not stop
 * short covers its whole window. One that did covers from just after its oldest message read
 * whole, since another at that same moment may be the first it left unlisted; one that read none
 * whole covers nothing (its `from` is past the window's end).
 */
export function wholeOfListing<T>(
  listing: NewestFirstListing<T>,
  window: Span,
  orderAt: (item: T) => number | undefined
): ReadWhole<T> {
  const whole = listing.found.slice(
    0,
    listing.wholeFirst ?? listing.found.length
  );
  const cut =
    listing.more === true ||
    listing.wholeFirst !== undefined ||
    listing.found.length >= listing.asked;
  if (!cut) return { whole, from: window.from };
  const times = whole.flatMap((item) => {
    const at = orderAt(item);
    return at === undefined ? [] : [at];
  });
  if (times.length === 0) return { whole: [], from: window.until + 1 };
  const from = Math.max(window.from, Math.min(...times) + 1);
  return {
    whole: whole.filter((item) => (orderAt(item) ?? -Infinity) >= from),
    from,
  };
}

/** What a read of both sides of a mailbox came to. */
export interface MailReach<T> {
  /** Each side's messages read whole, inside the stretch both sides were read. */
  readonly sides: ReadonlyMap<string, readonly T[]>;
  /** Where the stretch read whole on every side begins; past `window.until`, nothing was. */
  readonly from: number;
  readonly calls: number;
  /** It reached back to the window's start on every side. */
  readonly complete: boolean;
}

/**
 * Every side of a mailbox read newest first over a window, as far back as the calls allow: each
 * side once over the whole window, then the side whose read stops latest read on, below where it
 * stopped, since only it can bring the stretch read on every side further back. `list` answers
 * "stopped" where it may not go on (its time is up), and the read ends there with what it has.
 */
export async function readMailNewestFirst<T>(input: {
  readonly window: Span;
  readonly sides: readonly string[];
  /** The most listings it makes. */
  readonly most: number;
  readonly list: (
    side: string,
    window: Span,
    first: boolean
  ) => Promise<NewestFirstListing<T> | "stopped">;
  readonly orderAt: (item: T) => number | undefined;
  readonly idOf: (item: T) => string;
}): Promise<MailReach<T>> {
  const { window, sides } = input;
  const reach = new Map(sides.map((side) => [side, window.until + 1]));
  const stuck = new Set<string>();
  const kept = new Map(sides.map((side) => [side, new Map<string, T>()]));
  let calls = 0;
  /** One listing of a side below where its read stops; false where it may not go on. */
  const listOnce = async (side: string, first: boolean) => {
    const below = reach.get(side) ?? window.until + 1;
    const asked = {
      from: window.from,
      until: Math.min(window.until, below - 1),
    };
    calls += 1;
    const listing = await input.list(side, asked, first);
    if (listing === "stopped") return false;
    const read = wholeOfListing(listing, asked, input.orderAt);
    const into = kept.get(side);
    for (const item of read.whole) into?.set(input.idOf(item), item);
    if (read.from >= below) stuck.add(side);
    reach.set(side, Math.min(below, read.from));
    return true;
  };
  let going = true;
  /* oxlint-disable eslint/no-await-in-loop -- One listing at a time, through the account's own door. */
  for (const side of sides) {
    if (!going || calls >= input.most) break;
    going = await listOnce(side, true);
  }
  while (going && calls < input.most) {
    // The stretch read on every side begins where the latest side's read stops.
    const [latest] = [...reach].toSorted((a, b) => b[1] - a[1]);
    if (latest === undefined) break;
    const [side, from] = latest;
    if (from <= window.from || stuck.has(side)) break;
    going = await listOnce(side, false);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const from = Math.max(window.from, ...reach.values());
  const inside = (item: T) => {
    const at = input.orderAt(item);
    return at !== undefined && at >= from && at <= window.until;
  };
  return {
    sides: new Map(
      sides.map((side) => [
        side,
        [...(kept.get(side)?.values() ?? [])].filter(inside),
      ])
    ),
    from,
    calls,
    complete: from <= window.from,
  };
}

/** What a read of a calendar came to. */
export interface CalendarReach<T> {
  /** Every event read whole that starts inside the stretch read. */
  readonly events: readonly T[];
  /** Where the stretch read whole begins; past `window.until`, nothing was. */
  readonly from: number;
  readonly calls: number;
  readonly complete: boolean;
}

/** The least a window read from the newest end spans: an hour. */
const leastSpan = 3_600_000;

/**
 * A calendar read newest first, though it lists earliest first, `page` events a call (OWN2): the
 * whole window asked once, and where that page comes back full, windows read back from the window's
 * end, each sized from how many events the first page held over how long, a full one read on from
 * its last event until it is whole. A full page held every event starting before its last one,
 * so nothing it held is thrown away; a window met by the first page's stretch is read whole back
 * to the start. At most `most` calls and `eventsMost` events; `list` answers "stopped" where its
 * time is up.
 */
export async function readCalendarNewestFirst<T>(input: {
  readonly window: Span;
  readonly page: number;
  readonly most: number;
  readonly eventsMost: number;
  readonly list: (window: Span) => Promise<readonly T[] | "stopped">;
  readonly startOf: (event: T) => number | undefined;
  readonly idOf: (event: T) => string;
}): Promise<CalendarReach<T>> {
  const { window, page } = input;
  const events = new Map<string, T>();
  let calls = 0;
  const latestStart = (found: readonly T[]) =>
    Math.max(
      ...found.flatMap((event) => {
        const at = input.startOf(event);
        return at === undefined ? [] : [at];
      })
    );
  const add = (found: readonly T[]) => {
    for (const event of found) events.set(input.idOf(event), event);
  };
  const done = (from: number): CalendarReach<T> => ({
    events: [...events.values()].filter((event) => {
      const at = input.startOf(event);
      return at !== undefined && at >= from && at <= window.until;
    }),
    from,
    calls,
    complete: from <= window.from,
  });
  if (input.most < 1) return done(window.until + 1);
  calls += 1;
  const first = await input.list(window);
  if (first === "stopped") return done(window.until + 1);
  add(first);
  if (first.length < page) return done(window.from);
  // The first page held every event that starts before its last one.
  const firstEnd = latestStart(first);
  const old: Span = { from: window.from, until: firstEnd - 1 };
  const perMs = page / Math.max(leastSpan, firstEnd - window.from);
  let span = Math.max(leastSpan, Math.floor((0.8 * page) / perMs));
  // Everything from `reach` to the window's end was read whole.
  let reach = window.until + 1;
  /* oxlint-disable eslint/no-await-in-loop -- One window at a time, newest first. */
  while (
    reach > old.until + 1 &&
    calls < input.most &&
    events.size < input.eventsMost
  ) {
    const hi = reach - 1;
    const lo = Math.max(old.until + 1, hi - span + 1);
    let cursor = lo;
    let whole = false;
    while (calls < input.most) {
      calls += 1;
      const found = await input.list({ from: cursor, until: hi });
      if (found === "stopped") break;
      add(found);
      if (found.length < page) {
        whole = true;
        break;
      }
      const last = latestStart(found);
      // A page full of events that start at one moment cannot be read past.
      if (!(last > cursor)) break;
      cursor = last;
    }
    if (!whole) break;
    reach = lo;
    const held = [...events.values()].filter(
      (event) => (input.startOf(event) ?? -Infinity) >= lo
    ).length;
    const density = held / Math.max(leastSpan, window.until - lo + 1);
    span =
      density > 0
        ? Math.max(leastSpan, Math.floor((0.8 * page) / density))
        : span * 2;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // Met the first page's stretch: read whole from the window's start.
  return done(reach <= old.until + 1 ? window.from : reach);
}

/**
 * The first moment of a day on their clock at or after an instant: a stretch said by its days
 * begins on a whole one, so "8 August to today" never stands for a read that began that
 * afternoon.
 */
export function wholeDayFrom(
  at: number,
  dayStart: (at: number) => number,
  dayMs = 86_400_000
) {
  const start = dayStart(at);
  if (start >= at) return start;
  // The next day's start: a day past this one's, found again on their clock across a clock change.
  return dayStart(start + dayMs + 3 * 3_600_000);
}
