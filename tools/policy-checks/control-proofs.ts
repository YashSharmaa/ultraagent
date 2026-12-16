/**
 * An obligation that says `automated` names a control, and a control names the tests that prove
 * it. `tests/compliance/controls.test.ts` holds that those tests exist. This holds that they ran
 * and passed: a title on an `it.skip`, or on a test that has started failing, is the same claim
 * with nothing behind it. It reads a test runner's report, and it decides nothing about a law.
 */

export interface ControlProof {
  readonly file: string;
  readonly test: string;
}

export interface ProvenControl {
  readonly proofs: readonly ControlProof[];
}

export interface AutomatedObligation {
  readonly key: string;
  readonly control: string;
}

export interface RanTest {
  /** As the repository names it. */
  readonly file: string;
  readonly fullName: string;
  readonly status: string;
}

export function proofFiles(
  controls: Readonly<Record<string, ProvenControl>>
): readonly string[] {
  return [
    ...new Set(
      Object.values(controls).flatMap(({ proofs }) =>
        proofs.map(({ file }) => file)
      )
    ),
  ].toSorted();
}

/** What is wrong, as lines a person can act on. Empty means every proof ran and passed. */
export function controlProofFailures(input: {
  readonly controls: Readonly<Record<string, ProvenControl>>;
  readonly obligations: readonly AutomatedObligation[];
  readonly ran: readonly RanTest[];
}) {
  const failures: string[] = [];
  for (const { key, control } of input.obligations) {
    const named = Object.hasOwn(input.controls, control)
      ? input.controls[control]
      : undefined;
    if (!named) {
      failures.push(`${key} names ${control}, which is not in the library.`);
    } else if (named.proofs.length === 0) {
      failures.push(`${key} names ${control}, which no test proves.`);
    }
  }
  for (const [id, control] of Object.entries(input.controls)) {
    for (const { file, test } of control.proofs) {
      const matching = input.ran.filter(
        (one) => one.file === file && one.fullName.includes(test)
      );
      if (matching.length === 0) {
        failures.push(`${id}: "${test}" did not run, in ${file}.`);
        continue;
      }
      const notPassing = matching.filter((one) => one.status !== "passed");
      if (notPassing.length > 0) {
        const [first] = notPassing;
        failures.push(
          `${id}: "${test}" ${first?.status ?? "failed"}, in ${file}.`
        );
      }
    }
  }
  return failures;
}
