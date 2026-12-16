import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { brandAllowlist } from "../tools/policy-checks/brand-allowlist.ts";
import { brandFailures, scanBrand } from "../tools/policy-checks/brand.ts";

const { values } = parseArgs({
  options: {
    root: {
      type: "string",
      default: fileURLToPath(new URL("..", import.meta.url)),
    },
    "no-allowlist": { type: "boolean", default: false },
  },
});

const report = scanBrand({
  root: values.root,
  allowlist: values["no-allowlist"] ? [] : brandAllowlist,
});
const failures = brandFailures(report);

for (const failure of failures) process.stderr.write(`${failure}\n`);
process.stdout.write(
  `brand: scanned ${String(report.filesScanned)} files, ${String(failures.length)} problems\n`
);
process.exitCode = failures.length > 0 ? 1 : 0;
