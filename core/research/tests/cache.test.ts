import { describe, expect, it } from "vitest";
import {
  calendarRangeKey,
  freeBusyKey,
  mailSearchKey,
  pageKey,
  ResearchCache,
  searchKey,
  turnHeldKey,
} from "../cache";
import type { HeldLapse, HeldMark } from "../cache";

const scope = { market: "us", adapter: "search-a", subject: "a" };
const held = { ...scope, adapter: "calendar-a", account: "acct-1" };
const access = { accessToken: "made-up-token" };

describe("a request's key", () => {
  it("changes with every field of a search, and with who and where it is for", () => {
    const query = { text: "llc fees", freshness: "day" } as const;
    const key = searchKey(query, scope);
    expect(searchKey({ freshness: "day", text: "llc fees" }, scope)).toBe(key);
    for (const changed of [
      { ...query, freshness: "week" as const },
      { ...query, maxResults: 3 },
      { ...query, country: "IN" },
      { ...query, includeDomains: ["a.example"] },
      { ...query, text: "llc fee" },
    ]) {
      expect(searchKey(changed, scope)).not.toBe(key);
    }
    for (const other of [
      { ...scope, subject: "b" },
      { ...scope, market: "in" },
      { ...scope, adapter: "search-b" },
    ]) {
      expect(searchKey(query, other)).not.toBe(key);
    }
  });

  it("changes with every field of a page read, and asks whether one asks at redirects", () => {
    const key = pageKey({ url: "https://a.example/?q=1" }, scope);
    expect(pageKey({ url: "https://a.example/?q=2" }, scope)).not.toBe(key);
    expect(
      pageKey({ url: "https://a.example/?q=1", maxBytes: 10 }, scope)
    ).not.toBe(key);
    expect(
      pageKey({ url: "https://a.example/?q=1", mayFollow: () => true }, scope)
    ).not.toBe(key);
  });

  it("changes with every field of a calendar range, the account and the person, never the token", () => {
    const range = {
      access,
      calendarId: "primary",
      timeMin: "2026-11-27T00:00:00+05:30",
      timeMax: "2026-11-28T00:00:00+05:30",
      maxResults: 20,
    };
    const key = calendarRangeKey(range, held);
    expect(
      calendarRangeKey({ ...range, access: { accessToken: "another" } }, held)
    ).toBe(key);
    expect(key).not.toContain("made-up-token");
    for (const changed of [
      { ...range, calendarId: "work" },
      { ...range, timeMin: "2026-11-27T01:00:00+05:30" },
      { ...range, timeMax: "2026-11-29T00:00:00+05:30" },
      { ...range, maxResults: 50 },
    ]) {
      expect(calendarRangeKey(changed, held)).not.toBe(key);
    }
    for (const other of [
      { ...held, subject: "b" },
      { ...held, account: "acct-2" },
      { ...held, market: "in" },
      { ...held, adapter: "calendar-b" },
    ]) {
      expect(calendarRangeKey(range, other)).not.toBe(key);
    }
  });

  it("changes with every field of a free and busy ask and of a mail search", () => {
    const busy = {
      access,
      calendars: ["primary"],
      timeMin: "2026-11-27T00:00:00Z",
      timeMax: "2026-11-28T00:00:00Z",
      timeZone: "Asia/Kolkata",
    };
    const busyKey = freeBusyKey(busy, held);
    for (const changed of [
      { ...busy, calendars: ["primary", "team"] },
      { ...busy, timeMin: "2026-11-26T00:00:00Z" },
      { ...busy, timeMax: "2026-11-29T00:00:00Z" },
      { ...busy, timeZone: "UTC" },
    ]) {
      expect(freeBusyKey(changed, held)).not.toBe(busyKey);
    }
    const query = { access, text: "from:anna@a.example", maxResults: 10 };
    const mailKey = mailSearchKey(query, held);
    // A field left out reads as the port reads it.
    expect(
      mailSearchKey(
        { ...query, partial: false, replyHeaders: false, skipIds: [] },
        held
      )
    ).toBe(mailKey);
    for (const changed of [
      { ...query, text: "from:ben@b.example" },
      { ...query, maxResults: 20 },
      { ...query, folder: "sent" as const },
      { ...query, partial: true },
      { ...query, replyHeaders: true },
      { ...query, skipIds: ["m-1"] },
      { ...query, oldestFirst: true },
      // A listing below a moment is a page of its own (OWN79).
      { ...query, before: 1_764_421_200_000 },
    ]) {
      expect(mailSearchKey(changed, held)).not.toBe(mailKey);
    }
    expect(mailKey).not.toBe(busyKey);
  });

  it("keeps a turn's read apart from another turn's and from a read done ahead", () => {
    const key = calendarRangeKey(
      {
        access,
        calendarId: "primary",
        timeMin: "a",
        timeMax: "b",
        maxResults: 1,
      },
      held
    );
    expect(turnHeldKey(key, "turn-1")).not.toBe(key);
    expect(turnHeldKey(key, "turn-1")).not.toBe(turnHeldKey(key, "turn-2"));
  });
});

const mark: HeldMark = {
  kind: "calendar_day",
  trigger: "offer",
  market: "us",
  startedAt: 10,
  landedAt: 30,
};

function marked() {
  const lapses: { mark: HeldMark; lapse: HeldLapse }[] = [];
  const cache = new ResearchCache<string>(1000, 3, (seen, lapse) => {
    lapses.push({ mark: seen, lapse });
  });
  return { cache, lapses };
}

describe("a read done ahead, held", () => {
  it("hands its mark to the first take and to no take after it", () => {
    const { cache, lapses } = marked();
    cache.set("k", "a", "v", 0, { held: mark });
    expect(cache.take("k", 1)).toEqual({ value: "v", held: mark });
    expect(cache.take("k", 2)).toEqual({ value: "v", held: undefined });
    expect(lapses).toEqual([]);
  });

  it("goes with its claim, so one call takes it and none after", () => {
    const { cache } = marked();
    cache.set("k", "a", "v", 0, { held: mark });
    expect(cache.claim("k", 1)?.held).toEqual(mark);
    expect(cache.take("k", 2)).toBeUndefined();
  });

  it("is looked at by a peek without its mark or its order moving", () => {
    const { cache } = marked();
    cache.set("k", "a", "v", 0, { held: mark });
    expect(cache.peek("k", 1)).toBe("v");
    expect(cache.peek("k", 1000)).toBeUndefined();
    expect(cache.take("k", 1)?.held).toEqual(mark);
  });

  it("is counted as expired past its time, evicted when pushed out, and dropped by a forget", () => {
    const { cache, lapses } = marked();
    cache.set("old", "a", "1", 0, { held: mark });
    expect(cache.take("old", 1000)).toBeUndefined();
    cache.set("one", "a", "1", 2000, { held: mark });
    cache.set("two", "b", "2", 2000);
    cache.set("three", "b", "3", 2000);
    cache.set("four", "b", "4", 2000);
    cache.set("five", "a", "5", 2001, { held: mark, account: "acct-1" });
    expect(cache.forget("a")).toBe(1);
    cache.set("six", "c", "6", 2002, { held: mark });
    cache.sweep(5000);
    expect(lapses.map(({ lapse }) => lapse)).toEqual([
      "expired",
      "evicted",
      "dropped",
      "expired",
    ]);
    expect(cache.size).toBe(0);
  });

  it("goes untold with a forget their own request made", () => {
    const { cache, lapses } = marked();
    cache.set("k", "a", "v", 0, { held: mark });
    expect(cache.forget("a", false)).toBe(1);
    expect(cache.take("k", 1)).toBeUndefined();
    expect(lapses).toEqual([]);
  });

  it("says nothing of a read nobody did ahead, whatever becomes of it", () => {
    const { cache, lapses } = marked();
    cache.set("k", "a", "v", 0);
    cache.forget("a");
    cache.set("j", "a", "v", 0);
    cache.sweep(5000);
    expect(lapses).toEqual([]);
  });
});

describe("a forget and a read on its way", () => {
  it("keeps nothing a person began reading before their forget", () => {
    const cache = new ResearchCache<string>(1000);
    const began = cache.begin();
    cache.forget("a");
    expect(cache.unforgotten(began, "a")).toBe(false);
    expect(cache.set("k", "a", "stale", 0, { since: began })).toBe(false);
    expect(cache.take("k", 1)).toBeUndefined();
    // Someone else's read, and a read begun after the forget, are kept.
    expect(cache.set("j", "b", "theirs", 0, { since: began })).toBe(true);
    expect(cache.set("k", "a", "fresh", 0, { since: cache.begin() })).toBe(
      true
    );
  });

  it("drops an account's reads whoever read them, and keeps nothing of it begun before", () => {
    const cache = new ResearchCache<string>(1000);
    cache.set("mine", "a", "1", 0, { account: "acct-1" });
    cache.set("theirs", "b", "2", 0, { account: "acct-1" });
    cache.set("other", "a", "3", 0, { account: "acct-2" });
    const began = cache.begin();
    expect(cache.forgetAccount("acct-1")).toBe(2);
    expect(cache.take("other", 1)?.value).toBe("3");
    expect(
      cache.set("late", "c", "stale", 1, { account: "acct-1", since: began })
    ).toBe(false);
    expect(
      cache.set("late", "c", "kept", 1, { account: "acct-2", since: began })
    ).toBe(true);
  });
});

describe("the cache", () => {
  it("answers until its time is up, then misses", () => {
    const cache = new ResearchCache<string>(1000);
    cache.set("k", "a", "v", 0);
    expect(cache.get("k", 999)).toBe("v");
    expect(cache.get("k", 1000)).toBeUndefined();
  });

  it("lets the least recently used go when full, and forgets a person on request", () => {
    const cache = new ResearchCache<string>(10_000, 2);
    cache.set("one", "a", "1", 0);
    cache.set("two", "b", "2", 0);
    expect(cache.get("one", 1)).toBe("1");
    cache.set("three", "a", "3", 2);
    expect(cache.get("two", 3)).toBeUndefined();
    cache.forget("a");
    expect(cache.size).toBe(0);
  });
});
