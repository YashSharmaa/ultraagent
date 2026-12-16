/**
 * For a test about something else, on a real market: every blocking obligation in the real
 * config signed off, as if counsel had. The ladder still runs on all of it, so a market with
 * no reviewed law, a hold or a lapsed review stays down, and that is the point of using this
 * rather than switching anything off.
 */
import controlPlane from "@config/control-plane";
import type { Signoff } from "@core/compliance/ladder";

export const everySignoff: readonly Signoff[] = Object.entries(
  controlPlane.regimes
).flatMap(([regime, { blocking }]) =>
  blocking.map(({ id }) => ({
    obligation: `${regime}/${id}`,
    by: "A test",
    evidence: "tests/helpers/compliance.ts",
    expiresOn: "2099-12-31",
  }))
);

export const readEverySignoff = () => Promise.resolve(everySignoff);
