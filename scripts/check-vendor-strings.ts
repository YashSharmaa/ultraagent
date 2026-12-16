import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { vendorStringAllowlist } from "../tools/policy-checks/vendor-strings-allowlist.ts";
import {
  scanVendorStrings,
  vendorStringFailures,
} from "../tools/policy-checks/vendor-strings.ts";

const { values } = parseArgs({
  options: {
    root: {
      type: "string",
      default: fileURLToPath(new URL("..", import.meta.url)),
    },
    "no-allowlist": { type: "boolean", default: false },
  },
});

const report = scanVendorStrings({
  root: values.root,
  // And the prompt registry's seeds, so no vendor's model or host gets in through a prompt.
  roots: ["core", "agent", "db", "config/prompts"],
  allowlist: values["no-allowlist"] ? [] : vendorStringAllowlist,
});
const failures = vendorStringFailures(report);

for (const failure of failures) process.stderr.write(`${failure}\n`);
process.stdout.write(
  `vendor strings: scanned ${String(report.filesScanned)} files, ${String(failures.length)} problems\n`
);
process.exitCode = failures.length > 0 ? 1 : 0;
