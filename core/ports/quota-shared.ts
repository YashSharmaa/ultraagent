/**
 * One account's quota kept across the server's processes (decisions GQS1 to GQS8). The host runs
 * two agent containers and a scheduler, and each kept Gmail's minute in its own memory
 * (`QuotaWindow`), so three could each believe the account had its whole minute. Here the minute
 * lives in the deployment's own Postgres, behind `QuotaLedger`: every request takes its units there
 * in one locked transaction, a request that has to wait stands in one line the store keeps for every
 * process, and each process keeps its own line behind it, so `QuotaWindow`'s rules hold across
 * processes: no 60 s passes the window, a person's own goes ahead of background work wherever it
 * waits, each class goes in the order asked, and no wait is begun that would end past its caller's
 * deadline. `QuotaWindow` stays what a single process or a test uses.
 */
import {
  quotaFits,
  quotaLimitsOf,
  quotaTurnAt,
  QuotaWindow,
  sleep,
} from "./pacing";
import type { QuotaLimits, QuotaSpend, QuotaTurn } from "./pacing";

/** What a window of quota units offers its caller, kept in this process or shared (GQS1). */
export interface QuotaGate {
  take(
    key: string,
    units: number,
    signal: AbortSignal,
    deadlineAt?: number,
    turn?: QuotaTurn
  ): Promise<void>;
  refusedUntil(key: string, at: number): void;
}

/**
 * The shared minute is kept in buckets of a second (GQS3): a take is counted in the bucket of the
 * store's clock it falls in, and stops counting once the window has passed that bucket's end, so
 * any 60 s holds at most the window and a steady count keeps 60 of every 61 seconds' room.
 */
export const quotaBucketMs = 1000;

/** The moment a take at `at` on the store's clock stops counting, less the window. */
export const quotaStampOf = (at: number) =>
  Math.floor(at / quotaBucketMs) * quotaBucketMs + quotaBucketMs;

/** One request standing in a process's line, as that process hands it to the store. */
export interface QuotaWaiting {
  readonly seq: number;
  readonly units: number;
  readonly turn: QuotaTurn;
  /** When it asked on the store's clock, once the store has answered for it. */
  readonly askedAt?: number | undefined;
  /** How long ago it asked on this process's own clock, for one the store has not seen yet. */
  readonly askedAgoMs: number;
}

/** A request another process has waiting in the store's line. */
export interface QuotaHeld {
  readonly units: number;
  readonly turn: QuotaTurn;
  /** When it asked, on the store's clock. */
  readonly askedAt: number;
  readonly process: string;
  readonly seq: number;
}

/** One look at the store's line for the head of a process's own. */
export interface QuotaLookAsk {
  /** The vendor's window, such as `gmail`. */
  readonly name: string;
  /** What the vendor counts by. The store keeps only a digest of it. */
  readonly key: string;
  readonly limits: QuotaLimits;
  /** This process's line for the key, its head first. */
  readonly line: readonly QuotaWaiting[];
  /** How long the head may wait, from now, or none. */
  readonly deadlineInMs?: number | undefined;
  /** A person's own units this process spent while the store was out, counted with this take. */
  readonly carried: number;
}

/** What the store decided for the head: taken, a wait, or no room before its deadline. */
export interface QuotaLookAnswer {
  readonly outcome: "taken" | "wait" | "refused";
  /** The store's clock at the look. */
  readonly now: number;
  /** For a wait, how long until its turn as the line stands. */
  readonly waitMs: number;
  /** What the window holds now, stamped on the store's clock. */
  readonly spends: readonly QuotaSpend[];
  /** What other processes have waiting. */
  readonly others: readonly QuotaHeld[];
  /** Each of the line's requests' place on the store's clock, in the order handed. */
  readonly askedAt: readonly number[];
  /** The store's name for this process, which orders two that asked in the same millisecond. */
  readonly process: string;
}

/**
 * The deployment's shared record of each account's quota (`db/services/quota-ledger.ts`). Each
 * look is atomic in the store; a process that dies holds nothing past `quotaHoldMs`.
 */
export interface QuotaLedger {
  look(ask: QuotaLookAsk): Promise<QuotaLookAnswer>;
  /** This process has nothing waiting on the key any more. */
  leave(name: string, key: string): Promise<void>;
  /** The vendor said the key's quota is spent: nothing more for `inMs` from now. */
  refuse(
    name: string,
    key: string,
    inMs: number,
    limits: QuotaLimits
  ): Promise<void>;
  /** Told once when the store stops answering, and once when it answers again (GQS6). */
  readonly onOutage?: ((state: "down" | "back") => void) | undefined;
}

/**
 * How long a process's place in the shared line lasts unless it looks again: past three of its
 * looks (`quotaPollMs`), so a live waiter never loses it and a dead one's goes within 3 s (GQS5).
 */
export const quotaHoldMs = 3000;
/** The longest a waiting head sleeps before it looks again and renews its place. */
export const quotaPollMs = 1000;
/** A head with room whose turn waits only on another process taking first looks again this soon. */
const quotaNudgeMs = 25;
/** A store that has not answered in this long is out for this request (GQS6). */
const quotaLookTimeoutMs = 1000;
/** After the store failed, how long requests go without it before it is tried again. */
const quotaStoreRestMs = 5000;

const rankOf = (turn: QuotaTurn) => (turn === "person" ? 0 : 1);

/** The shared line's order: a person's own first, then by when it asked, then a fixed tie-break. */
export function quotaOrder(
  a: Pick<QuotaHeld, "turn" | "askedAt" | "process" | "seq">,
  b: Pick<QuotaHeld, "turn" | "askedAt" | "process" | "seq">
) {
  return (
    rankOf(a.turn) - rankOf(b.turn) ||
    a.askedAt - b.askedAt ||
    (a.process < b.process ? -1 : a.process > b.process ? 1 : 0) ||
    a.seq - b.seq
  );
}

/**
 * What the store decides for a process's head, inside its lock (GQS2): its place on the store's
 * clock, and whether it takes now (nothing of another process's ahead of it and room in the window),
 * waits, or is refused for a turn that would come at or past its deadline. A pure reckoning of
 * `QuotaWindow`'s own rules over the shared spends and line.
 */
export function decideQuotaLook(
  state: {
    readonly now: number;
    readonly spends: readonly QuotaSpend[];
    readonly others: readonly QuotaHeld[];
  },
  ask: QuotaLookAsk,
  owner: string
) {
  const limits = quotaLimitsOf(ask.limits);
  // Each request's place: kept once the store has given it, and never ahead of one of its own
  // class that asked before it in the same process.
  const lastOf = new Map<QuotaTurn, number>();
  const askedAt = ask.line.map((waiting) => {
    const at = Math.max(
      waiting.askedAt ?? state.now - Math.max(0, waiting.askedAgoMs),
      lastOf.get(waiting.turn) ?? Number.NEGATIVE_INFINITY
    );
    lastOf.set(waiting.turn, at);
    return at;
  });
  const [head] = ask.line;
  if (head === undefined) {
    return { outcome: "wait" as const, waitMs: quotaPollMs, askedAt };
  }
  const me = { ...head, askedAt: askedAt[0] ?? state.now, process: owner };
  const ahead = state.others
    .filter((held) => quotaOrder(held, me) < 0)
    .toSorted(quotaOrder);
  if (
    ahead.length === 0 &&
    quotaFits(limits, head.units, head.turn, state.spends)
  ) {
    return { outcome: "taken" as const, waitMs: 0, askedAt };
  }
  const turnAt = quotaTurnAt(
    limits,
    state.now,
    state.spends,
    ahead,
    head,
    quotaStampOf
  );
  if (
    ask.deadlineInMs !== undefined &&
    turnAt - state.now >= ask.deadlineInMs
  ) {
    return { outcome: "refused" as const, waitMs: turnAt - state.now, askedAt };
  }
  return {
    outcome: "wait" as const,
    waitMs: Math.max(turnAt - state.now, quotaNudgeMs),
    askedAt,
  };
}

/** The shared store did not answer, so a background request is not sent on a guess (GQS6). */
export class QuotaStoreDownError extends Error {
  constructor() {
    super("The quota's shared store did not answer.");
    this.name = "QuotaStoreDownError";
  }
}

const noRoom = "The quota has no room before the deadline.";

/** A caller that stopped, read afresh each time it is asked. */
const stopped = (signal: AbortSignal) => signal.aborted;

interface SharedWaiter {
  readonly seq: number;
  readonly units: number;
  readonly turn: QuotaTurn;
  readonly askedLocal: number;
  askedAt?: number | undefined;
  wake: AbortController;
}

interface SharedLane {
  readonly queue: SharedWaiter[];
  /** A head's look is out: no other asks until it is back. */
  looking: boolean;
  /** The store may hold places of this process's on the key. */
  posted: boolean;
  /** The store's last answer, and this process's clock when it came. */
  seen?: { readonly answer: QuotaLookAnswer; readonly localAt: number };
}

/**
 * `QuotaWindow`'s rules across processes, through `QuotaLedger` (GQS1, GQS2). Each process keeps a
 * line of its own per key, a person's own first and each class in the order asked, and only its
 * head asks the store, handing it the whole line so the store's line holds every request waiting in
 * any process. A request behind the head reckons its turn from the store's last answer and its own
 * line, so a wait that would end past its deadline is never begun. Where the store does not answer
 * (`quotaLookTimeoutMs`), a background request is refused at once and its caller reads it as a
 * request with no answer, and a person's own of at most the reserve goes on this process's own
 * record of the minute, held to the reserve for every minute the store is out (GQS6).
 */
export class SharedQuotaWindow implements QuotaGate {
  readonly #lanes = new Map<string, SharedLane>();
  readonly #name: string;
  readonly #limits: QuotaLimits;
  readonly #now: () => number;
  readonly #ledger: QuotaLedger;
  readonly #wait: (ms: number, signal: AbortSignal) => Promise<void>;
  /** What this process spent, as the store let it go: the record a person's own goes on without it. */
  readonly #local: QuotaWindow;
  /** What a person's own may spend in this process while the store is out: the reserve a minute. */
  readonly #outage: QuotaWindow;
  /** A person's own units spent while the store was out, counted at the next take there. */
  readonly #carried = new Map<string, number>();
  /**
   * Each key the store failed on, and until when its requests go without it (GQS10): kept by the
   * key, so a look that waits past the timeout on one account's lock leaves every other account on
   * the store, and a store out for all of them fails each in its own first look.
   */
  readonly #resting = new Map<string, number>();
  #seq = 0;
  #down = false;

  constructor(
    name: string,
    limits: {
      readonly units: number;
      readonly windowMs: number;
      readonly reserve?: number | undefined;
    },
    now: () => number,
    ledger: QuotaLedger,
    wait: (ms: number, signal: AbortSignal) => Promise<void> = sleep
  ) {
    this.#name = name;
    this.#limits = quotaLimitsOf(limits);
    this.#now = now;
    this.#ledger = ledger;
    this.#wait = wait;
    this.#local = new QuotaWindow(this.#limits, now, wait);
    this.#outage = new QuotaWindow(
      {
        units: Math.max(1, this.#limits.reserve),
        windowMs: this.#limits.windowMs,
      },
      now,
      wait
    );
  }

  #lane(key: string) {
    const held = this.#lanes.get(key);
    if (held) return held;
    const lane: SharedLane = { queue: [], looking: false, posted: false };
    this.#lanes.set(key, lane);
    return lane;
  }

  static #wake(waiters: readonly SharedWaiter[]) {
    for (const waiter of waiters) waiter.wake.abort();
  }

  #storeResting(key: string) {
    return this.#now() < (this.#resting.get(key) ?? Number.NEGATIVE_INFINITY);
  }

  #storeFailed(key: string) {
    this.#resting.set(key, this.#now() + quotaStoreRestMs);
    if (this.#down) return;
    this.#down = true;
    this.#ledger.onOutage?.("down");
  }

  /** The store answered for `key`; it is said to be back once no key rests on its failure. */
  #storeAnswered(key: string) {
    this.#resting.delete(key);
    const now = this.#now();
    for (const [other, until] of this.#resting) {
      if (until <= now) this.#resting.delete(other);
    }
    if (!this.#down || this.#resting.size > 0) return;
    this.#down = false;
    this.#ledger.onOutage?.("back");
  }

  /**
   * The store's answer, or undefined where it failed, took past `quotaLookTimeoutMs`, or its caller
   * stopped first: a stop ends the wait for the store at once, never a second later (GQS4).
   */
  async #timed<T>(
    work: Promise<T>,
    signal?: AbortSignal
  ): Promise<T | undefined> {
    const timer = new AbortController();
    const late = this.#wait(
      quotaLookTimeoutMs,
      signal === undefined
        ? timer.signal
        : AbortSignal.any([timer.signal, signal])
    ).then(
      () => undefined,
      () => undefined
    );
    try {
      return await Promise.race([
        work.then(
          (value) => value,
          () => undefined
        ),
        late,
      ]);
    } finally {
      timer.abort();
    }
  }

  /** The head's look, with its whole line; undefined where the store did not answer. */
  async #look(
    key: string,
    lane: SharedLane,
    me: SharedWaiter,
    deadlineAt: number | undefined,
    signal: AbortSignal
  ) {
    const now = this.#now();
    const line = lane.queue.map((waiter) => ({
      seq: waiter.seq,
      units: waiter.units,
      turn: waiter.turn,
      askedAt: waiter.askedAt,
      askedAgoMs: Math.max(0, now - waiter.askedLocal),
    }));
    const carried = this.#carried.get(key) ?? 0;
    lane.looking = true;
    try {
      const answer = await this.#timed(
        this.#ledger.look({
          name: this.#name,
          key,
          limits: this.#limits,
          line,
          deadlineInMs: deadlineAt === undefined ? undefined : deadlineAt - now,
          carried,
        }),
        signal
      );
      // A caller that stopped while the store was asked ends now; what the store did for it
      // lapses with its places, or is a spend no request makes (GQS5).
      if (stopped(signal)) throw new Error("aborted");
      if (answer === undefined) {
        this.#storeFailed(key);
        return undefined;
      }
      this.#storeAnswered(key);
      for (const [index, sent] of line.entries()) {
        const waiter = lane.queue.find((other) => other.seq === sent.seq);
        if (waiter !== undefined && waiter.askedAt === undefined) {
          waiter.askedAt = answer.askedAt[index];
        }
      }
      if (answer.outcome === "taken") {
        // What the store was handed is counted there; a person's own that went on this process's
        // record while the look was out stays carried to the next take.
        const left = (this.#carried.get(key) ?? 0) - carried;
        if (left > 0) this.#carried.set(key, left);
        else this.#carried.delete(key);
        lane.posted = line.length > 1;
      } else {
        lane.posted = true;
      }
      lane.seen = { answer, localAt: this.#now() };
      // Those behind it reckon again from what the store said.
      SharedQuotaWindow.#wake(lane.queue.filter((waiter) => waiter !== me));
      return answer;
    } finally {
      lane.looking = false;
    }
  }

  /**
   * When a request behind its process's head may take, from the store's last answer: the line
   * ahead of it, other processes' and its own, served first (`quotaTurnAt`), on this process's
   * clock. Undefined before the store has answered for the key.
   */
  #reckon(lane: SharedLane, place: number) {
    const seen = lane.seen;
    const me = lane.queue[place];
    if (seen === undefined || me === undefined) return undefined;
    const offset = seen.answer.now - seen.localAt;
    const owner = seen.answer.process;
    const placeOf = (waiter: SharedWaiter) => ({
      units: waiter.units,
      turn: waiter.turn,
      askedAt: waiter.askedAt ?? waiter.askedLocal + offset,
      process: owner,
      seq: waiter.seq,
    });
    const mine = placeOf(me);
    const ahead = [
      ...seen.answer.others.filter((held) => quotaOrder(held, mine) < 0),
      ...lane.queue.slice(0, place).map(placeOf),
    ].toSorted(quotaOrder);
    return quotaTurnAt(
      this.#limits,
      this.#now(),
      seen.answer.spends.map((spend) => ({
        at: spend.at - offset,
        units: spend.units,
        person: spend.person,
      })),
      ahead,
      me,
      (at) => quotaStampOf(at + offset) - offset
    );
  }

  /**
   * Waits its turn in the shared line until the account's window holds `units` more, then counts
   * them as spent there. A wait that would end at or past `deadlineAt` is not begun. A `person`
   * request goes ahead of every `background` one waiting in any process. Where the store does not
   * answer, a background request throws `QuotaStoreDownError` and a person's own goes on this
   * process's own record (GQS6).
   */
  async take(
    key: string,
    units: number,
    signal: AbortSignal,
    deadlineAt?: number,
    turn: QuotaTurn = "background"
  ): Promise<void> {
    await this.#take(key, units, signal, deadlineAt, turn, this.#now());
  }

  /**
   * `take`, for a request that asked at `askedLocal` on this process's clock: a person's own that
   * waited out the store's rest comes back to its place by when it first asked (GQS11), never
   * behind one that asked while it waited.
   */
  async #take(
    key: string,
    units: number,
    signal: AbortSignal,
    deadlineAt: number | undefined,
    turn: QuotaTurn,
    askedLocal: number
  ): Promise<void> {
    const asked = Math.max(0, units);
    if (this.#storeResting(key)) {
      await this.#withoutStore(
        key,
        asked,
        signal,
        deadlineAt,
        turn,
        askedLocal
      );
      return;
    }
    const lane = this.#lane(key);
    const me: SharedWaiter = {
      seq: (this.#seq += 1),
      units: asked,
      turn,
      askedLocal,
      wake: new AbortController(),
    };
    // A person's own ahead of every background request, and each class by when it asked.
    const behind = lane.queue.findIndex(
      (waiter) =>
        rankOf(waiter.turn) > rankOf(turn) ||
        (rankOf(waiter.turn) === rankOf(turn) && waiter.askedLocal > askedLocal)
    );
    const place = behind === -1 ? lane.queue.length : behind;
    lane.queue.splice(place, 0, me);
    // Those it went ahead of reckon again, and a head it displaced stops asking.
    SharedQuotaWindow.#wake(lane.queue.slice(place + 1));
    let taken = false;
    try {
      for (;;) {
        if (stopped(signal)) throw new Error("aborted");
        // The store failed on this key while it waited: it goes without it, as a new request would,
        // and never sends another look to a store that just did not answer.
        if (this.#storeResting(key)) break;
        const at = lane.queue.indexOf(me);
        let until: number;
        if (at === 0 && !lane.looking) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- Each look depends on the store after the last.
          const answer = await this.#look(key, lane, me, deadlineAt, signal);
          if (answer === undefined) break;
          if (answer.outcome === "taken") {
            taken = true;
            this.#local.note(key, asked, turn);
            return;
          }
          if (answer.outcome === "refused") throw new Error(noRoom);
          until = this.#now() + Math.min(answer.waitMs, quotaPollMs);
        } else {
          const freeAt = at === 0 ? undefined : this.#reckon(lane, at);
          if (
            freeAt !== undefined &&
            deadlineAt !== undefined &&
            freeAt >= deadlineAt
          ) {
            throw new Error(noRoom);
          }
          // The head wakes it when the store has said more, or when the line moves.
          until =
            freeAt !== undefined && freeAt > this.#now()
              ? freeAt
              : this.#now() + quotaPollMs;
        }
        // No wait runs to its caller's deadline (GQS4): a look again or a nudge that would is cut to
        // end just before it, and where no time is left the request is refused, before its deadline.
        if (deadlineAt !== undefined && until >= deadlineAt) {
          if (deadlineAt - 1 <= this.#now()) throw new Error(noRoom);
          until = deadlineAt - 1;
        }
        me.wake = new AbortController();
        try {
          // oxlint-disable-next-line eslint/no-await-in-loop -- Each wait depends on the line after the last.
          await this.#wait(
            Math.max(1, until - this.#now()),
            AbortSignal.any([signal, me.wake.signal])
          );
        } catch (cause) {
          // Their own stop ends it; a wake only has it look again.
          if (stopped(signal)) throw cause;
        }
      }
    } finally {
      const index = lane.queue.indexOf(me);
      if (index !== -1) lane.queue.splice(index, 1);
      SharedQuotaWindow.#wake(lane.queue);
      if (lane.queue.length === 0) {
        if (lane.posted && !taken) {
          // Its place in the store's line goes now, not when it lapses.
          this.#ledger.leave(this.#name, key).catch(() => {
            this.#storeFailed(key);
          });
        }
        if (this.#lanes.get(key) === lane) this.#lanes.delete(key);
      }
    }
    // The loop ends only by a take, a refusal, a stop, or the store not answering.
    await this.#withoutStore(key, asked, signal, deadlineAt, turn, askedLocal);
  }

  /**
   * The store is out (GQS6): background work does not go on a guess, since a count told its reads
   * went unread says it cannot be sure it is whole; a person's own goes on what this process itself
   * spent, held to the reserve a minute while the store is out, and is counted there once it is back.
   */
  async #withoutStore(
    key: string,
    units: number,
    signal: AbortSignal,
    deadlineAt: number | undefined,
    turn: QuotaTurn,
    askedLocal: number
  ) {
    // A person's own larger than the reserve (none of Gmail's is: a whole thread is 120) would pass
    // what this process may spend unseen in a minute, so it waits for the store like the rest.
    if (turn !== "person" || units > this.#limits.reserve) {
      throw new QuotaStoreDownError();
    }
    // No wait on this process's own record runs past the moment the store is tried again: a turn
    // that comes later is asked of the store then, never kept here while the store answers.
    const retryAt = this.#resting.get(key) ?? this.#now();
    const by =
      deadlineAt === undefined ? retryAt : Math.min(deadlineAt, retryAt);
    const onRecord = async (record: QuotaWindow) => {
      try {
        await record.take(key, units, signal, by, "person");
        return true;
      } catch (cause) {
        if (stopped(signal) || by === deadlineAt) throw cause;
        return false;
      }
    };
    // The reserve's own record first, then the window's.
    if ((await onRecord(this.#outage)) && (await onRecord(this.#local))) {
      this.#carried.set(key, (this.#carried.get(key) ?? 0) + units);
      return;
    }
    await this.#wait(Math.max(1, retryAt - this.#now()), signal);
    await this.#take(key, units, signal, deadlineAt, turn, askedLocal);
  }

  /**
   * The vendor said this key's quota is spent until `at`: kept here at once and in the store, so
   * no process sends more of it before then.
   */
  refusedUntil(key: string, at: number) {
    this.#local.refusedUntil(key, at);
    void this.#tell(key, at);
  }

  /**
   * Hands the vendor's refusal to the store, and where the store does not take it, again after each
   * rest until it does or the refused interval has passed: a refusal met while the store was out
   * reaches the other processes within one rest of its return (GQS6).
   */
  async #tell(key: string, at: number): Promise<void> {
    const inMs = at - this.#now();
    if (inMs <= 0) return;
    const told = await this.#timed(
      this.#ledger.refuse(this.#name, key, inMs, this.#limits).then(() => true)
    );
    if (told !== undefined) {
      this.#storeAnswered(key);
      const lane = this.#lanes.get(key);
      if (lane) SharedQuotaWindow.#wake(lane.queue);
      return;
    }
    this.#storeFailed(key);
    await this.#wait(quotaStoreRestMs, new AbortController().signal);
    await this.#tell(key, at);
  }
}
