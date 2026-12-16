/**
 * The guard's slots, shared by every read one process screens (decision BOD10). The guard host
 * reads only so many checks at once (its slots, `guardSlots` in `config/settings.ts`), and a check
 * sent past them waits in the host's own queue while its timeout runs. When a worker read 4 pages
 * at once, each page's windows, its canonical copy and its second reads all went at once, and 17 or
 * 18 of 18 pages came back unscreened (phase A's bench). Here a check waits for a free slot before
 * it is sent, so its timeout runs only while the guard reads it; the reads that began first are
 * served first, so they finish and the next ones follow; and a wait ends when the read's
 * own budget does, which leaves that window unread, so the read is unscreened exactly as before,
 * never clean.
 *
 * Two bands (CO-2): a read a person is waiting on in chat goes ahead of a background job's, whatever
 * their places, so a job that waits longer for the guard never makes a person wait longer. And the
 * slots keep whether the guard answered its last checks, so a background read waits long only
 * while the guard is answering, and falls back to the short wait, at the place it began, once it
 * has stopped (G7V9).
 *
 * No state outside the instance: the composition root owns one per screen adapter.
 */

/** Whose read a check is: a person waiting in chat, or a background job nobody waits on. */
export type SlotBand = "person" | "background";

export interface GuardSlots {
  /** A read's place: a read that began earlier has its checks sent before a later one's. */
  place(): number;
  /**
   * A free slot for one check of the read at `place`, and the function that frees it again (once,
   * however often it is called). Rejects with a `SlotWaitError` when `signal` ends first, and the
   * wait then leaves the queue. A `person` check (the default) is served before any `background`
   * one waiting, and within a band the earlier place goes first.
   */
  take(
    place: number,
    signal: AbortSignal,
    band?: SlotBand
  ): Promise<() => void>;
  /** Note whether the guard answered a check it was sent (a timeout or a refusal is `false`). */
  answered(ok: boolean): void;
  /**
   * Whether the guard answered every one of the last checks noted (`healthChecks` of them). True
   * before any is noted. Read only to choose how long a background read waits: an unread window
   * is unscreened either way.
   */
  answering(): boolean;
}

interface Waiting {
  readonly place: number;
  readonly band: SlotBand;
  readonly arrived: number;
  readonly grant: (free: () => void) => void;
}

/** Whether `entry` goes before `chosen`: a person's first, then the earlier place, then arrival. */
function goesBefore(entry: Waiting, chosen: Waiting) {
  if (entry.band !== chosen.band) return entry.band === "person";
  return (
    entry.place < chosen.place ||
    (entry.place === chosen.place && entry.arrived < chosen.arrived)
  );
}

/**
 * Said of a wait that ended before the guard had a free slot. Its own name, so the window it left
 * unread is counted as `queued`, apart from a check that was stopped (`aborted`, decision BOV14).
 */
export function slotWaitEnded() {
  return Object.assign(
    new Error("The read's budget ended before the guard had a free slot."),
    { name: "SlotWaitError" }
  );
}

export function guardSlots(size: number, healthChecks = 8): GuardSlots {
  const most = Math.max(1, Math.floor(size));
  const kept = Math.max(1, Math.floor(healthChecks));
  let busy = 0;
  let places = 0;
  let arrivals = 0;
  const waiting: Waiting[] = [];
  /** The last `kept` checks' answers, oldest first. */
  const lastAnswers: boolean[] = [];

  function freer() {
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      busy -= 1;
      grantNext();
    };
  }

  function grantNext() {
    while (busy < most && waiting.length > 0) {
      let best = 0;
      for (const [at, entry] of waiting.entries()) {
        const chosen = waiting[best];
        if (chosen !== undefined && goesBefore(entry, chosen)) best = at;
      }
      const [next] = waiting.splice(best, 1);
      if (next === undefined) return;
      busy += 1;
      next.grant(freer());
    }
  }

  return {
    place() {
      places += 1;
      return places;
    },
    answered(ok) {
      lastAnswers.push(ok);
      while (lastAnswers.length > kept) lastAnswers.shift();
    },
    answering() {
      return lastAnswers.every(Boolean);
    },
    take(place, signal, band = "person") {
      if (signal.aborted) return Promise.reject(slotWaitEnded());
      // A free slot with nobody waiting is taken at once; while anyone waits, every slot is busy.
      if (busy < most && waiting.length === 0) {
        busy += 1;
        return Promise.resolve(freer());
      }
      return new Promise((resolve, reject) => {
        const entry: Waiting = {
          place,
          band,
          arrived: arrivals,
          grant(free) {
            signal.removeEventListener("abort", leave);
            resolve(free);
          },
        };
        arrivals += 1;
        function leave() {
          const at = waiting.indexOf(entry);
          if (at !== -1) waiting.splice(at, 1);
          reject(slotWaitEnded());
        }
        signal.addEventListener("abort", leave, { once: true });
        waiting.push(entry);
      });
    },
  };
}
