/**
 * When the attention guards hold in a market. Founder rule of 2026-11-07 (decision AB7): the rate
 * limit and the trap and abuse handling are on wherever `features` lists them, which every opened
 * market does, and off at status `internal`, so our own testing is not throttled. One `ctl set` of
 * `features.<flag>AtInternal` turns either on there, to test the limits on purpose. Spend ceilings
 * are not here: they hold everywhere, at every status.
 */
import { foundersOnly } from "../control-plane/everything";
import type { FounderCheck } from "../control-plane/everything";

const guardFlags = {
  rateLimit: "rateLimit",
  abuseGuard: "abuseGuard",
} as const;

export type GuardFlag = keyof typeof guardFlags;

/** What turns a guard on at status `internal`. */
export const atInternal = (flag: GuardFlag) => `${guardFlags[flag]}AtInternal`;

/**
 * Whether a guard holds for this person. It relaxes at `internal` for the founders alone: a
 * closed-beta tester stands there with them and keeps both guards (the founders' answer (b), CBT2).
 */
export function guardOn(
  market:
    | {
        readonly status: string;
        readonly features: Readonly<Record<string, boolean>>;
      }
    | undefined,
  flag: GuardFlag,
  founder: FounderCheck
) {
  if (market?.features[guardFlags[flag]] !== true) return false;
  return (
    !foundersOnly(market.status, founder) ||
    market.features[atInternal(flag)] === true
  );
}
