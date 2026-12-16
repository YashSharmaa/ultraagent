/**
 * The licence scan over every package the lockfile installed (decision CI7). AGENTS.md: we
 * never port GPL, AGPL or SSPL code. A package we install is linked into what ships, so it is
 * judged as code of ours would be:
 *
 * - a licence on the never-list (GPL, AGPL, SSPL, and the source-available and non-commercial
 *   ones) blocks, whatever an AND joins it to;
 * - weaker copyleft (LGPL, MPL, EPL, CDDL) blocks unless the policy names the package, the exact
 *   licence it states, and why that is acceptable, for counsel;
 * - a licence the policy does not class, one that does not parse, and a package that states
 *   none block, unless the policy holds a person's reading pinned to its licence files;
 * - MIT, Apache-2.0, BSD and the permissive rest pass.
 *
 * An OR offers a choice, so it takes the best branch (jszip's "MIT OR GPL-3.0-or-later" is MIT);
 * an AND takes the worst. The same reading as the code machine's gate (HX11), whose parser this
 * shares. A reading that no installed package matches fails too, so the policy only shrinks.
 */
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  parseLicence,
  type LicenceExpression,
} from "../../deploy/sandbox-image/tools/spdx.ts";

export type LicenceClass = "allowed" | "permissive" | "copyleft" | "never";

/** Worst last. `unknown` is a licence the policy does not class, or one that does not parse. */
const severity = [
  "allowed",
  "permissive",
  "copyleft",
  "unknown",
  "never",
] as const;
type Severity = (typeof severity)[number];

/** A package's licence as a person read it from its files, where it states none we can use. */
interface ReadLicence {
  readonly kind: "read";
  /** A package name, or the start of one ending in `*`. */
  readonly package: string;
  readonly licence: string;
  readonly evidence: string;
  /** Each licence file that was read, and the sha256 of its text. A new text blocks until read again. */
  readonly licenceFiles: Readonly<Record<string, string>>;
}

/** A copyleft package taken as it is, unmodified: exactly this stated licence, and why. */
interface AcceptedCopyleft {
  readonly kind: "copyleft";
  readonly package: string;
  readonly licence: string;
  readonly why: string;
}

export type PackageReading = ReadLicence | AcceptedCopyleft;

export interface LicencePolicy {
  /** Exact SPDX ids. */
  readonly classes: Readonly<Record<string, LicenceClass>>;
  /** Families of ids, by how they start, for the ones not named exactly. The longest match wins. */
  readonly families: readonly {
    readonly prefix: string;
    readonly class: LicenceClass;
  }[];
  readonly readings: readonly PackageReading[];
}

export interface InstalledPackage {
  readonly name: string;
  readonly version: string;
  /** What its package.json says, as one expression, or undefined where it says nothing. */
  readonly declared: string | undefined;
  /** Its top-level licence files, by name, and the sha256 of each. */
  readonly licenceFiles: Readonly<Record<string, string>>;
}

interface LicenceFinding {
  readonly name: string;
  readonly version: string;
  readonly licence: string;
  readonly severity: Severity;
  readonly verdict: "pass" | "block";
  readonly reason: string;
}

export interface LicenceReport {
  readonly packages: number;
  readonly findings: readonly LicenceFinding[];
  readonly blocked: readonly LicenceFinding[];
  /** The copyleft packages the policy accepts, for counsel. */
  readonly accepted: readonly LicenceFinding[];
  readonly staleReadings: readonly string[];
}

/** The loose ways package.json writes a licence, read as the SPDX id meant. */
const looseIds: ReadonlyMap<string, string> = new Map([
  ["apache 2.0", "Apache-2.0"],
  ["apache license 2.0", "Apache-2.0"],
  ["apache-2", "Apache-2.0"],
  ["apache2", "Apache-2.0"],
  ["mit license", "MIT"],
]);

/** A licence as package.json writes one: an expression, or an object naming its type. */
const licenceEntry = z.union([
  z.string(),
  z.object({ type: z.string() }).transform(({ type }) => type),
]);

/** What a package.json says about its licence. A shape nobody writes reads as saying nothing. */
const licenceFieldsSchema = z.object({
  license: licenceEntry.optional().catch(undefined),
  // The old list of the licences a package is offered under: any one of them.
  licenses: z.array(licenceEntry).optional().catch(undefined),
});

const manifestSchema = licenceFieldsSchema.extend({
  name: z.string().min(1),
  version: z.string().min(1),
});

/** One expression from what a package.json says, or undefined where it names none. */
export function declaredLicence(
  fields: z.input<typeof licenceFieldsSchema>
): string | undefined {
  const { license, licenses } = licenceFieldsSchema.parse(fields);
  const stated = license?.trim();
  if (stated) return looseIds.get(stated.toLowerCase()) ?? stated;
  const offered = (licenses ?? []).map((entry) => entry.trim()).filter(Boolean);
  return offered.length > 0 ? offered.join(" OR ") : undefined;
}

function classOf(id: string, policy: LicencePolicy): Severity {
  // `GPL-2.0+` is the old spelling of `GPL-2.0-or-later`.
  const exact =
    policy.classes[id] ?? policy.classes[id.replace(/\+$/u, "-or-later")];
  if (exact) return exact;
  const family = policy.families
    .filter(({ prefix }) => id.toLowerCase().startsWith(prefix.toLowerCase()))
    .toSorted((a, b) => b.prefix.length - a.prefix.length)[0];
  return family?.class ?? "unknown";
}

function expressionSeverity(
  expression: LicenceExpression,
  policy: LicencePolicy
): Severity {
  if (expression.kind === "id") return classOf(expression.id, policy);
  // An exception only adds permissions, so the licence it qualifies decides.
  if (expression.kind === "with")
    return expressionSeverity(expression.licence, policy);
  const parts = expression.items.map((item) =>
    expressionSeverity(item, policy)
  );
  const rank = parts.map((part) => severity.indexOf(part));
  const pick =
    expression.kind === "and" ? Math.max(...rank) : Math.min(...rank);
  return severity[pick] ?? "unknown";
}

function matches(reading: PackageReading, name: string) {
  return reading.package.endsWith("*")
    ? name.startsWith(reading.package.slice(0, -1))
    : name === reading.package;
}

function judge(
  installed: InstalledPackage,
  policy: LicencePolicy
): LicenceFinding {
  const reading = policy.readings.find((entry) =>
    matches(entry, installed.name)
  );
  const base = { name: installed.name, version: installed.version };
  const block = (licence: string, found: Severity, reason: string) => ({
    ...base,
    licence,
    severity: found,
    verdict: "block" as const,
    reason,
  });
  let licence = installed.declared;
  if (reading?.kind === "read") {
    for (const [file, sum] of Object.entries(reading.licenceFiles)) {
      if (installed.licenceFiles[file] !== sum) {
        return block(
          reading.licence,
          "unknown",
          `its licence file ${file} is not the one that was read: read it again`
        );
      }
    }
    licence = reading.licence;
  }
  if (licence === undefined) {
    return block(
      "none",
      "unknown",
      "it states no licence: read its licence file and add a reading to tools/policy-checks/licence-policy.ts"
    );
  }
  let found: Severity;
  try {
    found = expressionSeverity(parseLicence(licence), policy);
  } catch {
    return block(
      licence,
      "unknown",
      "the licence does not parse as SPDX: add a reading to tools/policy-checks/licence-policy.ts"
    );
  }
  if (found === "never") {
    return block(
      licence,
      found,
      "a licence we never take (GPL, AGPL, SSPL or a source-available one): find another package"
    );
  }
  if (found === "unknown") {
    return block(
      licence,
      found,
      "a licence the policy does not class: classify it in tools/policy-checks/licence-policy.ts, for counsel"
    );
  }
  if (found === "copyleft") {
    if (reading?.kind === "copyleft" && reading.licence === licence) {
      return {
        ...base,
        licence,
        severity: found,
        verdict: "pass",
        reason: reading.why,
      };
    }
    return block(
      licence,
      found,
      "copyleft: name the package and this licence in tools/policy-checks/licence-policy.ts with why it is acceptable, for counsel"
    );
  }
  return {
    ...base,
    licence,
    severity: found,
    verdict: "pass",
    reason: found === "allowed" ? "MIT, Apache-2.0 or BSD" : "permissive",
  };
}

export function judgeLicences(
  installed: readonly InstalledPackage[],
  policy: LicencePolicy
): LicenceReport {
  const findings = installed.map((entry) => judge(entry, policy));
  return {
    packages: installed.length,
    findings,
    blocked: findings.filter(({ verdict }) => verdict === "block"),
    accepted: findings.filter(
      ({ verdict, severity: found }) =>
        verdict === "pass" && found === "copyleft"
    ),
    staleReadings: policy.readings
      .filter(
        (reading) => !installed.some((entry) => matches(reading, entry.name))
      )
      .map(({ package: name }) => name),
  };
}

export function licenceFailures(report: LicenceReport): string[] {
  return [
    ...(report.packages === 0
      ? [
          "No installed package was found: run pnpm install first, or the scan is blind.",
        ]
      : []),
    ...report.blocked.map(
      ({ name, version, licence, reason }) =>
        `${name}@${version} (${licence}): ${reason}.`
    ),
    ...report.staleReadings.map(
      (name) =>
        `The reading for ${name} matches no installed package: take it out of tools/policy-checks/licence-policy.ts.`
    ),
  ];
}

const licenceFileName = /^(?:licen[cs]e|copying|unlicense)(?:[.-].*)?$/iu;

function sha256(file: string) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** One package folder: its name, version, stated licence and licence files. */
function readPackage(folder: string): InstalledPackage | undefined {
  let manifest: z.infer<typeof manifestSchema>;
  try {
    const parsed = manifestSchema.safeParse(
      JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8"))
    );
    if (!parsed.success) return undefined;
    manifest = parsed.data;
  } catch {
    return undefined;
  }
  const licenceFiles = Object.fromEntries(
    readdirSync(folder)
      .filter((entry) => licenceFileName.test(entry))
      .filter((entry) => lstatSync(path.join(folder, entry)).isFile())
      .toSorted()
      .map((entry) => [entry, sha256(path.join(folder, entry))])
  );
  return {
    name: manifest.name,
    version: manifest.version,
    declared: declaredLicence(manifest),
    licenceFiles,
  };
}

/**
 * Every package pnpm installed under `root`, once per name and version: the real folder in each
 * `node_modules/.pnpm/<id>/node_modules`, never the links to its dependencies beside it.
 */
export function installedPackages(root: string): InstalledPackage[] {
  const store = path.join(root, "node_modules", ".pnpm");
  let entries: string[];
  try {
    entries = readdirSync(store);
  } catch {
    return [];
  }
  const found = new Map<string, InstalledPackage>();
  for (const entry of entries) {
    const modules = path.join(store, entry, "node_modules");
    let names: string[];
    try {
      names = readdirSync(modules);
    } catch {
      continue;
    }
    const folders = names.flatMap((name) => {
      const at = path.join(modules, name);
      if (!name.startsWith("@")) return [at];
      if (lstatSync(at).isSymbolicLink()) return [];
      return readdirSync(at).map((scoped) => path.join(at, scoped));
    });
    for (const folder of folders) {
      if (lstatSync(folder).isSymbolicLink()) continue;
      const installed = readPackage(folder);
      if (installed)
        found.set(`${installed.name}@${installed.version}`, installed);
    }
  }
  return [...found.values()].toSorted((a, b) =>
    `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`)
  );
}
