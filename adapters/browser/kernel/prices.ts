/**
 * What Kernel bills for its browsers (decision SXSY3-6), read from its own pricing pages on
 * 2026-11-27 (https://www.kernel.sh/pricing and https://www.kernel.sh/docs/info/pricing):
 * $0.0000166667 a GB-second while a browser is open and nothing while it idles, a headless browser
 * counting as one GB ($0.0000166667 a second) and one with a screen as eight ($0.0001333336 a
 * second). A browser's seconds are priced here.
 */
import type { CallUsage } from "@core/ports/common";

export const kernelPrice = {
  microsPerGbSecond: 16.6667,
  /** What one second of each kind of browser counts as, in GB. */
  gb: { headless: 1, headful: 8 },
  readOn: "2026-11-27",
} as const;

/** One closed browser's GB-seconds, in millionths of a dollar; undefined for anything else. */
export function kernelCostMicros(usage: CallUsage) {
  if (usage.kind !== "browser" || usage.memoryGbSeconds === undefined) {
    return undefined;
  }
  return Math.ceil(usage.memoryGbSeconds * kernelPrice.microsPerGbSecond);
}
