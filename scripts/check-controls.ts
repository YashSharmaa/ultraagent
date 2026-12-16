/**
 * `pnpm check:controls`: every test a compliance control names, run, and held to having passed.
 * A status of `automated` is a claim that a named test proves a named control, so a skipped or a
 * failing test has to be a failed check and not a line in a file that reads the same as before.
 * It says what ran. Whether what ran is enough for any law is a reading for counsel.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { complianceControls, regimeTable } from "../config/regimes";
import {
  controlProofFailures,
  proofFiles,
} from "../tools/policy-checks/control-proofs.ts";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

const reportSchema = z.looseObject({
  testResults: z.array(
    z.looseObject({
      name: z.string(),
      assertionResults: z.array(
        z.looseObject({ fullName: z.string(), status: z.string() })
      ),
    })
  ),
});

const folder = mkdtempSync(join(tmpdir(), "check-controls-"));
const reportPath = join(folder, "report.json");
const files = proofFiles(complianceControls);
const ran = spawnSync(
  join(repositoryRoot, "node_modules/.bin/vitest"),
  [
    "run",
    ...files,
    "--reporter=json",
    `--outputFile=${reportPath}`,
    "--silent",
  ],
  {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ["ignore", "ignore", "pipe"],
  }
);

let report: z.infer<typeof reportSchema>;
try {
  report = reportSchema.parse(JSON.parse(readFileSync(reportPath, "utf8")));
} catch (cause) {
  process.stderr.write(
    `The test runner left no report (exit ${String(ran.status)}):\n${ran.stderr.slice(-2000)}\n`
  );
  throw cause;
} finally {
  rmSync(folder, { recursive: true, force: true });
}

const obligations = regimeTable.flatMap((regime) =>
  regime.obligations.flatMap((obligation) =>
    obligation.met.how === "automated"
      ? [
          {
            key: `${regime.id}/${obligation.id}`,
            control: obligation.met.control,
          },
        ]
      : []
  )
);
const results = report.testResults.flatMap(({ name, assertionResults }) =>
  assertionResults.map(({ fullName, status }) => ({
    file: relative(repositoryRoot, name),
    fullName,
    status,
  }))
);
const failures = controlProofFailures({
  controls: complianceControls,
  obligations,
  ran: results,
});

for (const failure of failures) process.stderr.write(`${failure}\n`);
const proofs = Object.values(complianceControls).flatMap(
  (control) => control.proofs
);
process.stdout.write(
  `controls: ${String(obligations.length)} automated obligations on ${String(Object.keys(complianceControls).length)} controls, ${String(proofs.length)} proofs in ${String(files.length)} files, ${String(results.length)} tests run, ${String(failures.length)} problems\n`
);
process.exitCode = failures.length > 0 ? 1 : 0;
