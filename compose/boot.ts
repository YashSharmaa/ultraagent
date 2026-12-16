import { runDoctor } from "@core/control-plane/doctor";
import type { DoctorFinding } from "@core/control-plane/doctor";
import type { Composition } from "./stack";

export class ControlPlaneBootError extends Error {
  readonly findings: readonly DoctorFinding[];

  constructor(findings: readonly DoctorFinding[]) {
    super(
      `A live market cannot be served:\n  ${findings.map((finding) => finding.detail).join("\n  ")}`
    );
    this.name = "ControlPlaneBootError";
    this.findings = findings;
  }
}

/** What stops a server, as opposed to what it logs and carries on with. */
const fatalPrefixes = [
  "deployment.",
  "market.",
  "overrides.rejected",
  "overrides.unavailable",
];

/**
 * Run the doctor when a server starts. A missing variable only makes its adapter
 * unavailable, and that alone never stops a boot. A live market that cannot serve
 * does: better a failed deploy than users on a broken promise. So does a kill switch
 * that could not be read or applied, because the server cannot know what it forbids.
 */
export async function checkControlPlaneAtBoot(
  composition: Composition,
  report: (line: string) => void,
  deploymentIssues: readonly string[] = []
) {
  const effective = await composition.source.effective();
  const diagnosis = runDoctor(await composition.world(), {
    rejected: effective.rejected,
    shadowedEnvPaths: effective.shadowedEnvPaths,
    loosenedByEnv: effective.loosenedByEnv,
    sourceIssues: composition.source.sourceIssues,
    deploymentIssues,
  });
  for (const finding of diagnosis.findings) {
    if (finding.severity === "error") {
      report(`control plane: ${finding.code}: ${finding.detail}`);
    }
  }
  const fatal = diagnosis.findings.filter(
    (finding) =>
      finding.severity === "error" &&
      fatalPrefixes.some((prefix) => finding.code.startsWith(prefix))
  );
  if (fatal.length > 0) throw new ControlPlaneBootError(fatal);
  return diagnosis;
}
