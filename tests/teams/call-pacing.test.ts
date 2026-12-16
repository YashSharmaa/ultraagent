import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { granolaDefinition } from "@adapters/meeting-notes/granola/definition";
import { firefliesDefinition } from "@adapters/meeting-notes/fireflies/definition";
import { fathomDefinition } from "@adapters/meeting-notes/fathom/definition";
import { RateWindow } from "@core/ports/pacing";
import { FakeGranola } from "@tests/helpers/fake-granola";
import {
  FakeFirefliesServer,
  firefliesRecordedTranscript,
} from "@tests/helpers/fake-fireflies";
import { FakeFathom, fathomRecordedMeeting } from "@tests/helpers/fake-fathom";

const ctl = { market: "us", signal: new AbortController().signal };

/** The most calls seen in any window of `windowMs`, sliding over each call's time. */
function busiest(times: readonly number[], windowMs: number) {
  let most = 0;
  for (const start of times) {
    most = Math.max(
      most,
      times.filter((at) => at >= start && at < start + windowMs).length
    );
  }
  return most;
}

function recorded<T>(handle: (request: Request) => T, times: number[]) {
  return (input: string | URL | Request, init?: RequestInit) => {
    times.push(Date.now());
    return Promise.resolve(handle(new Request(input, init)));
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-11-15T09:00:00Z") });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("request pacing on a fake clock (CDT4)", () => {
  it("keeps Granola within 5 calls a second per key", async () => {
    const key = ["grn", "pace", "fake", "0123456789abcdef"].join("_");
    const fake = new FakeGranola(key, {
      notes: [
        {
          id: "not_PacingNote0001",
          title: "Pace",
          createdAt: "2026-11-14T10:00:00Z",
        },
      ],
    });
    const times: number[] = [];
    const port = granolaDefinition.create({
      env: {},
      now: () => Date.now(),
      routeFor: () => ({ model: "none" }),
      fetch: recorded((request) => fake.handle(request), times),
    });
    const runs = Array.from({ length: 23 }, () =>
      port.list(
        { access: { accessToken: key }, since: "2026-11-01", maxResults: 1 },
        ctl
      )
    );
    await vi.advanceTimersByTimeAsync(6_000);
    await Promise.all(runs);
    expect(times).toHaveLength(23);
    expect(busiest(times, 1_000)).toBe(5);
    // Spread no wider than the limit needs: 23 calls at 5 a second take a little over 4 seconds.
    expect((times.at(-1) ?? 0) - (times[0] ?? 0)).toBeLessThan(5_000);
  });

  it("keeps Fireflies within 30 calls a minute per key, the free plan's floor", async () => {
    const key = ["fireflies", "pace", "fake"].join("-");
    const fake = new FakeFirefliesServer(key, [firefliesRecordedTranscript]);
    const times: number[] = [];
    const port = firefliesDefinition.create({
      env: {},
      now: () => Date.now(),
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) => {
        times.push(Date.now());
        return fake.handle(new Request(input, init));
      },
    });
    const runs = Array.from({ length: 75 }, () =>
      port.list(
        { access: { accessToken: key }, since: "2026-11-01", maxResults: 1 },
        ctl
      )
    );
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    await Promise.all(runs);
    expect(times).toHaveLength(75);
    expect(busiest(times, 60_000)).toBe(30);
  });

  it("keeps Fathom's heavy calls (a summary) within 30 a minute", async () => {
    const key = ["fathom", "pace", "fake"].join("-");
    const fake = new FakeFathom(key, [fathomRecordedMeeting]);
    const summaries: number[] = [];
    const port = fathomDefinition.create({
      env: {},
      now: () => Date.now(),
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) => {
        const request = new Request(input, init);
        if (request.url.includes("/summary")) summaries.push(Date.now());
        return Promise.resolve(fake.handle(request));
      },
    });
    const runs = Array.from({ length: 40 }, () =>
      port.read({ access: { accessToken: key }, noteId: "123456789" }, ctl)
    );
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    await Promise.all(runs);
    expect(summaries).toHaveLength(40);
    expect(busiest(summaries, 60_000)).toBeLessThanOrEqual(30);
  });

  it("holds a key until a 429's time, and keeps one key's wait from another's", async () => {
    const limiter = new RateWindow({ limit: 2, windowMs: 1_000 }, () =>
      Date.now()
    );
    limiter.holdUntil("a", Date.now() + 5_000);
    const a = limiter.take("a", ctl.signal).then(() => Date.now());
    await limiter.take("b", ctl.signal);
    const bWent = Date.now();
    await vi.advanceTimersByTimeAsync(6_000);
    const aWent = await a;
    expect(bWent - Date.parse("2026-11-15T09:00:00Z")).toBe(0);
    expect(aWent - Date.parse("2026-11-15T09:00:00Z")).toBeGreaterThanOrEqual(
      5_000
    );
  });
});
