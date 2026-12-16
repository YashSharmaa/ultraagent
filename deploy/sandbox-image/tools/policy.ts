/**
 * What the image's inputs must say before anything is built (decisions HX11, HX50):
 * every base pinned by digest; the Dockerfile's defaults equal to image.json's
 * pins; every wheel and npm package pinned with a hash; nothing on the
 * allow-list's never-list in any package list; no install that skips its hash.
 * Read from the files alone, so `pnpm check` runs it with no Docker host.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { Allowlist, ImageSpec } from "./spec.ts";

const nodePackageSchema = z.object({
  dependencies: z.record(z.string(), z.string()).default({}),
});
const nodeLockSchema = z.object({
  packages: z.record(
    z.string(),
    z.object({
      resolved: z.string().optional(),
      integrity: z.string().optional(),
    })
  ),
});

export interface PolicyInputs {
  readonly dockerfile: string;
  readonly aptPackages: string;
  readonly requirementsIn: string;
  readonly requirementsLock: string;
  readonly nodePackage: string;
  readonly nodeLock: string;
}

export function readPolicyInputs(folder: string): PolicyInputs {
  const read = (file: string) => readFileSync(path.join(folder, file), "utf8");
  return {
    dockerfile: read("Dockerfile"),
    aptPackages: read("apt-packages.txt"),
    requirementsIn: read("requirements.in"),
    requirementsLock: read("requirements.lock"),
    nodePackage: read("node/package.json"),
    nodeLock: read("node/package-lock.json"),
  };
}

function isNever(kind: string, name: string, allowlist: Allowlist) {
  const key = `${kind}:${name.toLowerCase()}`;
  return allowlist.never.some(({ component }) =>
    component.endsWith("*")
      ? key.startsWith(component.slice(0, -1))
      : key === component
  );
}

/** The Dockerfile's `ARG NAME=value` defaults, first one wins. */
function argDefaults(dockerfile: string) {
  const found = new Map<string, string>();
  for (const [, name, value] of dockerfile.matchAll(
    /^ARG\s+([A-Z0-9_]+)=(\S+)\s*$/gmu
  )) {
    if (name && value && !found.has(name)) found.set(name, value);
  }
  return found;
}

function aptNames(text: string) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

function lockedWheels(lock: string) {
  const pins = new Map<string, { version: string; hashes: number }>();
  let current: string | undefined;
  for (const line of lock.split("\n")) {
    const pin = /^([A-Za-z0-9][\w.-]*)==([\w.+!-]+)/u.exec(line);
    if (pin?.[1] && pin[2]) {
      current = pin[1].toLowerCase().replace(/[-_.]+/gu, "-");
      pins.set(current, { version: pin[2], hashes: 0 });
    } else if (current && /--hash=sha256:[0-9a-f]{64}/u.test(line)) {
      const entry = pins.get(current);
      if (entry) pins.set(current, { ...entry, hashes: entry.hashes + 1 });
    }
  }
  return pins;
}

export function checkPolicy(
  inputs: PolicyInputs,
  spec: ImageSpec,
  allowlist: Allowlist
): string[] {
  const problems: string[] = [];
  const stages = new Set<string>();

  // Every FROM is a stage built above, or the pinned base through its argument.
  for (const [, from, stage] of inputs.dockerfile.matchAll(
    /^FROM\s+(\S+)(?:\s+AS\s+(\S+))?\s*$/gimu
  )) {
    if (!from) continue;
    if (
      !(
        from === "${BASE}" ||
        stages.has(from) ||
        /@sha256:[0-9a-f]{64}$/u.test(from)
      )
    ) {
      problems.push(
        `Dockerfile: FROM ${from} is neither a stage nor pinned by digest.`
      );
    }
    if (stage) stages.add(stage);
  }

  const args = argDefaults(inputs.dockerfile);
  const expected = {
    BASE: `${spec.base.image}@${spec.base.digest}`,
    DEBIAN_SNAPSHOT: spec.debianSnapshot,
    SOURCE_DATE_EPOCH: String(spec.sourceDateEpoch),
    FFMPEG_BASE: `https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/${spec.ffmpeg.release}`,
    FFMPEG_AMD64_FILE: spec.ffmpeg.assets["linux/amd64"].file,
    FFMPEG_AMD64_SHA256: spec.ffmpeg.assets["linux/amd64"].sha256,
    FFMPEG_ARM64_FILE: spec.ffmpeg.assets["linux/arm64"].file,
    FFMPEG_ARM64_SHA256: spec.ffmpeg.assets["linux/arm64"].sha256,
  } satisfies Record<string, string>;
  for (const [name, value] of Object.entries(expected)) {
    if (args.get(name) !== value) {
      problems.push(
        `Dockerfile: ARG ${name} defaults to ${args.get(name) ?? "nothing"}, but image.json says ${value}.`
      );
    }
  }
  if (
    /\bpip\b[^\n]*\binstall\b/u.test(inputs.dockerfile) &&
    !/--require-hashes/u.test(inputs.dockerfile)
  ) {
    problems.push("Dockerfile: pip installs without --require-hashes.");
  }
  if (/\bnpm\s+(?:install|i)\b/u.test(inputs.dockerfile)) {
    problems.push(
      "Dockerfile: npm install resolves at build time; use npm ci from the lockfile."
    );
  }
  if (
    /\bnpm\s+ci\b/u.test(inputs.dockerfile) &&
    !/--ignore-scripts/u.test(inputs.dockerfile)
  ) {
    problems.push(
      "Dockerfile: npm ci runs the packages' install scripts; pass --ignore-scripts."
    );
  }
  if (/\|\s*(?:ba)?sh\b/u.test(inputs.dockerfile)) {
    problems.push("Dockerfile: a download is piped into a shell.");
  }

  for (const name of aptNames(inputs.aptPackages)) {
    if (!/^[a-z0-9][a-z0-9.+-]*$/u.test(name))
      problems.push(`apt-packages.txt: "${name}" is not a package name.`);
    if (isNever("debian-package", name, allowlist))
      problems.push(`apt-packages.txt: ${name} is on the never-list.`);
  }

  for (const line of inputs.requirementsIn.split("\n").map((l) => l.trim())) {
    if (!line || line.startsWith("#")) continue;
    if (!/^[A-Za-z0-9][\w.-]*(\[[\w,.-]+\])?==[\w.+!-]+$/u.test(line)) {
      problems.push(`requirements.in: "${line}" is not pinned with ==.`);
    }
  }
  if (
    /^\s*(-e\s|git\+|https?:\/\/(?!pypi\.org\/simple))/mu.test(
      inputs.requirementsLock
    )
  ) {
    problems.push(
      "requirements.lock: holds an editable, a VCS or a direct address."
    );
  }
  const wheels = lockedWheels(inputs.requirementsLock);
  if (wheels.size === 0) problems.push("requirements.lock: no pins found.");
  for (const [name, { hashes }] of wheels) {
    if (hashes === 0)
      problems.push(`requirements.lock: ${name} has no sha256.`);
    if (isNever("python-package", name, allowlist))
      problems.push(`requirements.lock: ${name} is on the never-list.`);
  }

  const nodePackage = nodePackageSchema.parse(JSON.parse(inputs.nodePackage));
  for (const [name, version] of Object.entries(nodePackage.dependencies)) {
    if (!/^\d+\.\d+\.\d+$/u.test(version))
      problems.push(
        `node/package.json: ${name} is not an exact version (${version}).`
      );
  }
  const nodeLock = nodeLockSchema.parse(JSON.parse(inputs.nodeLock));
  for (const [key, entry] of Object.entries(nodeLock.packages)) {
    if (!key) continue;
    const name = key.slice(
      key.lastIndexOf("node_modules/") + "node_modules/".length
    );
    if (!entry.integrity?.startsWith("sha512-"))
      problems.push(`node/package-lock.json: ${name} has no sha512 integrity.`);
    if (!entry.resolved?.startsWith("https://registry.npmjs.org/")) {
      problems.push(
        `node/package-lock.json: ${name} does not come from the npm registry.`
      );
    }
    if (isNever("npm-package", name, allowlist))
      problems.push(`node/package-lock.json: ${name} is on the never-list.`);
  }
  return problems;
}
