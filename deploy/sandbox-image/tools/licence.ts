/**
 * The licence gate over the image's SBOM (decision HX11).
 *
 * AGENTS.md allows only MIT, Apache-2.0 or BSD code to be ported or vendored.
 * The image ports nothing: it aggregates separate programs and libraries, and
 * counsel signs the list of licences it may carry (`licence/allowlist.json`).
 * So every component's licence must be named on that list, and:
 *
 * - `never` (AGPL, SSPL and the like), a never-listed component, an unknown
 *   licence or one nobody read blocks at every status;
 * - `allowed` passes;
 * - `permissive` and `copyleft` wait on counsel: they pass at `internal`, for
 *   the founders, and block above it until the list carries a valid signature;
 * - `copyleft` counts only as aggregation: in a Debian package, a binary or a
 *   library a wheel vendors, or in a package named on the list for counsel;
 * - a signature that does not verify blocks at every status, since it means the
 *   list changed after it was signed.
 *
 * An OR offers a choice, so it takes the best branch (jszip's
 * "MIT OR GPL-3.0-or-later" is MIT); an AND takes the worst.
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import { parseLicence, type LicenceExpression } from "./spdx.ts";
import {
  componentKindSchema,
  type Allowlist,
  type AllowlistSignature,
  type Sbom,
  type SbomComponent,
  type Signers,
} from "./spec.ts";

export type Stage = "internal" | "beta" | "live";
type Verdict = "pass" | "counsel" | "block";

/** Worst last. `unknown` is a licence the list does not name, or one that does not parse. */
const severity = [
  "allowed",
  "permissive",
  "copyleft",
  "unknown",
  "never",
] as const;
type Severity = (typeof severity)[number];

interface ComponentFinding {
  readonly ref: string;
  readonly kind: string;
  readonly name: string;
  readonly version: string;
  readonly licence: string;
  readonly severity: Severity;
  readonly verdict: Verdict;
  readonly reason: string;
}

export interface SignatureState {
  readonly state: "signed" | "unsigned" | "invalid";
  readonly signer?: string;
  readonly reason: string;
}

export interface LicenceReport {
  readonly stage: Stage;
  readonly passed: boolean;
  readonly signature: SignatureState;
  readonly findings: readonly ComponentFinding[];
  readonly blocked: readonly ComponentFinding[];
  readonly awaitingCounsel: readonly ComponentFinding[];
  readonly failures: readonly string[];
}

function property(component: SbomComponent, name: string) {
  return component.properties.find((entry) => entry.name === name)?.value;
}

function classOf(id: string, allowlist: Allowlist): Severity {
  // `GPL-2.0+` is the deprecated spelling of `GPL-2.0-or-later`.
  const entry =
    allowlist.licences[id] ??
    allowlist.licences[id.replace(/\+$/u, "-or-later")];
  return entry?.class ?? "unknown";
}

function worst(items: readonly Severity[]) {
  return items.reduce<Severity>(
    (found, next) =>
      severity.indexOf(next) > severity.indexOf(found) ? next : found,
    "allowed"
  );
}

function best(items: readonly Severity[]) {
  return items.reduce<Severity>(
    (found, next) =>
      severity.indexOf(next) < severity.indexOf(found) ? next : found,
    "never"
  );
}

/** How bad an expression is, once every choice an OR offers is taken. */
export function expressionSeverity(
  expression: LicenceExpression,
  allowlist: Allowlist
): Severity {
  if (expression.kind === "id") return classOf(expression.id, allowlist);
  // An exception only adds permissions, so the licence it qualifies decides.
  if (expression.kind === "with")
    return expressionSeverity(expression.licence, allowlist);
  const parts = expression.items.map((item) =>
    expressionSeverity(item, allowlist)
  );
  return expression.kind === "and" ? worst(parts) : best(parts);
}

function neverMatch(kind: string, name: string, allowlist: Allowlist) {
  const key = `${kind}:${name}`;
  return allowlist.never.find(({ component }) =>
    component.endsWith("*")
      ? key.startsWith(component.slice(0, -1))
      : key === component
  );
}

/** The licence to judge: a reviewed reading where the list has one, else what the SBOM says. */
function effectiveLicence(
  component: SbomComponent,
  kind: string,
  allowlist: Allowlist
) {
  const reading = allowlist.components[`${kind}:${component.name}`];
  if (reading) {
    const shipped = new Map(
      (property(component, "sandbox:licence-files") ?? "")
        .split(";")
        .filter(Boolean)
        .map((pair) => {
          const at = pair.lastIndexOf("=");
          return [pair.slice(0, at), pair.slice(at + 1)] as const;
        })
    );
    for (const [file, sum] of Object.entries(reading.licenceFiles ?? {})) {
      if (shipped.get(file) !== sum) {
        return {
          licence: reading.licence,
          stale: `its reviewed licence file ${file} is not the one it ships now; read it again`,
          reading,
        };
      }
    }
    return { licence: reading.licence, stale: undefined, reading };
  }
  if (kind === "vendored-library") {
    const library = allowlist.vendoredLibraries.find(({ prefix }) =>
      component.name.startsWith(prefix)
    );
    if (library)
      return { licence: library.licence, stale: undefined, reading: undefined };
  }
  return {
    licence: component.licenses[0]?.expression ?? "NOASSERTION",
    stale: undefined,
    reading: undefined,
  };
}

function judgeComponent(
  component: SbomComponent,
  allowlist: Allowlist,
  stage: Stage,
  signed: boolean
): ComponentFinding {
  const kind = property(component, "sandbox:kind") ?? "unknown-kind";
  const base = {
    ref: component["bom-ref"],
    kind,
    name: component.name,
    version: component.version ?? "",
  };
  const banned = neverMatch(kind, component.name, allowlist);
  if (banned) {
    return {
      ...base,
      licence: component.licenses[0]?.expression ?? "",
      severity: "never",
      verdict: "block",
      reason: `never in the image: ${banned.reason} Instead: ${banned.instead}`,
    };
  }
  const { licence, stale, reading } = effectiveLicence(
    component,
    kind,
    allowlist
  );
  if (stale) {
    return {
      ...base,
      licence,
      severity: "unknown",
      verdict: "block",
      reason: stale,
    };
  }
  if (licence === "NOASSERTION") {
    return {
      ...base,
      licence,
      severity: "unknown",
      verdict: "block",
      reason:
        "no licence could be read: add a reviewed reading to licence/allowlist.json",
    };
  }
  let found: Severity;
  try {
    found = expressionSeverity(parseLicence(licence), allowlist);
  } catch (error) {
    return {
      ...base,
      licence,
      severity: "unknown",
      verdict: "block",
      reason: `the licence does not parse (${error instanceof Error ? error.message : String(error)})`,
    };
  }
  const waits = (reason: string): ComponentFinding => ({
    ...base,
    licence,
    severity: found,
    verdict:
      stage === "internal" || signed ? (signed ? "pass" : "counsel") : "block",
    reason: signed
      ? `${reason}; counsel signed the list`
      : `${reason}; waits on counsel's signature above internal`,
  });
  if (found === "never") {
    return {
      ...base,
      licence,
      severity: found,
      verdict: "block",
      reason: "a licence on the never-list",
    };
  }
  if (found === "unknown") {
    return {
      ...base,
      licence,
      severity: found,
      verdict: "block",
      reason:
        "a licence licence/allowlist.json does not name: classify it there, for counsel",
    };
  }
  if (found === "allowed") {
    return {
      ...base,
      licence,
      severity: found,
      verdict: "pass",
      reason: "MIT, Apache-2.0 or BSD",
    };
  }
  if (found === "permissive")
    return waits("permissive, but not literally on our list");
  const kindOf = componentKindSchema.safeParse(kind);
  const aggregated =
    kindOf.success && allowlist.aggregationKinds.includes(kindOf.data);
  if (!aggregated && !reading?.copyleftAccepted) {
    return {
      ...base,
      licence,
      severity: found,
      verdict: "block",
      reason: `copyleft in a ${kind}: name it in licence/allowlist.json with why it is acceptable, for counsel`,
    };
  }
  return waits(
    aggregated
      ? "copyleft, as a separate program or library (aggregation)"
      : `copyleft, named for counsel: ${reading?.copyleftAccepted ?? ""}`
  );
}

export function checkSignature(
  allowlistBytes: Buffer,
  signers: Signers,
  signature: AllowlistSignature | undefined
): SignatureState {
  if (!signature)
    return {
      state: "unsigned",
      reason: "counsel has not signed licence/allowlist.json",
    };
  const signer = signers.signers.find(({ id }) => id === signature.signer);
  if (!signer)
    return {
      state: "invalid",
      reason: `the signer "${signature.signer}" is not in licence/signers.json`,
    };
  const sum = createHash("sha256").update(allowlistBytes).digest("hex");
  if (sum !== signature.allowlistSha256) {
    return {
      state: "invalid",
      reason: "licence/allowlist.json changed after it was signed",
    };
  }
  const valid = verify(
    null,
    allowlistBytes,
    createPublicKey(signer.publicKey),
    Buffer.from(signature.signature, "base64")
  );
  return valid
    ? {
        state: "signed",
        signer: signer.name,
        reason: `signed by ${signer.name}`,
      }
    : {
        state: "invalid",
        reason: "the signature does not verify against the signer's key",
      };
}

export function gateLicences(input: {
  readonly sbom: Sbom;
  readonly allowlist: Allowlist;
  readonly stage: Stage;
  readonly signature: SignatureState;
}): LicenceReport {
  const { sbom, allowlist, stage, signature } = input;
  const signed = signature.state === "signed";
  const findings = sbom.components.map((component) =>
    judgeComponent(component, allowlist, stage, signed)
  );
  const blocked = findings.filter(({ verdict }) => verdict === "block");
  const awaitingCounsel = findings.filter(
    ({ verdict }) => verdict === "counsel"
  );
  const failures = [
    ...(signature.state === "invalid"
      ? [`The allow-list's signature: ${signature.reason}.`]
      : []),
    ...(sbom.components.length === 0
      ? ["The SBOM lists no components: the gate is blind."]
      : []),
    ...blocked.map(
      ({ kind, name, version, licence, reason }) =>
        `${kind} ${name}${version ? ` ${version}` : ""} (${licence}): ${reason}.`
    ),
  ];
  return {
    stage,
    passed: failures.length === 0,
    signature,
    findings,
    blocked,
    awaitingCounsel,
    failures,
  };
}

/** What waits on counsel, one line per licence, for the lock and the founders. */
export function counselSummary(report: LicenceReport): string[] {
  const byLicence = new Map<string, string[]>();
  for (const finding of report.awaitingCounsel) {
    const names = byLicence.get(finding.licence) ?? [];
    names.push(finding.name);
    byLicence.set(finding.licence, names);
  }
  return [...byLicence.entries()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(
      ([licence, names]) =>
        `${licence}: ${[...new Set(names)].toSorted().join(", ")}`
    );
}
