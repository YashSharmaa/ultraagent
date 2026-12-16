/**
 * When a video's index stills are taken, by its length (the files-and-media round, B3; decisions
 * MVQ1 and MVQ2). Part of the media port's contract, so the core that asks and the adapter that
 * draws read one table. Pure.
 *
 * - Up to `shortSeconds`: one every `shortEverySeconds`, `shortMost` at most.
 * - Then each band in turn: `perMinute` a minute, plus up to `scenesPerMinute` where the picture
 *   changes.
 * - Past the last band: one a chapter of `chapterSeconds`, and the transcript leads.
 */

export interface IndexBand {
  /** This band covers a video up to this long, from the end of the one before. */
  readonly upToSeconds: number;
  readonly perMinute: number;
  readonly scenesPerMinute: number;
}

export interface IndexSpread {
  readonly shortSeconds: number;
  readonly shortEverySeconds: number;
  readonly shortMost: number;
  /** Shortest first. */
  readonly bands: readonly IndexBand[];
  readonly chapterSeconds: number;
  /** FFmpeg's scene score, from 0 to 1, over which a frame counts as a new scene. */
  readonly sceneThreshold: number;
}

export interface SpreadTimes {
  /** Seconds from the start, in order, each half a step in so a fade from black is not one. */
  readonly evenAt: readonly number[];
  readonly scenesPerMinute: number;
  /** Which row of the table chose them, for the index's own words and the tests. */
  readonly rule: "short" | "band" | "chapters";
}

/** `count` stills spread over `seconds`, each in the middle of its step, to the hundredth. */
function halfStepIn(seconds: number, count: number) {
  const step = seconds / count;
  return Array.from(
    { length: count },
    (_, index) => Math.round((step / 2 + index * step) * 100) / 100
  );
}

export function spreadTimes(seconds: number, spread: IndexSpread): SpreadTimes {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return { evenAt: [0], scenesPerMinute: 0, rule: "short" };
  }
  if (seconds <= spread.shortSeconds) {
    const count = Math.min(
      spread.shortMost,
      Math.max(1, Math.round(seconds / spread.shortEverySeconds))
    );
    return {
      evenAt: halfStepIn(seconds, count),
      scenesPerMinute: 0,
      rule: "short",
    };
  }
  const band = spread.bands.find(({ upToSeconds }) => seconds <= upToSeconds);
  if (band !== undefined) {
    const count = Math.max(1, Math.round((seconds / 60) * band.perMinute));
    return {
      evenAt: halfStepIn(seconds, count),
      scenesPerMinute: band.scenesPerMinute,
      rule: "band",
    };
  }
  const chapters = Math.max(1, Math.ceil(seconds / spread.chapterSeconds));
  return {
    evenAt: halfStepIn(seconds, chapters),
    scenesPerMinute: 0,
    rule: "chapters",
  };
}

/** At most `most` of `times`, spread evenly over them, first and last kept. In order. */
export function thinned(times: readonly number[], most: number) {
  if (most <= 0) return [];
  if (times.length <= most) return [...times];
  if (most === 1) return [times[Math.floor(times.length / 2)] ?? 0];
  const step = (times.length - 1) / (most - 1);
  return Array.from(
    { length: most },
    (_, index) => times[Math.round(index * step)] ?? 0
  );
}
