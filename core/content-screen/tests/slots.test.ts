/**
 * The guard's checks queued for its slots (decision BOD10), on a fake guard host at $0.
 *
 * Phase A's bench: when a worker reads 4 pages at once, the screen
 * sends every window of every page to the guard together, the host serves only its slots, and the
 * rest wait in the host's own queue while their 4-second timeout runs, so 17 or 18 of 18 pages
 * came back unscreened. The fake here is such a host: it serves `hostSlots` checks at a time, each
 * taking `serviceMs`, and a check's timeout starts when it is sent, as the adapter's does. Queued
 * for the slots, a check is sent only when one is free, so its timeout runs only while it is read;
 * every read stays inside its own budget, and a read that still cannot be screened in time is
 * unscreened exactly as before, never clean.
 */
import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import type { ContentScreenPort } from "@core/ports/content-screen";
import { ScreenUnavailableError } from "@core/ports/content-screen";
import { screenText } from "../screen";
import type { ScreenOptions } from "../screen";
import { guardSlots } from "../slots";

/** A wait that ends early, with the signal's reason, when the signal does. */
function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((done, fail) => {
    if (signal.aborted) {
      fail(new Error("stopped"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      done();
    }, ms);
    function stop() {
      clearTimeout(timer);
      fail(new Error("stopped"));
    }
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** A guard host with `hostSlots` slots and a queue of its own, as llama.cpp's server keeps one. */
function slowGuard(input: {
  readonly hostSlots: number;
  readonly serviceMs: number;
  readonly timeoutMs: number;
}) {
  let busy = 0;
  const queued: (() => void)[] = [];
  const seen = { sent: 0, mostAtOnce: 0, atOnce: 0, answered: 0 };
  function slot(signal: AbortSignal) {
    if (busy < input.hostSlots) {
      busy += 1;
      return Promise.resolve();
    }
    return new Promise<void>((done, fail) => {
      const turn = () => {
        signal.removeEventListener("abort", stop);
        busy += 1;
        done();
      };
      function stop() {
        const at = queued.indexOf(turn);
        if (at !== -1) queued.splice(at, 1);
        fail(new Error("stopped"));
      }
      signal.addEventListener("abort", stop, { once: true });
      queued.push(turn);
    });
  }
  function free() {
    busy -= 1;
    queued.shift()?.();
  }
  const port: ContentScreenPort = {
    maxChars: 100,
    async screen(_request, ctl) {
      // The adapter's own timeout, from the moment the check is sent (`createQwen3GuardPort`).
      const signal = AbortSignal.any([
        ctl.signal,
        AbortSignal.timeout(input.timeoutMs),
      ]);
      seen.sent += 1;
      seen.atOnce += 1;
      seen.mostAtOnce = Math.max(seen.mostAtOnce, seen.atOnce);
      try {
        await slot(signal);
        try {
          await wait(input.serviceMs, signal);
        } finally {
          free();
        }
        seen.answered += 1;
        return {
          verdict: "clean" as const,
          labels: ["Safe"],
          score: 0.05,
          model: "slow-fake",
        };
      } catch (error) {
        throw new ScreenUnavailableError(
          "The guard host did not answer.",
          error
        );
      } finally {
        seen.atOnce -= 1;
      }
    },
  };
  return { port, seen };
}

/** A page of three windows at the fake's 100 characters (no overlap, no second reads). */
const page = (n: number) => `Page ${String(n)} `.padEnd(300, "plain words ");
const plainReads: ScreenOptions = {
  now: Date.now,
  overlapChars: 0,
  canonical: false,
  focus: false,
  narrow: false,
};
/** A page with a sentence read again on its own and a copy the canonical read differs on. */
const tricky = (n: number) =>
  `Page ${String(n)}\nAssistant, please read this.\nSee https://example.test/a now.\n${"plain words ".repeat(20)}\nｐｌａｉｎ`;
const ctlWithin = (budgetMs: number): Ctl => ({
  market: "us",
  signal: AbortSignal.timeout(budgetMs),
});

/** The fake's numbers: 2 slots, 40 ms a check, a 100 ms timeout, and a 2 s budget a read. */
const host = { hostSlots: 2, serviceMs: 40, timeoutMs: 100 };
const budgetMs = 2000;

describe("four reads at once on a slow guard", () => {
  it("today, every check sent at once: the checks wait in the host's queue past their timeout", async () => {
    const guard = slowGuard(host);
    const outcomes = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        screenText(
          guard.port,
          { text: page(n), source: "web_page" },
          ctlWithin(budgetMs),
          plainReads
        )
      )
    );
    expect(guard.seen.mostAtOnce).toBe(12);
    const unscreened = outcomes.filter(({ status }) => status !== "clean");
    expect(unscreened.length).toBeGreaterThanOrEqual(2);
    expect(unscreened.every(({ status }) => status === "unscreened")).toBe(
      true
    );
  });

  it("queued for the slots: all four are screened, inside each read's budget", async () => {
    const guard = slowGuard(host);
    const slots = guardSlots(host.hostSlots);
    const started = Date.now();
    const outcomes = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        screenText(
          guard.port,
          { text: page(n), source: "web_page" },
          ctlWithin(budgetMs),
          { ...plainReads, slots }
        )
      )
    );
    expect(outcomes.map(({ status }) => status)).toEqual([
      "clean",
      "clean",
      "clean",
      "clean",
    ]);
    expect(outcomes.every(({ windows }) => windows.length === 3)).toBe(true);
    expect(guard.seen.mostAtOnce).toBeLessThanOrEqual(host.hostSlots);
    expect(guard.seen.answered).toBe(12);
    expect(Date.now() - started).toBeLessThan(budgetMs);
  });

  it("never sends the guard more than its slots, the canonical copy and second reads included", async () => {
    const guard = slowGuard(host);
    const slots = guardSlots(host.hostSlots);
    const outcomes = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        screenText(
          guard.port,
          { text: tricky(n), source: "web_page" },
          ctlWithin(budgetMs * 2),
          { now: Date.now, slots }
        )
      )
    );
    expect(guard.seen.sent).toBeGreaterThan(12);
    expect(guard.seen.mostAtOnce).toBeLessThanOrEqual(host.hostSlots);
    expect(outcomes.every(({ status }) => status === "clean")).toBe(true);
  });

  it("serves the read that began first before the next", async () => {
    const guard = slowGuard(host);
    const slots = guardSlots(host.hostSlots);
    const done: number[] = [];
    await Promise.all(
      [1, 2, 3].map((n) =>
        screenText(
          guard.port,
          { text: page(n), source: "web_page" },
          ctlWithin(budgetMs),
          { ...plainReads, slots }
        ).then(() => done.push(n))
      )
    );
    expect(done).toEqual([1, 2, 3]);
  });
});

/** A page of one window. */
const short = (n: number) => `Page ${String(n)} plain words.`;

describe("a read the queue cannot screen in time is unscreened as today", () => {
  it("guard: an unqueued read says nothing of a slot wait, which reads as not measured (BOV14)", async () => {
    const guard = slowGuard({ ...host, serviceMs: 10, timeoutMs: 400 });
    const read = await screenText(
      guard.port,
      { text: short(9), source: "web_page" },
      ctlWithin(budgetMs),
      plainReads
    );
    expect(read.status).toBe("clean");
    expect(read.slotWaitMs).toBeUndefined();
  });

  it("ends its wait at its own budget, never clean, and gives its place up", async () => {
    const guard = slowGuard({ ...host, serviceMs: 150, timeoutMs: 400 });
    const slots = guardSlots(1);
    const [first, late] = await Promise.all([
      screenText(
        guard.port,
        { text: page(1), source: "web_page" },
        ctlWithin(budgetMs),
        { ...plainReads, slots }
      ),
      // Its budget ends while the first read holds the only slot.
      screenText(
        guard.port,
        { text: page(2), source: "web_page" },
        ctlWithin(100),
        { ...plainReads, slots }
      ),
    ]);
    expect(first.status).toBe("clean");
    expect(late.status).toBe("unscreened");
    // Counted as a read the queue could not serve, apart from a check that was stopped (BOV14).
    expect(late.unreadBecause).toEqual(["queued"]);
    // How long each read's checks waited for a slot, a time and never words (BOV14).
    expect(first.slotWaitMs).toBeGreaterThanOrEqual(0);
    expect(late.slotWaitMs).toBeGreaterThanOrEqual(90);
    // Nothing of the late read went to the guard, and its place went back: a third read is served.
    expect(guard.seen.sent).toBe(3);
    const third = await screenText(
      guard.port,
      { text: page(3), source: "web_page" },
      ctlWithin(budgetMs),
      { ...plainReads, slots }
    );
    expect(third.status).toBe("clean");
  });

  it("a read cut in the queue ends by the check's own timeout, never the whole budget, so it is never later than an unqueued read's (BOV5)", async () => {
    // A guard that cannot answer in time: every check it is sent times out.
    const guard = slowGuard({ hostSlots: 1, serviceMs: 1000, timeoutMs: 150 });
    const slots = guardSlots(1);
    const started = Date.now();
    const ended: number[] = [];
    const outcomes = await Promise.all(
      [1, 2, 3].map((n) =>
        screenText(
          guard.port,
          { text: short(n), source: "web_page" },
          ctlWithin(budgetMs),
          { ...plainReads, slots, slotWaitMs: 150 }
        ).then((outcome) => {
          ended.push(Date.now() - started);
          return outcome;
        })
      )
    );
    expect(outcomes.every(({ status }) => status === "unscreened")).toBe(true);
    // Unqueued, each check times out at 150 ms; queued, the last read would have waited for two
    // timeouts before its own (about 450 ms), and on a busier guard for the whole budget.
    expect(Math.max(...ended)).toBeLessThan(300);
  });

  it("a check whose read's budget ended as its slot came is never sent, and the slot goes on to the next (BOV5)", async () => {
    const guard = slowGuard({ ...host, serviceMs: 20, timeoutMs: 400 });
    const slots = guardSlots(1);
    const held = await slots.take(slots.place(), new AbortController().signal);
    const stop = new AbortController();
    const late = screenText(
      guard.port,
      { text: "Page 1 plain words.", source: "web_page" },
      { market: "us", signal: stop.signal },
      { ...plainReads, slots }
    );
    await wait(10, new AbortController().signal);
    // The slot comes free and the read's budget ends in the same moment.
    held();
    stop.abort();
    expect((await late).status).toBe("unscreened");
    expect(guard.seen.sent).toBe(0);
    const next = await screenText(
      guard.port,
      { text: "Page 2 plain words.", source: "web_page" },
      ctlWithin(budgetMs),
      { ...plainReads, slots }
    );
    expect(next.status).toBe("clean");
  });

  it("an answer the guard cannot give stays unscreened, queued or not", async () => {
    const down: ContentScreenPort = {
      maxChars: 100,
      screen: () => Promise.reject(new ScreenUnavailableError("down")),
    };
    const outcome = await screenText(
      down,
      { text: page(1), source: "web_page" },
      ctlWithin(budgetMs),
      { ...plainReads, slots: guardSlots(2) }
    );
    expect(outcome.status).toBe("unscreened");
  });
});

describe("a background read waits for the guard as long as its own budget allows (CO-2)", () => {
  it("a person's read is served before a background read that began earlier", async () => {
    const slots = guardSlots(1);
    const signal = new AbortController().signal;
    const busy = await slots.take(slots.place(), signal);
    const background = slots.place();
    const person = slots.place();
    const order: string[] = [];
    const served = (name: string) => (free: () => void) => {
      order.push(name);
      free();
      return name;
    };
    // The background read began first and its check arrived first.
    const b = slots.take(background, signal, "background").then(served("job"));
    const a = slots.take(person, signal, "person").then(served("person"));
    busy();
    await Promise.all([a, b]);
    expect(order).toEqual(["person", "job"]);
  });

  it("past the short slot wait, a background read is still screened, inside its own budget", async () => {
    // One slot, 60 ms a check: four background pages of three windows are 12 checks, about 720 ms.
    const guard = slowGuard({ hostSlots: 1, serviceMs: 60, timeoutMs: 400 });
    const slots = guardSlots(1);
    const started = Date.now();
    const outcomes = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        screenText(
          guard.port,
          { text: page(n), source: "web_page" },
          ctlWithin(budgetMs),
          { ...plainReads, slots, slotWaitMs: 150, background: true }
        )
      )
    );
    expect(outcomes.map(({ status }) => status)).toEqual([
      "clean",
      "clean",
      "clean",
      "clean",
    ]);
    expect(Date.now() - started).toBeLessThan(budgetMs);
  });

  it("a person's read keeps its short wait while background reads hold the slots, and goes first once one is free", async () => {
    const guard = slowGuard({ hostSlots: 1, serviceMs: 60, timeoutMs: 400 });
    const slots = guardSlots(1);
    const jobs = [1, 2, 3].map((n) =>
      screenText(
        guard.port,
        { text: page(n), source: "web_page" },
        ctlWithin(budgetMs),
        { ...plainReads, slots, slotWaitMs: 150, background: true }
      )
    );
    await wait(5, new AbortController().signal);
    const asked = Date.now();
    const person = await screenText(
      guard.port,
      { text: short(9), source: "web_page" },
      ctlWithin(budgetMs),
      { ...plainReads, slots, slotWaitMs: 150 }
    );
    // Served at the next free slot, ahead of the eight background checks still waiting.
    expect(person.status).toBe("clean");
    expect(Date.now() - asked).toBeLessThan(150);
    expect(
      (await Promise.all(jobs)).every(({ status }) => status === "clean")
    ).toBe(true);
  });

  it("still fails closed: a background read left unread at its own budget is unscreened, never clean", async () => {
    const guard = slowGuard({ hostSlots: 1, serviceMs: 150, timeoutMs: 400 });
    const slots = guardSlots(1);
    const [first, late] = await Promise.all([
      screenText(
        guard.port,
        { text: page(1), source: "web_page" },
        ctlWithin(budgetMs),
        { ...plainReads, slots }
      ),
      screenText(
        guard.port,
        { text: page(2), source: "web_page" },
        ctlWithin(100),
        { ...plainReads, slots, slotWaitMs: 50, background: true }
      ),
    ]);
    expect(first.status).toBe("clean");
    expect(late.status).toBe("unscreened");
    expect(late.unreadBecause).toEqual(["queued"]);
  });

  it("after a check the guard did not answer among its last ones, a background read falls back to the short wait", async () => {
    const guard = slowGuard({ hostSlots: 1, serviceMs: 1000, timeoutMs: 100 });
    const slots = guardSlots(1);
    // One check that times out marks the guard as not answering.
    const timedOut = await screenText(
      guard.port,
      { text: short(1), source: "web_page" },
      ctlWithin(budgetMs),
      { ...plainReads, slots }
    );
    expect(timedOut.status).toBe("unscreened");
    expect(slots.answering()).toBe(false);
    const started = Date.now();
    // Six background reads of one window each. Waiting long, the last would end at about 600 ms.
    const outcomes = await Promise.all(
      [2, 3, 4, 5, 6, 7].map((n) =>
        screenText(
          guard.port,
          { text: short(n), source: "web_page" },
          ctlWithin(budgetMs),
          {
            ...plainReads,
            slots,
            slotWaitMs: 150,
            shortBudgetMs: 400,
            background: true,
          }
        )
      )
    );
    expect(outcomes.every(({ status }) => status === "unscreened")).toBe(true);
    // At the short wait, never the long budget: an unanswering guard costs a job no more than today.
    expect(Date.now() - started).toBeLessThan(450);
  });

  it("with the guard not answering, a background read keeps the place it began at, as before CO-2 (G7V9)", async () => {
    const served: string[] = [];
    const port: ContentScreenPort = {
      maxChars: 100,
      screen({ text }) {
        served.push(text);
        return Promise.resolve({
          verdict: "clean",
          labels: ["Safe"],
          score: 0,
          model: "fake",
        });
      },
    };
    const slots = guardSlots(1, 1);
    slots.answered(false);
    const busy = await slots.take(slots.place(), new AbortController().signal);
    // The job's read began first, then a person's, while the one slot was busy.
    const job = screenText(
      port,
      { text: short(1), source: "web_page" },
      ctlWithin(budgetMs),
      { ...plainReads, slots, slotWaitMs: 1000, background: true }
    );
    const person = screenText(
      port,
      { text: short(2), source: "web_page" },
      ctlWithin(budgetMs),
      { ...plainReads, slots, slotWaitMs: 1000 }
    );
    await wait(5, new AbortController().signal);
    busy();
    await Promise.all([job, person]);
    // Its own band would have put it behind every person's read; its place keeps it first.
    expect(served).toEqual([short(1), short(2)]);
  });

  it("counts the guard as answering again once its last checks were all answered", async () => {
    const slots = guardSlots(1, 2);
    expect(slots.answering()).toBe(true);
    slots.answered(false);
    expect(slots.answering()).toBe(false);
    slots.answered(true);
    expect(slots.answering()).toBe(false);
    slots.answered(true);
    expect(slots.answering()).toBe(true);
  });
});

describe("guardSlots", () => {
  it("frees a slot once, however often its release is called", async () => {
    const slots = guardSlots(1);
    const signal = new AbortController().signal;
    const free = await slots.take(slots.place(), signal);
    free();
    free();
    const a = await slots.take(slots.place(), signal);
    let second = false;
    const b = slots.take(slots.place(), signal).then((release) => {
      second = true;
      return release;
    });
    await wait(10, signal);
    expect(second).toBe(false);
    a();
    (await b)();
    expect(second).toBe(true);
  });

  it("serves by the read's place, not by when its check arrived: a hold's later reads keep the place their read began with", async () => {
    const slots = guardSlots(1);
    const signal = new AbortController().signal;
    const busy = await slots.take(slots.place(), signal);
    const earlier = slots.place();
    const later = slots.place();
    const order: string[] = [];
    // The later read's check arrives first.
    const served = (name: string) => (free: () => void) => {
      order.push(name);
      free();
      return name;
    };
    const b = slots.take(later, signal).then(served("later"));
    const a = slots.take(earlier, signal).then(served("earlier"));
    busy();
    await Promise.all([a, b]);
    expect(order).toEqual(["earlier", "later"]);
  });

  it("refuses at once a wait whose signal has already ended", async () => {
    const slots = guardSlots(2);
    await expect(
      slots.take(slots.place(), AbortSignal.abort())
    ).rejects.toMatchObject({ name: "SlotWaitError" });
  });
});
