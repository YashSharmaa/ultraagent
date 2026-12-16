/**
 * The attestations a real-stack lane records for its own server. The shipped control plane holds
 * none (`config/control-plane.ts`): every deployment attests its own vendor accounts, so a market a
 * lane raises would deny every adapter that rests on one, the model's included, and the lane would
 * fail on a fresh clone. A lane's people and words are all made up, so it records the same made-up
 * operator's rows the unit tests stand on (`tests/helpers/made-up-attestations.ts`), dated the day
 * it runs so each stays inside its 90 days, as the b2, b3 and b5 scenarios record theirs. They are
 * a test's record, not a statement about anyone's vendor account: they ride the lane server's own
 * `CONTROL_PLANE_OVERRIDES` alone, never a file default, and the server's doctor names them as an
 * env layer that loosens the file. A deployment records its own in `config/control-plane.ts`.
 */
import { madeUpAttestations } from "../../tests/helpers/made-up-attestations.ts";

/** The override entries, `attestations.<id>` to its made-up row, for one lane server's env. */
export function laneAttestations(today: Date = new Date()) {
  const at = today.toISOString().slice(0, 10);
  return Object.fromEntries(
    Object.entries(madeUpAttestations).map(([id, row]) => [
      `attestations.${id}`,
      { ...row, by: "A made-up operator, for a test lane", at },
    ])
  );
}
