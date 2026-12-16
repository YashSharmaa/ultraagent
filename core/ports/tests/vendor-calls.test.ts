/**
 * The shared connector pacing in `pacing.ts` (the Google rate-limit fix, GRL1 to GRL3): a bound on
 * requests in flight, tries again that honour a named wait and a deadline, and a vendor's reason
 * read as a closed code from its machine-readable fields and never its words.
 */
import { describe, expect, it } from "vitest";
import {
  PortError,
  VendorStatusError,
  vendorReasons,
} from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import {
  boundedAll,
  boundedSettled,
  callPace,
  retryAfterMsOf,
  vendorErrorBodyOf,
  vendorFailureOf,
  vendorReasonOf,
  withVendorRetries,
} from "@core/ports/pacing";

const planted = "PLANTED: a vendor's own sentence about the moon";

describe("a vendor's reason, as a closed code", () => {
  it.each([
    [
      429,
      { error: { errors: [{ reason: "userRateLimitExceeded" }] } },
      "rate_user",
    ],
    [403, { error: { errors: [{ reason: "rateLimitExceeded" }] } }, "rate"],
    [
      403,
      { error: { errors: [{ reason: "dailyLimitExceeded" }] } },
      "quota_day",
    ],
    [403, { error: { errors: [{ reason: "quotaExceeded" }] } }, "quota"],
    [500, { error: { errors: [{ reason: "backendError" }] } }, "backend"],
    [429, { error: { status: "RESOURCE_EXHAUSTED" } }, "rate"],
    [503, { error: { status: "UNAVAILABLE" } }, "backend"],
    [429, { error: { code: "TooManyRequests" } }, "rate"],
    [429, { error: { errors: [{ reason: "toString" }] } }, "other"],
    [429, { error: { message: "userRateLimitExceeded" } }, "other"],
    [429, "not json at all", "other"],
    [502, undefined, "backend"],
  ] as const)("a %i with %j is %s", (status, body, reason) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    expect(vendorReasonOf(status, vendorErrorBodyOf(text))).toBe(reason);
    expect(vendorReasons).toContain(reason);
  });

  it("reads a failed answer's codes and wait and keeps none of its words", async () => {
    const failure = await vendorFailureOf(
      Response.json(
        {
          error: {
            code: 429,
            message: planted,
            errors: [{ reason: "userRateLimitExceeded", message: planted }],
            status: "RESOURCE_EXHAUSTED",
          },
        },
        { status: 429, headers: { "retry-after": "7" } }
      ),
      0
    );
    expect(failure).toEqual({
      status: 429,
      reason: "rate_user",
      retryAfterMs: 7000,
    });
    expect(JSON.stringify(failure)).not.toContain("moon");
  });

  it("reads Retry-After in seconds or as a date", () => {
    expect(retryAfterMsOf("3", 0)).toBe(3000);
    expect(
      retryAfterMsOf(
        "Tue, 17 Nov 2026 09:00:05 GMT",
        Date.parse("2026-11-17T09:00:00Z")
      )
    ).toBe(5000);
    expect(retryAfterMsOf("soon", 0)).toBeUndefined();
    expect(retryAfterMsOf(null, 0)).toBeUndefined();
  });
});

const limitedError = (retryAfterMs?: number) =>
  new VendorStatusError("connector.rate_limited", "limited", {
    status: 429,
    reason: "rate_user",
    retryAfterMs,
    retryable: true,
  });

/** A clock that only moves when something waits on it. */
function clock(start = 0) {
  let now = start;
  const waits: number[] = [];
  return {
    now: () => now,
    waits,
    wait: (ms: number) => {
      waits.push(ms);
      now += ms;
      return Promise.resolve();
    },
  };
}

const ctlOf = (extra: Partial<Ctl> = {}): Ctl => ({
  market: "us",
  signal: new AbortController().signal,
  ...extra,
});

describe("tries again", () => {
  it("waits 1 s, 2 s and 4 s with up to half again of jitter, and counts each retry", async () => {
    const time = clock();
    const retried: string[] = [];
    let tries = 0;
    const result = await withVendorRetries(
      () => {
        tries += 1;
        return tries < 4
          ? Promise.reject(limitedError())
          : Promise.resolve("read");
      },
      {
        ctl: ctlOf({ noteRetry: (reason) => retried.push(reason) }),
        now: time.now,
        safety: "safe",
        wait: time.wait,
        random: () => 1,
      }
    );
    expect(result).toBe("read");
    expect(time.waits).toEqual([1500, 3000, 6000]);
    expect(retried).toEqual(["rate_user", "rate_user", "rate_user"]);
  });

  it("never sooner than a named wait, and not at all past the longest", async () => {
    const time = clock();
    let tries = 0;
    await withVendorRetries(
      () => {
        tries += 1;
        return tries < 2
          ? Promise.reject(limitedError(4000))
          : Promise.resolve();
      },
      {
        ctl: ctlOf(),
        now: time.now,
        safety: "safe",
        wait: time.wait,
        random: () => 0,
      }
    );
    expect(time.waits).toEqual([4000]);
    await expect(
      withVendorRetries(() => Promise.reject(limitedError(60_000)), {
        ctl: ctlOf(),
        now: time.now,
        safety: "safe",
        wait: time.wait,
      })
    ).rejects.toMatchObject({ retryAfterMs: 60_000 });
    expect(time.waits).toEqual([4000]);
  });

  it("never waits past the deadline", async () => {
    const time = clock(1000);
    let tries = 0;
    await expect(
      withVendorRetries(
        () => {
          tries += 1;
          return Promise.reject(limitedError());
        },
        {
          ctl: ctlOf({ deadlineAt: 3500 }),
          now: time.now,
          safety: "safe",
          wait: time.wait,
          random: () => 0,
        }
      )
    ).rejects.toBeInstanceOf(VendorStatusError);
    // 1000 + 1000, with a second for its try, is inside; 2000 + 2000 is not.
    expect(tries).toBe(2);
    expect(time.now()).toBeLessThanOrEqual(3500);
  });

  it("goes again for a send only where the vendor did nothing", async () => {
    const time = clock();
    const tried = async (cause: Error) => {
      let tries = 0;
      await withVendorRetries(
        () => {
          tries += 1;
          return Promise.reject(cause);
        },
        { ctl: ctlOf(), now: time.now, safety: "refused_only", wait: time.wait }
      ).catch(() => undefined);
      return tries;
    };
    expect(await tried(limitedError())).toBe(4);
    expect(
      await tried(
        new VendorStatusError("connector.status", "5xx", {
          status: 503,
          reason: "backend",
          retryable: true,
        })
      )
    ).toBe(1);
    expect(
      await tried(
        new PortError("connector.unreachable", "lost", { retryable: true })
      )
    ).toBe(1);
  });

  it("holds every request of a call after one was told to wait", async () => {
    const time = clock();
    const pace = callPace();
    let first = true;
    await withVendorRetries(
      () => {
        if (first) {
          first = false;
          return Promise.reject(limitedError(3000));
        }
        return Promise.resolve();
      },
      { ctl: ctlOf(), now: time.now, safety: "safe", wait: time.wait, pace }
    );
    expect(pace.until).toBe(3000);
    await withVendorRetries(() => Promise.resolve(), {
      ctl: ctlOf(),
      now: () => 1000,
      safety: "safe",
      wait: time.wait,
      pace,
    });
    expect(time.waits).toEqual([3000, 2000]);
  });
});

/** The most `work` calls ever in flight at once while `run` ran them. */
async function peakOf(
  run: (work: () => Promise<void>) => Promise<PromiseSettledResult<void>[]>
) {
  let inFlight = 0;
  let peak = 0;
  await run(async () => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 1));
    inFlight -= 1;
  });
  return peak;
}

describe("a bound on requests in flight", () => {
  it("keeps every ending in order, never more than the bound at once", async () => {
    const items = Array.from({ length: 30 }, (_, at) => at);
    expect(await peakOf((work) => boundedSettled(items, 3, () => work()))).toBe(
      3
    );
    const settled = await boundedSettled(items, 4, (item) =>
      item % 7 === 0
        ? Promise.reject(new Error(String(item)))
        : Promise.resolve(item)
    );
    expect(settled.map((result) => result.status === "fulfilled")).toEqual(
      items.map((item) => item % 7 !== 0)
    );
  });

  it("rejects with the first failure and starts nothing after it", async () => {
    let started = 0;
    await expect(
      boundedAll(
        Array.from({ length: 20 }, (_, at) => at),
        2,
        async (item) => {
          started += 1;
          if (item === 1) throw new Error("first");
          await new Promise((resolve) => setTimeout(resolve, 1));
          return item;
        }
      )
    ).rejects.toThrow("first");
    expect(started).toBeLessThanOrEqual(3);
    expect(await boundedAll([3, 1, 2], 2, async (item) => item * 2)).toEqual([
      6, 2, 4,
    ]);
  });
});
