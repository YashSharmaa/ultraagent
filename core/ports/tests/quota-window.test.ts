/**
 * The quota window every request of one Gmail account takes its units from (decision LQC2), on a
 * clock of the test's own. Gmail's usage limits (read 2026-12-02; the change of 2026-05-01): 6,000
 * quota units a user a minute, a message's headers 20 and a listing 5. The adapter keeps 5,400 in
 * any minute, 90% of that.
 */
import { describe, expect, it } from "vitest";
import { AccountSlots, QuotaWindow } from "@core/ports/pacing";

/** A clock a wait moves on, and every wait it was asked for. */
function clock() {
  let now = 0;
  const waits: number[] = [];
  return {
    now: () => now,
    wait: (ms: number) => {
      waits.push(ms);
      now += ms;
      return Promise.resolve();
    },
    waits,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const signal = new AbortController().signal;

describe("a quota window (LQC2)", () => {
  it("lets 270 reads of a message's headers go at once in a minute, and the 271st waits", async () => {
    const time = clock();
    const quota = new QuotaWindow(
      { units: 5400, windowMs: 60_000 },
      time.now,
      time.wait
    );
    for (let read = 0; read < 270; read += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- In the order they are asked.
      await quota.take("ya29.one", 20, signal);
    }
    expect(time.waits).toEqual([]);
    expect(quota.spentNow("ya29.one")).toBe(5400);
    await quota.take("ya29.one", 20, signal);
    // It waits for the first read to age out of the window, and no longer.
    expect(time.waits).toEqual([60_001]);
  });

  it("never lets one minute hold more than 5,400 units of Gmail's 6,000, however it is asked", async () => {
    const time = clock();
    const quota = new QuotaWindow(
      { units: 5400, windowMs: 60_000 },
      time.now,
      time.wait
    );
    const spends: { at: number; units: number }[] = [];
    // 600 messages' headers and a listing every 100, as a count over three months asks.
    for (let read = 0; read < 600; read += 1) {
      const units = read % 100 === 0 ? 5 : 20;
      // oxlint-disable-next-line eslint/no-await-in-loop -- In the order they are asked.
      await quota.take("ya29.one", units, signal);
      spends.push({ at: time.now(), units });
      time.advance(10);
    }
    const peak = Math.max(
      ...spends.map(({ at }) =>
        spends
          .filter((spend) => spend.at > at - 60_000 && spend.at <= at)
          .reduce((sum, spend) => sum + spend.units, 0)
      )
    );
    expect(peak).toBeLessThanOrEqual(5400);
    // 600 reads at 20 is 11,975 units: at 5,400 a minute the last goes a little after two minutes,
    // within the 150 seconds a records read is given (`records.callMs`).
    expect(time.now()).toBeGreaterThan(120_000);
    expect(time.now()).toBeLessThan(150_000);
  });

  it("keeps each account's window to itself", async () => {
    const time = clock();
    const quota = new QuotaWindow(
      { units: 5400, windowMs: 60_000 },
      time.now,
      time.wait
    );
    await quota.take("ya29.one", 5400, signal);
    await quota.take("ya29.two", 5400, signal);
    expect(time.waits).toEqual([]);
  });

  it("does not begin a wait that would end past the deadline, and counts nothing for it", async () => {
    const time = clock();
    const quota = new QuotaWindow(
      { units: 5400, windowMs: 60_000 },
      time.now,
      time.wait
    );
    await quota.take("ya29.one", 5400, signal);
    await expect(quota.take("ya29.one", 20, signal, 5000)).rejects.toThrow(
      /no room before the deadline/u
    );
    expect(time.waits).toEqual([]);
    expect(quota.spentNow("ya29.one")).toBe(5400);
  });

  it("lets a request larger than the window go alone once it is empty, so nothing waits for ever", async () => {
    const time = clock();
    const quota = new QuotaWindow(
      { units: 100, windowMs: 10_000 },
      time.now,
      time.wait
    );
    await quota.take("ya29.one", 150, signal);
    expect(time.waits).toEqual([]);
    await quota.take("ya29.one", 150, signal);
    expect(time.waits).toEqual([10_001]);
  });
});

/**
 * A clock whose waits end only as the test moves it, each waiter woken in the order its wait ends,
 * and at once where its signal stops: so several waiters stand in line together, as live.
 */
function steppedClock() {
  let now = 0;
  const sleeping: {
    readonly until: number;
    readonly done: () => void;
    readonly fail: (cause: Error) => void;
  }[] = [];
  return {
    now: () => now,
    wait: (ms: number, stop: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        if (stop.aborted) {
          reject(new Error("aborted"));
          return;
        }
        const entry = {
          until: now + ms,
          done: resolve,
          fail: reject,
        };
        sleeping.push(entry);
        stop.addEventListener(
          "abort",
          () => {
            const at = sleeping.indexOf(entry);
            if (at !== -1) sleeping.splice(at, 1);
            reject(new Error("aborted"));
          },
          { once: true }
        );
      }),
    /** Moves the clock on, waking whoever's wait has ended, one at a time. */
    async to(at: number) {
      now = at;
      for (;;) {
        const due = sleeping
          .filter((entry) => entry.until <= now)
          .toSorted((a, b) => a.until - b.until)[0];
        if (due === undefined) break;
        sleeping.splice(sleeping.indexOf(due), 1);
        due.done();
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each woken waiter takes its turn first.
        await new Promise((resolve) => setImmediate(resolve));
      }
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

describe("a person's own goes first, and each waits its turn (LQC7)", () => {
  it("keeps a reserve background reads cannot take, so a send they said yes to goes at once during a count", async () => {
    const time = clock();
    const quota = new QuotaWindow(
      { units: 5400, windowMs: 60_000, reserve: 600 },
      time.now,
      time.wait
    );
    // A count's reads of messages' headers, as fast as the window lets them, in its first minute.
    for (let read = 0; read < 240; read += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- In the order they are asked.
      await quota.take("account-1", 20, signal, undefined, "background");
    }
    expect(time.waits).toEqual([]);
    // The send goes at once, inside a chaser's 20 s.
    await quota.take("account-1", 100, signal, 20_000, "person");
    expect(time.waits).toEqual([]);
    // The count's next read waits for the minute: 4,800 is all background work may hold.
    await expect(
      quota.take("account-1", 20, signal, 20_000, "background")
    ).rejects.toThrow(/no room before the deadline/u);
  });

  it("serves a person's own ahead of the background reads already waiting, and each class in the order asked", async () => {
    const time = steppedClock();
    const quota = new QuotaWindow(
      { units: 100, windowMs: 1000 },
      time.now,
      time.wait
    );
    await quota.take("account-1", 100, signal);
    const order: string[] = [];
    const asked = (
      name: string,
      units: number,
      turn: "person" | "background"
    ) =>
      quota.take("account-1", units, signal, undefined, turn).then(() => {
        order.push(name);
        return name;
      });
    const first = asked("count read 1", 20, "background");
    const second = asked("count read 2", 20, "background");
    const send = asked("send", 50, "person");
    await time.to(500);
    expect(order).toEqual([]);
    await time.to(1001);
    await Promise.all([first, second, send]);
    expect(order).toEqual(["send", "count read 1", "count read 2"]);
  });

  it("never lets a small background read pass a larger one asked before it", async () => {
    const time = steppedClock();
    const quota = new QuotaWindow(
      { units: 100, windowMs: 1000 },
      time.now,
      time.wait
    );
    await quota.take("account-1", 50, signal);
    await time.to(500);
    await quota.take("account-1", 50, signal);
    const order: string[] = [];
    // A whole thread (60) asked before a message's headers (20): the 20 would fit when the first 50
    // ages out at 1,000, the 60 only once the second 50 has too, at 1,500.
    const thread = quota.take("account-1", 60, signal).then(() => {
      order.push("thread");
      return "thread";
    });
    const headers = quota.take("account-1", 20, signal).then(() => {
      order.push("headers");
      return "headers";
    });
    await time.to(1001);
    expect(order).toEqual([]);
    await time.to(1501);
    await Promise.all([thread, headers]);
    expect(order).toEqual(["thread", "headers"]);
  });

  it("does not begin a wait whose turn, behind those ahead of it, comes past its deadline", async () => {
    const time = steppedClock();
    const quota = new QuotaWindow(
      { units: 100, windowMs: 1000 },
      time.now,
      time.wait
    );
    await quota.take("account-1", 100, signal);
    const ahead = quota.take("account-1", 100, signal);
    // Its own 10 would fit at 1,000, but the 100 ahead of it goes first and fills the next window.
    await expect(quota.take("account-1", 10, signal, 1500)).rejects.toThrow(
      /no room before the deadline/u
    );
    await time.to(1001);
    await ahead;
  });
});

describe("a vendor's word that the quota is spent (LQC8)", () => {
  it("holds every request of that account, a person's own too, until the interval turns, and no other account", async () => {
    const time = clock();
    const quota = new QuotaWindow(
      { units: 5400, windowMs: 60_000, reserve: 600 },
      time.now,
      time.wait
    );
    time.advance(30_000);
    quota.refusedUntil("account-1", 60_000);
    await quota.take("account-1", 20, signal, undefined, "person");
    expect(time.waits).toEqual([30_001]);
    await quota.take("account-2", 20, signal, undefined, "background");
    expect(time.waits).toEqual([30_001]);
  });
});

describe("an account's requests in flight (LQC7)", () => {
  it("hands a freed slot to a person's own before the background requests waiting for one", async () => {
    const slots = new AccountSlots(1);
    const order: string[] = [];
    const held = Promise.withResolvers<undefined>();
    const holding = slots.run("account-1", signal, () => held.promise);
    const read = slots.run("account-1", signal, async () => {
      order.push("count read");
    });
    const send = slots.run(
      "account-1",
      signal,
      async () => {
        order.push("send");
      },
      "person"
    );
    held.resolve(undefined);
    await Promise.all([holding, read, send]);
    expect(order).toEqual(["send", "count read"]);
  });
});

describe("the reserve is room kept for a person's own, not room nobody may use (LQC7)", () => {
  it("lets background reads use what the reserve held once a person's own has spent that much in the minute", async () => {
    const time = clock();
    const quota = new QuotaWindow(
      { units: 5400, windowMs: 60_000, reserve: 600 },
      time.now,
      time.wait
    );
    // Their own chat read of sent mail: a listing and 30 messages' headers, 605 units.
    await quota.take("account-1", 605, signal, undefined, "person");
    // A watch's look then reads through to the window's whole 5,400, as before the reserve.
    for (let read = 0; read < 239; read += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- In the order they are asked.
      await quota.take("account-1", 20, signal, undefined, "background");
    }
    expect(time.waits).toEqual([]);
    expect(quota.spentNow("account-1")).toBe(5385);
  });
});
