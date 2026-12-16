/**
 * The licence gate, read off the machine (decisions HX15 and HX42). Whatever brings a project in
 * from outside (the founders' `git` and `packages` presets, fetch then seal) asks this before any
 * of it runs: the project's licence file and its package metadata, read by our code, must both
 * say MIT, Apache-2.0 or BSD, or it is held with the licence named. Unknown is held.
 */
import type { SessionContext } from "eve/context";
import { z } from "zod";
import { licenceGate } from "@core/compute/licence";
import type { LicenceVerdict } from "@core/compute/licence";

type Sandbox = Awaited<ReturnType<SessionContext["getSandbox"]>>;

const licenceFiles = [
  "LICENSE",
  "LICENSE.md",
  "LICENSE.txt",
  "LICENCE",
  "LICENCE.md",
  "COPYING",
  "COPYING.md",
] as const;

/** A licence file is short: past this it is read only as far as this. */
const licenceFileChars = 64 * 1024;

/** `license = "MIT"`, or `license = { text = "MIT" }`, as TOML and setup.cfg write it. */
const tomlLicence =
  /^\s*license(?:-expression)?\s*=\s*(?:"([^"\n]+)"|'([^'\n]+)'|\{[^}\n]*\b(?:text|expression)\s*=\s*"([^"\n]+)"[^}\n]*\}|([^\n"'{]+))\s*$/imu;

function stated(match: RegExpExecArray | null) {
  if (!match) return undefined;
  return (match[1] ?? match[2] ?? match[3] ?? match[4])?.trim();
}

/** `package.json`'s own `license`, as written, or none where the file is not JSON. */
function packageLicenceOf(text: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  const read = z.looseObject({ license: z.string() }).safeParse(parsed);
  return read.success ? read.data.license : undefined;
}

/** What each package file in the project says its licence is, as written. */
function metadataLicences(files: {
  readonly packageJson?: string | null | undefined;
  readonly pyproject?: string | null | undefined;
  readonly setupCfg?: string | null | undefined;
  readonly cargo?: string | null | undefined;
}) {
  const found: string[] = [];
  if (files.packageJson) {
    const declared = packageLicenceOf(files.packageJson);
    // A package file we cannot read says no licence, and no licence is held.
    if (declared !== undefined) found.push(declared);
  }
  for (const text of [files.pyproject, files.setupCfg, files.cargo]) {
    const value = text ? stated(tomlLicence.exec(text)) : undefined;
    if (value !== undefined && value !== "") found.push(value);
  }
  return found;
}

/** The gate for the project at `directory` on this machine. Read only; nothing is run. */
export async function licenceOfProject(
  sandbox: Sandbox,
  directory: string
): Promise<LicenceVerdict> {
  const at = (name: string) => `${directory.replace(/\/+$/u, "")}/${name}`;
  const read = (name: string) =>
    sandbox.readTextFile({ path: at(name) }).then(
      (text) => text,
      () => null
    );
  const licences = await Promise.all(licenceFiles.map(read));
  const licenceFile = licences.find(
    (text) => text !== null && text.trim() !== ""
  );
  const [packageJson, pyproject, setupCfg, cargo] = await Promise.all(
    ["package.json", "pyproject.toml", "setup.cfg", "Cargo.toml"].map(read)
  );
  return licenceGate({
    licenceFile: licenceFile?.slice(0, licenceFileChars) ?? undefined,
    metadata: metadataLicences({ packageJson, pyproject, setupCfg, cargo }),
  });
}
