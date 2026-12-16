/**
 * When scheduled code runs (workspace round, HX-F; scale review SR17). Monday 9:00 is when a few
 * hundred people want their sheet, so a run never starts at the moment it is due: it starts inside
 * a window before that moment, at a point of its own, and what it found waits for the moment they
 * named. The point is a hash of the run's own key and the moment, so it is the same on every
 * replica and after a restart, it differs between people, and it moves from week to week, so no one
 * is always first. The window ends early enough that a run that takes its whole time is still done.
 * Pure: the caller passes the clock.
 */

const minuteMs = 60_000;

export const runWindow = {
  /** How long before the moment they named a scheduled run may start. */
  windowMs: 15 * minuteMs,
  /**
   * The latest it may start: a run's longest wall time (`recipeLimits.maxWallSeconds`) and a
   * minute to keep and send what it made.
   */
  marginMs: 5 * minuteMs,
} as const;

/** FNV-1a over the key's UTF-16 code units: a stable spread, not a secret. */
function spreadOf(key: string) {
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return hash / 0x1_00_00_00_00;
}

/**
 * How long before `deliverAt` this run starts: at least the margin, at most the window, at a point
 * the key and the moment decide.
 */
export function leadBefore(key: string, deliverAt: number) {
  const room = runWindow.windowMs - runWindow.marginMs;
  return (
    runWindow.marginMs +
    Math.floor(spreadOf(`${key}:${String(deliverAt)}`) * room)
  );
}

/** When a run for `deliverAt` starts. */
export function startOf(key: string, deliverAt: number) {
  return deliverAt - leadBefore(key, deliverAt);
}

/**
 * The next run after `now`, from the moments a schedule names: `nextMoment(after)` gives the first
 * moment strictly after `after`. A moment whose window has already opened is skipped, so a run
 * that failed or finished inside its window is never started again for the same moment.
 */
export function nextWindowedRun(input: {
  readonly key: string;
  readonly now: number;
  readonly nextMoment: (after: number) => number;
}) {
  let deliverAt = input.nextMoment(input.now);
  // Two tries: the first moment's window may already be open, and then the one after it cannot be.
  for (let tries = 0; tries < 2; tries += 1) {
    const at = startOf(input.key, deliverAt);
    if (at > input.now) return { startAt: at, deliverAt };
    deliverAt = input.nextMoment(deliverAt);
  }
  return { startAt: startOf(input.key, deliverAt), deliverAt };
}

/**
 * The moment a run that started at `startedAt` is for: the first moment after it. A run starts at
 * most a window ahead, and schedules are a day or more apart, so that is always its own.
 */
export function deliveryOf(input: {
  readonly startedAt: number;
  readonly nextMoment: (after: number) => number;
}) {
  return input.nextMoment(input.startedAt);
}
