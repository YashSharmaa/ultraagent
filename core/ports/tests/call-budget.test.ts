/**
 * The verifier's QA cases on the shared pacing (decisions GRV1 and GRV2): one call's retry budget,
 * which a vendor that refuses forever spends and an answer gives back, and one account's slots
 * across calls, which hand a slot on in turn and give it back to a caller that stopped waiting.
 */
import { describe, expect, it } from "vitest";
import { VendorStatusError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import {
  AccountSlots,
  callPace,
  vendorCallDefaults,
  withVendorRetries,
} from "@core/ports/pacing";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

const refusal = () =>
  new VendorStatusError("connector.rate_limited", "Limited.", {
    status: 429,
    reason: "rate_user",
    retryable: true,
  });

const noWait = async () => undefined;
const noRelease = () => undefined;

describe("one call's retry budget (GRV1)", () => {
  it("is spent by a vendor that refuses forever, and then the call starts nothing new", async () => {
    const pace = callPace();
    let requests = 0;
    const refused = async () => {
      requests += 1;
      throw refusal();
    };
    const run = () =>
      withVendorRetries(refused, {
        ctl,
        now: () => 0,
        safety: "safe",
        pace,
        wait: noWait,
        random: () => 0,
      }).catch((cause: unknown) => cause);
    // Each request alone would try four times: 40 requests over ten.
    for (let at = 0; at < 10; at += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, as a worker does.
      expect(await run()).toBeInstanceOf(VendorStatusError);
    }
    const { attempts, inFlight } = vendorCallDefaults;
    expect(requests).toBe((attempts - 1) * inFlight);
    expect(pace.spent).toBe(true);
  });

  it("is given back by answers, so a stubborn message among many does not end the read", async () => {
    const pace = callPace();
    let requests = 0;
    for (let at = 0; at < 40; at += 1) {
      const stuck = at % 10 === 0;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, as a worker does.
      await withVendorRetries(
        async () => {
          requests += 1;
          if (stuck) throw refusal();
          return at;
        },
        {
          ctl,
          now: () => 0,
          safety: "safe",
          pace,
          wait: noWait,
          random: () => 0,
        }
      ).catch(() => undefined);
    }
    expect(pace.spent).toBe(false);
    expect(requests).toBe(36 + 4 * vendorCallDefaults.attempts);
  });
});

describe("one account's slots across calls (GRV2)", () => {
  it("hands a slot on in the order asked and never holds more than the limit", async () => {
    const slots = new AccountSlots(2);
    let busy = 0;
    let most = 0;
    const order: number[] = [];
    const work = (at: number) => async () => {
      busy += 1;
      most = Math.max(most, busy);
      await new Promise((resolve) => setTimeout(resolve, 5));
      busy -= 1;
      order.push(at);
    };
    await Promise.all(
      [0, 1, 2, 3, 4].map((at) => slots.run("a", ctl.signal, work(at)))
    );
    expect(most).toBe(2);
    expect(order).toEqual([0, 1, 2, 3, 4]);
  });

  it("gives the place back when a caller stops waiting", async () => {
    const slots = new AccountSlots(1);
    const stop = new AbortController();
    let release: () => void = noRelease;
    const first = slots.run(
      "a",
      ctl.signal,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    const gaveUp = slots.run("a", stop.signal, async () => "ran");
    stop.abort();
    await expect(gaveUp).rejects.toThrow("aborted");
    release();
    await first;
    await expect(slots.run("a", ctl.signal, async () => "next")).resolves.toBe(
      "next"
    );
  });
});
