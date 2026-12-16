/**
 * `pnpm check:licences`: every package pnpm installed, judged by its licence (decision CI7). It
 * reads only what is on disk, so it runs offline, here and in CI, after `pnpm install`.
 *
 *   pnpm check:licences                 the installed tree, against the policy
 *   pnpm check:licences --root <dir>    another tree with its own node_modules
 *   pnpm check:licences --list          every package and its verdict, not only what failed
 */
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { licencePolicy } from "../tools/policy-checks/licence-policy.ts";
import {
  installedPackages,
  judgeLicences,
  licenceFailures,
} from "../tools/policy-checks/licences.ts";

const { values } = parseArgs({
  options: {
    root: {
      type: "string",
      default: fileURLToPath(new URL("..", import.meta.url)),
    },
    list: { type: "boolean", default: false },
  },
});

const report = judgeLicences(installedPackages(values.root), licencePolicy);
const failures = licenceFailures(report);

if (values.list) {
  for (const { name, version, licence, verdict } of report.findings) {
    process.stdout.write(`${verdict}\t${name}@${version}\t${licence}\n`);
  }
}
for (const failure of failures) process.stderr.write(`${failure}\n`);
const counsel = [...new Set(report.accepted.map(({ licence }) => licence))]
  .toSorted()
  .join(", ");
process.stdout.write(
  `licences: ${String(report.packages)} packages, ${String(report.blocked.length)} blocked, ${String(report.accepted.length)} copyleft named for counsel${counsel ? ` (${counsel})` : ""}, ${String(failures.length)} problems\n`
);
process.exitCode = failures.length > 0 ? 1 : 0;
