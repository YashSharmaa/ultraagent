/**
 * The quota window under seeded schedules of its own (the LQC cold check): arrivals of every size
 * and class on a few accounts, some stopped by their caller, some with a deadline, and Google's word
 * that a minute is spent, on a clock the test moves. Whatever the schedule, the window holds:
 *
 * - no 60 s ever holds more than the window's units, but for one request larger than the window
 *   going alone into an empty one, and a background request never takes past the window less what
 *   of the reserve a person's own has not spent in it;
 * - within a class, those that go go in the order they asked;
 * - every request goes or is refused, and a refused one is refused before its deadline, never left
 *   asleep past it; one its caller stopped ends when it was stopped;
 * - a person's own never goes after a background request that asked after it, nor after one that
 *   was still waiting when it asked;
 * - nothing goes in a minute the vendor said was spent.
 */
import { describe, expect, it } from "vitest";
import { QuotaWindow } from "@core/ports/pacing";
import type { QuotaTurn } from "@core/ports/pacing";

/** A small seeded generator (mulberry32), so a failing schedule can be run again by its seed. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Lets every promise the last timer settled run its course. */
const drain = () => new Promise((resolve) => setImmediate(resolve));

/** A clock whose timers fire only as the test moves it, in the order they are due. */
function simulatedClock() {
  let now = 0;
  let order = 0;
  const timers: { at: number; order: number; fire: () => void }[] = [];
  const schedule = (at: number, fire: () => void) => {
    const timer = { at, order: (order += 1), fire };
    timers.push(timer);
    return timer;
  };
  return {
    now: () => now,
    schedule,
    wait: (ms: number, stop: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        if (stop.aborted) {
          reject(new Error("aborted"));
          return;
        }
        const onAbort = () => {
          const at = timers.indexOf(timer);
          if (at !== -1) timers.splice(at, 1);
          reject(new Error("aborted"));
        };
        const timer = schedule(now + ms, () => {
          stop.removeEventListener("abort", onAbort);
          resolve();
        });
        stop.addEventListener("abort", onAbort, { once: true });
      }),
    /** Runs every timer due by `end`, each after the last one's work has settled. */
    async runTo(end: number) {
      await drain();
      for (;;) {
        const next = timers
          .filter((timer) => timer.at <= end)
          .toSorted((a, b) => a.at - b.at || a.order - b.order)[0];
        if (next === undefined) break;
        timers.splice(timers.indexOf(next), 1);
        now = Math.max(now, next.at);
        next.fire();
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each timer's work settles before the next fires.
        await drain();
      }
      now = Math.max(now, end);
      await drain();
    },
    pending: () => timers.length,
  };
}

interface Asked {
  readonly id: number;
  readonly key: string;
  readonly units: number;
  readonly turn: QuotaTurn;
  readonly at: number;
  readonly deadlineAt: number | undefined;
  readonly stopAt: number | undefined;
  /** When it asked, in the order events happened. */
  asked?: number;
  /** In the order events happened, across every request. */
  ended?: {
    readonly how: "went" | "refused" | "stopped";
    readonly at: number;
    readonly seq: number;
  };
}

const windowMs = 60_000;
const units = 5400;
const reserve = 600;

/** One seeded schedule, run to its end, with every request's ending. */
async function runSchedule(seed: number) {
  const random = seeded(seed);
  const time = simulatedClock();
  const quota = new QuotaWindow(
    { units, windowMs, reserve },
    time.now,
    time.wait
  );
  const keys = ["account-1", "account-2", "account-3"];
  const sizes = [5, 20, 20, 20, 20, 20, 20, 60, 100, 505, 605];
  const asked: Asked[] = [];
  const refusals: { key: string; from: number; until: number }[] = [];
  let seq = 0;
  let at = 0;
  const horizon = 240_000;
  while (at < horizon) {
    // Bursts and lulls: a count's reads come close together, a person's own now and then.
    at +=
      random() < 0.7 ? Math.floor(random() * 40) : Math.floor(random() * 6000);
    const key = keys[Math.floor(random() * keys.length)] ?? "account-1";
    const turn: QuotaTurn = random() < 0.2 ? "person" : "background";
    // Now and then one as large as the window or larger, which goes alone.
    const size =
      random() < 0.02
        ? random() < 0.5
          ? 5000
          : 6000
        : (sizes[Math.floor(random() * sizes.length)] ?? 20);
    const deadlineAt =
      random() < 0.5 ? at + Math.floor(random() * 90_000) : undefined;
    const stopAt =
      random() < 0.1 ? at + Math.floor(random() * 30_000) : undefined;
    const request: Asked = {
      id: asked.length,
      key,
      units: size,
      turn,
      at,
      deadlineAt,
      stopAt,
    };
    asked.push(request);
    time.schedule(at, () => {
      const stop = new AbortController();
      if (stopAt !== undefined)
        time.schedule(stopAt, () => {
          stop.abort();
        });
      request.asked = seq += 1;
      void quota.take(key, size, stop.signal, deadlineAt, turn).then(
        () => {
          request.ended = { how: "went", at: time.now(), seq: (seq += 1) };
          return request.ended;
        },
        (cause: unknown) => {
          request.ended = {
            how:
              cause instanceof Error && /deadline/u.test(cause.message)
                ? "refused"
                : "stopped",
            at: time.now(),
            seq: (seq += 1),
          };
          return request.ended;
        }
      );
    });
    // Now and then Google says a minute is spent, until the next whole minute.
    if (random() < 0.01) {
      const from = at;
      const until = Math.floor(from / windowMs) * windowMs + windowMs;
      time.schedule(from, () => {
        refusals.push({ key, from: time.now(), until });
        quota.refusedUntil(key, until);
      });
    }
  }
  // Long enough for every request without a deadline to have gone.
  await time.runTo(horizon + 40 * windowMs);
  return { asked, refusals, pending: time.pending() };
}

function check(seed: number, run: Awaited<ReturnType<typeof runSchedule>>) {
  const problems: string[] = [];
  const went = run.asked.filter((request) => request.ended?.how === "went");
  for (const request of run.asked) {
    const { ended } = request;
    if (ended === undefined) {
      problems.push(`#${String(request.id)} never ended`);
      continue;
    }
    if (ended.how === "went" && request.deadlineAt !== undefined) {
      if (ended.at >= request.deadlineAt) {
        problems.push(
          `#${String(request.id)} went at ${String(ended.at)}, past its deadline`
        );
      }
    }
    if (ended.how === "refused") {
      if (request.deadlineAt === undefined) {
        problems.push(`#${String(request.id)} was refused with no deadline`);
      } else if (ended.at >= request.deadlineAt) {
        problems.push(
          `#${String(request.id)} was refused only at its deadline`
        );
      }
    }
    if (ended.how === "stopped" && ended.at !== request.stopAt) {
      problems.push(
        `#${String(request.id)} stopped at ${String(ended.at)}, not when its caller stopped (${String(request.stopAt)})`
      );
    }
  }
  for (const request of went) {
    const at = request.ended?.at ?? 0;
    const held = went.filter(
      (other) =>
        other.key === request.key &&
        (other.ended?.at ?? 0) > at - windowMs &&
        (other.ended?.seq ?? 0) <= (request.ended?.seq ?? 0)
    );
    const used = held.reduce((sum, other) => sum + other.units, 0);
    const alone = held.length === 1;
    if (!alone && used > units) {
      problems.push(
        `#${String(request.id)} took the window to ${String(used)} at ${String(at)}`
      );
    }
    if (!alone && request.turn === "background") {
      const theirs = held
        .filter((other) => other.turn === "person")
        .reduce((sum, other) => sum + other.units, 0);
      const room = units - Math.max(0, reserve - theirs);
      if (used > room) {
        problems.push(
          `background #${String(request.id)} took the window to ${String(used)} of ${String(room)} at ${String(at)}`
        );
      }
    }
    for (const refusal of run.refusals) {
      if (
        refusal.key === request.key &&
        at >= refusal.from &&
        at < refusal.until &&
        // A request already let go in the same instant as the refusal is not held by it.
        !(at === refusal.from)
      ) {
        problems.push(
          `#${String(request.id)} went at ${String(at)}, in a minute refused until ${String(refusal.until)}`
        );
      }
    }
  }
  for (const first of went) {
    for (const second of went) {
      if (first.key !== second.key || first.id >= second.id) continue;
      const before = (first.ended?.seq ?? 0) < (second.ended?.seq ?? 0);
      if (first.turn === second.turn && !before) {
        problems.push(
          `${first.turn} #${String(first.id)} asked before #${String(second.id)} but went after it`
        );
      }
      if (first.turn === "person" && second.turn === "background" && !before) {
        problems.push(
          `person #${String(first.id)} went after background #${String(second.id)}, which asked after it`
        );
      }
    }
  }
  // A person's own goes ahead of every background request still waiting when it asked.
  for (const person of went.filter((request) => request.turn === "person")) {
    for (const background of went.filter(
      (request) => request.turn === "background" && request.key === person.key
    )) {
      const waiting =
        (background.asked ?? 0) < (person.asked ?? 0) &&
        (background.ended?.seq ?? 0) > (person.asked ?? 0);
      if (waiting && (background.ended?.seq ?? 0) < (person.ended?.seq ?? 0)) {
        problems.push(
          `person #${String(person.id)} went after background #${String(background.id)}, which was waiting when it asked`
        );
      }
    }
  }
  return problems.map((problem) => `seed ${String(seed)}: ${problem}`);
}

const seeds = Array.from({ length: 24 }, (_, index) => 1000 + index * 7919);

describe("a quota window under seeded schedules (LQC cold check)", () => {
  it("holds every rule on every schedule, and the schedules made it wait and refuse", async () => {
    let waited = 0;
    let refused = 0;
    for (const seed of seeds) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One schedule at a time, on its own clock.
      const run = await runSchedule(seed);
      expect(check(seed, run)).toEqual([]);
      expect(run.pending).toBe(0);
      expect(run.asked.length).toBeGreaterThan(150);
      waited += run.asked.filter(
        (request) =>
          request.ended?.how === "went" && request.ended.at > request.at
      ).length;
      refused += run.asked.filter(
        (request) => request.ended?.how === "refused"
      ).length;
    }
    expect(waited).toBeGreaterThan(500);
    expect(refused).toBeGreaterThan(200);
  }, 120_000);
});
