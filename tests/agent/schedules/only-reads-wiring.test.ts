/**
 * The one chokepoint every call passes (RV-2, ruling R6): the root agent's own approval policy,
 * which eve runs beside each tool's own on every call the model makes, built-in, connection and
 * subagent calls included, keeping the stricter. A routine that only looks things up skips its
 * question at creation on the strength of this policy, so the gate cannot pass without it.
 *
 * This reads `agent/agent.ts` as text: the definition is compiled by the framework, and the
 * policy's own behaviour is in `only-reads.test.ts`.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  new URL("../../../agent/agent.ts", import.meta.url),
  "utf8"
);

describe("the root agent's approval policy (RV-2)", () => {
  // A coordinator's question with its own recommended choice is read last (SXS2-C3-10): it only
  // ever refuses, and only once neither policy before it has answered, so it lifts neither.
  it("is the routine's reads-only policy, from the schedules' limits", () => {
    expect(source).toMatch(
      /import \{[^}]*\broutineReadsOnly\b[^}]*\} from "@agent\/lib\/schedules\/limits";/u
    );
    expect(source).toMatch(
      /import \{ recommendedGoesAhead \} from "@agent\/lib\/messaging\/recommended";/u
    );
    expect(source).toMatch(
      /^\s*approval: \(context\) =>\s*askedFirst\(context\) \?\?\s*routineReadsOnly\(context\) \?\?\s*recommendedGoesAhead\(context\),$/mu
    );
  });

  it("refuses first what a turn that asked them something starts before their answer (LPA4)", () => {
    expect(source).toMatch(
      /import \{[^}]*\baskedFirst\b[^}]*\} from "@agent\/lib\/messaging\/asked-first";/u
    );
  });
});
