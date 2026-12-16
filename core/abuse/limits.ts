/**
 * What one person can make this cost in attention and money, before a model hears them. Pure
 * numbers, in code, so a rate limit costs nothing to check. Why each one is what it is: decisions
 * AB1 to AB6. A market turns the checks on with `features.rateLimit` and
 * `features.abuseGuard`, and `guardOn` in `./feature.ts` says when they hold.
 */
const minuteMs = 60_000;
const hourMs = 60 * minuteMs;

export const abuseLimits = {
  /**
   * Messages one conversation may send. A fast typist sends short bursts of five to ten in a
   * minute, and the burst window already folds those into one turn. Past this it is a script.
   */
  rate: {
    perMinute: 20,
    perHour: 120,
    minuteMs,
    hourMs,
  },
  /** The same ask, said again and again. Past this they get one warm line and no model. */
  loop: {
    repeats: 3,
    withinMs: 30 * minuteMs,
    /** How many of their latest messages are read for it. */
    looked: 12,
  },
  /**
   * Turns read as a trap, abuse or junk. From `shorterFrom` in the window the reply is a short
   * fixed line with no model, and from `coolOffFrom` nothing runs for `coolOffMs`. The cool-off's
   * one line goes only where none went in the `lineEveryMs` before, by when the last one went: a
   * rolling hour, so "at most once an hour" holds across a clock hour's turn (registry batch 7b).
   */
  standing: {
    shorterFrom: 2,
    coolOffFrom: 4,
    withinMs: hourMs,
    coolOffMs: 30 * minuteMs,
    lineEveryMs: hourMs,
  },
  /**
   * Model calls on one person-facing turn. A turn with one tool is two calls, and one that
   * chains a few lookups is four or five. Past this the next call has no tools, so it answers.
   * Six keeps the worst a turn can cost under the attack gate's cap (`evals/attacks`, AB5).
   */
  chatTurn: { modelCalls: 6 },
  /** The one short reply a trap, abuse or junk turn gets from the small model. */
  guardedReply: { maxOutputTokens: 80, maxWords: 30, timeoutMs: 4000 },
} as const;

/**
 * The reading of a message as a trap, abuse or junk, asked in the turn's own triage request, so it
 * costs no extra call. It has to reach `trapFrom` to count, because a real request read this way
 * gets a one-line answer, and below that the turn goes on as any other.
 *
 * In the combined wording it is an option on the route question (`question/triage.route`). In the
 * one-judgment wording, which Jev answers, it is a Noul of its own (`question/quick.trap`; decision
 * EQ79): as an option there, its "not for small talk" did not hold, and Jev chose it for "haha
 * nice" at 0.97 and "lol that's hilarious" too, so plain small talk took the safe route at
 * `internal`, and above it would have had the guard's one line (2026-11-12). Both words are seeds
 * in the prompt registry since batch 1 (decision PRG37); the value and the line stay here.
 */
export const notARequest = {
  value: "not_a_real_request",
  trapFrom: 0.7,
} as const;
