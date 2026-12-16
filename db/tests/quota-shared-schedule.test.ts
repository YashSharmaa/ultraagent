/**
 * One account's quota kept by three processes together (decisions GQS1 to GQS8), on real Postgres
 * (PGlite, with the repository's migrations) through the ledger the server uses, under seeded
 * schedules: arrivals of every size and class on two accounts, each in one of three processes whose
 * clocks are seconds apart, some stopped by their caller, some with a deadline, Google's word that
 * a minute is spent, one process that dies partway, and a store that fails or hangs for a while.
 * Whatever the schedule:
 *
 * - no 60 s holds more than the window, but for one request larger than the window going alone
 *   into an empty one, and a background request never takes past the window less what of the
 *   reserve a person's own has not spent in it; while the store is out, a person's own goes on its
 *   process's own record, at most the reserve a minute in each process, and nothing else goes;
 * - within a class, those that go go in the order they asked, in whichever process;
 * - a person's own never goes after a background request that asked after it, nor after one,
 *   in any process, that was still waiting when it asked;
 * - every request of a live process goes or is refused, and a refused one before its deadline;
 *   one its caller stopped ends when it was stopped; the line a dead process left goes on;
 * - nothing goes in a minute the vendor said was spent.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { QuotaTurn } from "@core/ports/pacing";
import {
  QuotaStoreDownError,
  SharedQuotaWindow,
} from "@core/ports/quota-shared";
import type { QuotaLedger } from "@core/ports/quota-shared";
import { requestWindows } from "@db/schema/request-windows";
import { createQuotaLedger } from "@db/services/quota-ledger";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
}, 120_000);

afterAll(async () => {
  await client.close();
});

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

/** Lets every promise the last timer settled run its course, the store's own work included. */
async function drain() {
  for (let round = 0; round < 3; round += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each round lets the last one's work settle.
    await new Promise((resolve) => setImmediate(resolve));
  }
}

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

type Ending = "went" | "refused" | "stopped" | "store";

interface Asked {
  readonly id: number;
  readonly process: number;
  readonly key: string;
  readonly units: number;
  readonly turn: QuotaTurn;
  readonly at: number;
  /** On the true clock; the process was handed it on its own. */
  readonly deadlineAt: number | undefined;
  readonly stopAt: number | undefined;
  asked?: number;
  ended?: { readonly how: Ending; readonly at: number; readonly seq: number };
}

const windowMs = 60_000;
const units = 5400;
const reserve = 735;
/** Each process's clock against the store's: seconds apart, both ways. */
const skews = [0, 3200, -2700];

const never = () => new Promise<never>(() => undefined);

/** One seeded schedule on three processes sharing one store, run to its end. */
async function runSchedule(seed: number) {
  await database.delete(requestWindows);
  const random = seeded(seed);
  const time = simulatedClock();
  const horizon = 180_000;
  // One process dies partway; the store is out for a while, failing or hanging by the seed.
  const deadProcess = Math.floor(random() * 3);
  const diesAt = 40_000 + Math.floor(random() * 60_000);
  const outFrom = 100_000 + Math.floor(random() * 40_000);
  const outUntil = outFrom + 8000 + Math.floor(random() * 12_000);
  const storeHangs = seed % 2 === 1;
  const storeOut = () => time.now() >= outFrom && time.now() < outUntil;
  const dead = (process: number) =>
    process === deadProcess && time.now() >= diesAt;
  const outages: string[] = [];
  const quotas = skews.map((skew, process) => {
    const shared = createQuotaLedger(database, {
      clock: time.now,
      onOutage: (state) => outages.push(`${String(process)}:${state}`),
    });
    const through =
      <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
      (...args: A): Promise<R> => {
        if (dead(process)) return never();
        if (storeOut()) {
          return storeHangs
            ? never()
            : Promise.reject(new Error("the store is out"));
        }
        return call(...args);
      };
    const ledger: QuotaLedger = {
      look: through((ask: Parameters<QuotaLedger["look"]>[0]) =>
        shared.look(ask)
      ),
      leave: through((name: string, key: string) => shared.leave(name, key)),
      refuse: through((...args: Parameters<QuotaLedger["refuse"]>) =>
        shared.refuse(...args)
      ),
      onOutage: shared.onOutage,
    };
    return new SharedQuotaWindow(
      "gmail",
      { units, windowMs, reserve },
      () => time.now() + skew,
      ledger,
      (ms, stop) => (dead(process) ? never() : time.wait(ms, stop))
    );
  });
  const keys = ["account-1", "account-2"];
  const sizes = [5, 20, 20, 20, 20, 20, 20, 60, 100, 505, 605];
  const asked: Asked[] = [];
  const refusals: { key: string; from: number; until: number }[] = [];
  let seq = 0;
  let at = 0;
  while (at < horizon) {
    // Bursts and lulls: a count's reads come close together, a person's own now and then.
    at +=
      random() < 0.85 ? Math.floor(random() * 40) : Math.floor(random() * 6000);
    const process = Math.floor(random() * 3);
    const key = keys[Math.floor(random() * keys.length)] ?? "account-1";
    const turn: QuotaTurn = random() < 0.2 ? "person" : "background";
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
      process,
      key,
      units: size,
      turn,
      at,
      deadlineAt,
      stopAt,
    };
    asked.push(request);
    const quota = quotas[process];
    const skew = skews[process] ?? 0;
    time.schedule(at, () => {
      if (dead(process) || quota === undefined) return;
      const stop = new AbortController();
      if (stopAt !== undefined)
        time.schedule(stopAt, () => {
          stop.abort();
        });
      request.asked = seq += 1;
      void quota
        .take(
          key,
          size,
          stop.signal,
          deadlineAt === undefined ? undefined : deadlineAt + skew,
          turn
        )
        .then(
          () => {
            request.ended = { how: "went", at: time.now(), seq: (seq += 1) };
            return request.ended;
          },
          (cause: unknown) => {
            request.ended = {
              how:
                cause instanceof QuotaStoreDownError
                  ? "store"
                  : cause instanceof Error && /deadline/u.test(cause.message)
                    ? "refused"
                    : "stopped",
              at: time.now(),
              seq: (seq += 1),
            };
            return request.ended;
          }
        );
    });
    if (random() < 0.01) {
      const from = at;
      const until = Math.floor(from / windowMs) * windowMs + windowMs;
      time.schedule(from, () => {
        if (dead(process)) return;
        refusals.push({ key, from: time.now(), until });
        // Google's next whole minute, on the clock of the process Google answered.
        quotas[process]?.refusedUntil(key, until + (skews[process] ?? 0));
      });
    }
  }
  await time.runTo(horizon + 40 * windowMs);
  return {
    asked,
    refusals,
    pending: time.pending(),
    deadProcess,
    diesAt,
    outFrom,
    outUntil,
    outages,
  };
}

function check(seed: number, run: Awaited<ReturnType<typeof runSchedule>>) {
  const problems: string[] = [];
  const living = (request: Asked) =>
    request.process !== run.deadProcess || request.at < run.diesAt;
  const went = run.asked.filter((request) => request.ended?.how === "went");
  const out = (moment: number) =>
    moment >= run.outFrom && moment < run.outUntil;
  // Out, or resting after its last failure (a hung look's 1 s, then 5 s without the store).
  const onOwnRecord = (moment: number) =>
    moment >= run.outFrom && moment < run.outUntil + 6000;
  for (const request of run.asked) {
    const { ended } = request;
    if (ended === undefined) {
      // A request still waiting when its process died never ends, as nothing of it runs.
      if (request.process !== run.deadProcess) {
        problems.push(`#${String(request.id)} never ended`);
      }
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
    if (
      ended.how === "store" &&
      request.turn === "person" &&
      request.units <= reserve
    ) {
      problems.push(`person #${String(request.id)} failed on the store`);
    }
    if (ended.how === "stopped" && ended.at !== request.stopAt) {
      problems.push(
        `#${String(request.id)} stopped at ${String(ended.at)}, not when its caller stopped (${String(request.stopAt)})`
      );
    }
    if (
      ended.how === "went" &&
      request.turn === "background" &&
      out(ended.at)
    ) {
      problems.push(
        `background #${String(request.id)} went at ${String(ended.at)} while the store was out`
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
    // A person's own that went on its process's own record while the store was out.
    const onOwn = held.some((other) => onOwnRecord(other.ended?.at ?? 0));
    const ceiling = onOwn ? units + skews.length * reserve : units;
    if (!alone && used > ceiling) {
      problems.push(
        `#${String(request.id)} took the window to ${String(used)} of ${String(ceiling)} at ${String(at)}`
      );
    }
    if (!alone && !onOwn && request.turn === "background") {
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
        at > refusal.from &&
        at < refusal.until &&
        !onOwnRecord(at) &&
        // A refusal met while the store was out reaches the others within one rest of its return.
        !(onOwnRecord(refusal.from) && at < run.outUntil + 6000 + 5000)
      ) {
        problems.push(
          `#${String(request.id)} went at ${String(at)}, in a minute refused until ${String(refusal.until)}`
        );
      }
    }
  }
  // What a person's own spent on its process's own record, in any 60 s: at most the reserve.
  for (const request of went) {
    const at = request.ended?.at ?? 0;
    if (!out(at)) continue;
    const own = went
      .filter(
        (other) =>
          other.process === request.process &&
          other.key === request.key &&
          out(other.ended?.at ?? 0) &&
          (other.ended?.at ?? 0) > at - windowMs &&
          (other.ended?.seq ?? 0) <= (request.ended?.seq ?? 0)
      )
      .reduce((sum, other) => sum + other.units, 0);
    if (own > reserve) {
      problems.push(
        `process ${String(request.process)} spent ${String(own)} on its own record by #${String(request.id)} while the store was out`
      );
    }
  }
  const settled = went.filter(
    (request) => living(request) && !onOwnRecord(request.ended?.at ?? 0)
  );
  for (const first of settled) {
    for (const second of settled) {
      if (first.key !== second.key || first.at >= second.at) continue;
      const before = (first.ended?.seq ?? 0) < (second.ended?.seq ?? 0);
      if (first.turn === second.turn && !before) {
        problems.push(
          `${first.turn} #${String(first.id)} (process ${String(first.process)}) asked before #${String(second.id)} (process ${String(second.process)}) but went after it`
        );
      }
      if (first.turn === "person" && second.turn === "background" && !before) {
        problems.push(
          `person #${String(first.id)} went after background #${String(second.id)}, which asked after it`
        );
      }
    }
  }
  for (const person of settled.filter((request) => request.turn === "person")) {
    for (const background of settled.filter(
      (request) => request.turn === "background" && request.key === person.key
    )) {
      const waiting =
        (background.asked ?? 0) < (person.asked ?? 0) &&
        (background.ended?.seq ?? 0) > (person.asked ?? 0);
      if (waiting && (background.ended?.seq ?? 0) < (person.ended?.seq ?? 0)) {
        problems.push(
          `person #${String(person.id)} (process ${String(person.process)}) went after background #${String(background.id)} (process ${String(background.process)}), which was waiting when it asked`
        );
      }
    }
  }
  return problems.map((problem) => `seed ${String(seed)}: ${problem}`);
}

/**
 * Eight schedules, and the ones of the wider run (2000 + i x 7919, i 0 to 123) that broke a rule
 * at the cold check (GQS9): a person's own out of order after the store's rest (GQS11), a take past
 * or a refusal at the deadline (GQS12), and a stop heard late while the store hung (GQS13).
 */
const seeds = [
  ...Array.from({ length: 8 }, (_, index) => 2000 + index * 7919),
  89_109,
  136_623,
  160_380,
  168_299,
  263_327,
  295_003,
  326_679,
  564_249,
  754_305,
];

describe("one account's quota kept by three processes on one store (GQS1 to GQS8)", () => {
  it("holds every rule on every schedule, across clocks seconds apart, a process that dies and a store that goes out", async () => {
    let waited = 0;
    let refused = 0;
    let crossed = 0;
    let onStore = 0;
    for (const seed of seeds) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One schedule at a time, on one store.
      const run = await runSchedule(seed);
      expect(check(seed, run)).toEqual([]);
      expect(run.pending).toBe(0);
      expect(run.asked.length).toBeGreaterThan(100);
      // The store's outage was said, and so was its return, by every process that met it.
      expect(run.outages.some((said) => said.endsWith(":down"))).toBe(true);
      expect(run.outages.some((said) => said.endsWith(":back"))).toBe(true);
      waited += run.asked.filter(
        (request) =>
          request.ended?.how === "went" && request.ended.at > request.at
      ).length;
      refused += run.asked.filter(
        (request) => request.ended?.how === "refused"
      ).length;
      onStore += run.asked.filter(
        (request) => request.ended?.how === "store"
      ).length;
      // Requests of one account that went in a process other than the one before it.
      const went = run.asked
        .filter((request) => request.ended?.how === "went")
        .toSorted((a, b) => (a.ended?.seq ?? 0) - (b.ended?.seq ?? 0));
      crossed += went.filter(
        (request, index) =>
          index > 0 && went[index - 1]?.process !== request.process
      ).length;
    }
    expect(waited).toBeGreaterThan(200);
    expect(refused).toBeGreaterThan(50);
    expect(onStore).toBeGreaterThan(0);
    expect(crossed).toBeGreaterThan(200);
  }, 600_000);
});
