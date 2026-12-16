/** The rate limit and the cool-off, at the edges of each window. */
import { describe, expect, it } from "vitest";
import { abuseLimits } from "../limits";
import { abuseStanding, rateVerdict, throttleFor } from "../throttle";

const now = Date.parse("2026-11-07T12:00:00Z");
const second = 1000;
const minute = 60 * second;

/** `count` messages, one every `gap` ms, ending now. */
const sent = (count: number, gap: number) =>
  Array.from({ length: count }, (_, index) => now - index * gap);

describe("the rate limit", () => {
  it("lets a fast burst through", () => {
    expect(rateVerdict(sent(abuseLimits.rate.perMinute, second), now)).toEqual({
      over: false,
    });
  });

  it("stops the first message past the minute's limit, and says when it lifts", () => {
    const arrivals = sent(abuseLimits.rate.perMinute + 1, second);
    const verdict = rateVerdict(arrivals, now);
    expect(verdict.over).toBe(true);
    // Once the oldest of the newest twenty-one is a minute old, twenty are left in it.
    expect(verdict.over && verdict.liftsAt).toBe(
      now - abuseLimits.rate.perMinute * second + minute
    );
  });

  it("stops a steady flood past the hour's limit, slower than the minute's", () => {
    const arrivals = sent(abuseLimits.rate.perHour + 1, 25 * second);
    expect(rateVerdict(arrivals, now).over).toBe(true);
    expect(rateVerdict(arrivals.slice(1), now).over).toBe(false);
  });

  it("forgets what is older than the hour", () => {
    const old = sent(abuseLimits.rate.perHour + 5, second).map(
      (at) => at - 2 * 60 * minute
    );
    expect(rateVerdict([now, ...old], now).over).toBe(false);
  });

  it("counts an arrival the database stamped a little ahead of this clock as now", () => {
    const ahead = sent(abuseLimits.rate.perMinute + 1, 1).map((at) => at + 500);
    expect(rateVerdict(ahead, now).over).toBe(true);
  });
});

describe("standing after traps, abuse and junk", () => {
  it("is normal with none, shorter after one, and a cool-off after four in the hour", () => {
    expect(abuseStanding([], now)).toEqual({ kind: "normal" });
    expect(abuseStanding([now - minute], now)).toEqual({ kind: "shorter" });
    const four = [1, 2, 3, 4].map((index) => now - index * minute);
    expect(abuseStanding(four, now)).toEqual({
      kind: "cool_off",
      until: now - minute + abuseLimits.standing.coolOffMs,
    });
  });

  it("ends the cool-off half an hour after the latest, and forgets them after an hour", () => {
    const four = [31, 32, 33, 34].map((index) => now - index * minute);
    expect(abuseStanding(four, now)).toEqual({ kind: "shorter" });
    const old = [61, 62, 63, 64].map((index) => now - index * minute);
    expect(abuseStanding(old, now)).toEqual({ kind: "normal" });
  });
});

describe("the reading the pipeline acts on", () => {
  const flood = sent(abuseLimits.rate.perMinute + 1, second);
  const four = [1, 2, 3, 4].map((index) => now - index * minute);
  const base = {
    conversationId: "c-1",
    now,
    arrivals: flood,
    flagged: four,
    lastCoolOffLine: "never" as const,
  };

  it("holds nothing with both toggles off", () => {
    expect(
      throttleFor({ ...base, rateLimit: false, abuseGuard: false })
    ).toEqual({ outcome: "ok" });
  });

  it("names the rate first, keyed to the hour so the line goes once", () => {
    const first = throttleFor({ ...base, rateLimit: true, abuseGuard: true });
    const later = throttleFor({
      ...base,
      now: now + 10 * minute,
      arrivals: flood.map((at) => at + 10 * minute),
      rateLimit: true,
      abuseGuard: true,
    });
    expect(first).toMatchObject({ outcome: "quiet", reason: "rate" });
    expect(first.outcome === "quiet" && first.noticeKey).toBe(
      later.outcome === "quiet" ? later.noticeKey : "different"
    );
  });

  it("cools off only where the abuse guard holds", () => {
    expect(
      throttleFor({
        ...base,
        arrivals: [now],
        rateLimit: true,
        abuseGuard: true,
      })
    ).toMatchObject({ outcome: "quiet", reason: "cool_off" });
    expect(
      throttleFor({
        ...base,
        arrivals: [now],
        rateLimit: true,
        abuseGuard: false,
      })
    ).toEqual({ outcome: "ok" });
  });
});

/** A time on the day of these cases, by its clock in UTC. */
const at = (clock: string) => Date.parse(`2026-11-07T${clock}:00Z`);

/** Four turns read as a trap, abuse or junk, a minute apart, the last at `last`. */
const trapsEndingAt = (last: number) =>
  [3, 2, 1, 0].map((index) => last - index * minute);

/** A message at `time` in a conversation with these flagged turns, the abuse guard on. */
const cooling = (time: number, flagged: readonly number[]) => ({
  conversationId: "c-1",
  now: time,
  arrivals: [time],
  flagged,
  rateLimit: false,
  abuseGuard: true,
});

/**
 * Messages through a cool-off as the pipeline meets them: each reads when the last line went from
 * what the outbound record holds by then, and a line goes once by its key, as `sayThrottled`'s
 * send under the record's idempotency key does.
 */
function linesSaid(input: {
  readonly flagged: readonly number[];
  readonly messages: readonly number[];
  readonly before?: readonly { readonly key: string; readonly at: number }[];
}) {
  const record = [...(input.before ?? [])];
  for (const time of input.messages) {
    const last = record.at(-1);
    const throttle = throttleFor({
      ...cooling(time, input.flagged),
      lastCoolOffLine: last === undefined ? "never" : { at: last.at },
    });
    const key = throttle.outcome === "quiet" ? throttle.noticeKey : undefined;
    if (key !== undefined && !record.some((line) => line.key === key)) {
      record.push({ key, at: time });
    }
  }
  return record.slice(input.before?.length ?? 0);
}

describe("the cool-off's one line, at most once in any hour (registry batch 7b, design 4)", () => {
  it("says the line once in one pause from 11:49 to 12:19, with messages at 11:55 and 12:01", () => {
    const flagged = trapsEndingAt(at("11:49"));
    const until = at("12:19");
    expect(abuseStanding(flagged, at("11:55"))).toEqual({
      kind: "cool_off",
      until,
    });
    // Keyed by the pause, not the clock's hour, and once in any hour: the hour's turn at 12:00
    // brings no second line.
    expect(
      linesSaid({ flagged, messages: [at("11:55"), at("12:01")] })
    ).toEqual([{ key: `cool-off:c-1:${String(until)}`, at: at("11:55") }]);
  });

  it("says none at 11:36 in a second pause, when the first one's line went at 11:05", () => {
    // The first pause runs 11:04 to 11:34 and says its line at 11:05. A fifth trap at 11:35 starts
    // another, to 12:05, under a key of its own: only the hour since 11:05 keeps it quiet.
    const first = trapsEndingAt(at("11:04"));
    const again = [...first, at("11:35")];
    const before = linesSaid({ flagged: first, messages: [at("11:05")] });
    expect(before).toHaveLength(1);
    expect(
      linesSaid({ flagged: again, messages: [at("11:36")], before })
    ).toEqual([]);
    expect(
      throttleFor({
        ...cooling(at("11:36"), again),
        lastCoolOffLine: { at: at("11:05") },
      })
    ).toEqual({
      outcome: "quiet",
      reason: "cool_off",
      liftsAt: at("12:05"),
      noticeKey: undefined,
    });
  });

  it("says none in a pause whose last line could not be read", () => {
    expect(
      throttleFor({
        ...cooling(at("11:55"), trapsEndingAt(at("11:49"))),
        lastCoolOffLine: "unknown",
      })
    ).toEqual({
      outcome: "quiet",
      reason: "cool_off",
      liftsAt: at("12:19"),
      noticeKey: undefined,
    });
  });

  it("says it again once the last line went an hour ago, and not a moment sooner", () => {
    const flagged = trapsEndingAt(at("12:30"));
    const said = (lastAt: number) =>
      throttleFor({
        ...cooling(at("12:35"), flagged),
        lastCoolOffLine: { at: lastAt },
      });
    expect(said(at("11:35"))).toMatchObject({
      outcome: "quiet",
      reason: "cool_off",
      noticeKey: `cool-off:c-1:${String(at("13:00"))}`,
    });
    expect(said(at("11:35") + 1)).toMatchObject({
      outcome: "quiet",
      reason: "cool_off",
      noticeKey: undefined,
    });
    // A line the database stamped ahead of this clock went within the hour.
    expect(said(at("12:36"))).toMatchObject({ noticeKey: undefined });
  });

  it("keeps the rate's line by the clock hour, whatever the cool-off's last line", () => {
    const flood = sent(abuseLimits.rate.perMinute + 1, second);
    const throttle = throttleFor({
      ...cooling(now, trapsEndingAt(now - minute)),
      arrivals: flood,
      rateLimit: true,
      lastCoolOffLine: "unknown",
    });
    expect(throttle).toMatchObject({
      outcome: "quiet",
      reason: "rate",
      noticeKey: `rate-limit:c-1:${String(Math.floor(now / abuseLimits.rate.hourMs))}`,
    });
  });
});
