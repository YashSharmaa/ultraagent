/**
 * The image's gates, run by ./build.sh on the build host (decisions HX11, HX50).
 *
 *   node tools/cli.ts check  --platform P --engine E --image-id ID --skills DIR --work DIR [--write-lock]
 *   node tools/cli.ts repro  --platform P --first ID --second ID [--write-lock]
 *   node tools/cli.ts bundle --name models --out DIR
 *   node tools/cli.ts gate   --sbom FILE [--stage internal|beta|live]
 *   node tools/cli.ts sign   --key FILE --signer ID
 *
 * `check` reads what build.sh collected from the built machine (the self-check,
 * the SBOM, the manifest, `ffmpeg -version`, the engine's inspect and the
 * compressed size), passes or fails each gate, and only when all pass writes
 * the SBOM to sbom/ and the platform's entry to image.lock.json.
 */
import { createPrivateKey, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { checkBudget } from "./budget.ts";
import { packBundle } from "./bundles.ts";
import { readFfmpegVersion } from "./ffmpeg.ts";
import { fileSha256, jsonSha256, treeSha256 } from "./hashes.ts";
import {
  checkSignature,
  counselSummary,
  gateLicences,
  type Stage,
} from "./licence.ts";
import { currentInputs, readLock, writeLock } from "./lock.ts";
import { checkPolicy, readPolicyInputs } from "./policy.ts";
import {
  allowlistSchema,
  bundlesSchema,
  files,
  imageFolder,
  imageSpecSchema,
  lockSchema,
  readJson,
  sbomSchema,
  selfcheckSchema,
  signatureSchema,
  signersSchema,
  type BuiltPlatform,
  type ImageLock,
} from "./spec.ts";

const platformOption = z.enum(["linux/amd64", "linux/arm64"]);
const engineOption = z.enum(["docker", "podman"]);
const stageOption = z.enum(["internal", "beta", "live"]);
/** `docker image inspect` and `podman image inspect` both print an array with Size in bytes. */
const inspectSchema = z
  .array(z.object({ Size: z.number().int().positive() }))
  .min(1);
const manifestSchema = z.object({
  skillsTreeSha256: z.string(),
  components: z.record(z.string(), z.number().int()),
});

const say = (line: string) => process.stdout.write(`${line}\n`);

const lockDescription =
  "Written by ./build.sh check and repro (decision HX50): the inputs each image was built from, and what its gates found. Never edited by hand.";

function option(argv: readonly string[], name: string) {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
}

function required(argv: readonly string[], name: string) {
  const value = option(argv, name);
  if (!value) throw new Error(`--${name} is required`);
  return value;
}

export function loadSignatureState() {
  const signers = readJson(files.signers, signersSchema);
  const signature = existsSync(files.signature)
    ? readJson(files.signature, signatureSchema)
    : undefined;
  return checkSignature(readFileSync(files.allowlist), signers, signature);
}

function emptyLock(): ImageLock {
  return lockSchema.parse({
    schema: 1,
    description: lockDescription,
    inputs: {},
    platforms: {},
    bundles: {},
  });
}

async function check(argv: readonly string[]) {
  const platform = platformOption.parse(required(argv, "platform"));
  const work = required(argv, "work");
  const skills = required(argv, "skills");
  const engine = engineOption.parse(required(argv, "engine"));
  const spec = readJson(files.spec, imageSpecSchema);
  const allowlist = readJson(files.allowlist, allowlistSchema);
  const failures: string[] = [];

  const policy = checkPolicy(readPolicyInputs(imageFolder), spec, allowlist);
  failures.push(...policy);
  say(
    `Inputs: ${policy.length === 0 ? "pinned and clean" : `${String(policy.length)} problems`}`
  );

  let selfcheckSummary: BuiltPlatform["selfcheck"] = {
    passed: 0,
    skipped: [],
    runtime: "unknown",
  };
  try {
    const selfcheck = readJson(
      path.join(work, "selfcheck.json"),
      selfcheckSchema
    );
    const failed = selfcheck.checks.filter(
      ({ outcome }) => outcome === "failed"
    );
    selfcheckSummary = {
      passed: selfcheck.checks.filter(({ outcome }) => outcome === "ok").length,
      skipped: selfcheck.checks
        .filter(({ outcome }) => outcome === "skipped")
        .map(({ name }) => name),
      runtime: selfcheck.versions?.kernel ?? "unknown",
    };
    for (const entry of failed)
      failures.push(`Self-check ${entry.name} failed: ${entry.detail ?? ""}`);
    if (selfcheck.status !== "ok" && failed.length === 0)
      failures.push("The self-check did not finish.");
    say(
      `Self-check: ${String(selfcheckSummary.passed)} passed, ${String(failed.length)} failed, ${String(selfcheckSummary.skipped.length)} skipped (${selfcheckSummary.skipped.join(", ") || "none"}) on ${selfcheckSummary.runtime}`
    );
  } catch (error) {
    failures.push(
      `The self-check printed no result: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const sbomText = readFileSync(path.join(work, "sbom.cdx.json"));
  const sbom = sbomSchema.parse(JSON.parse(sbomText.toString("utf8")));
  const signature = loadSignatureState();
  const licences = gateLicences({
    sbom,
    allowlist,
    stage: "internal",
    signature,
  });
  failures.push(...licences.failures);
  say(
    `Licences: ${String(sbom.components.length)} components, ${String(licences.blocked.length)} blocked, ${String(licences.awaitingCounsel.length)} waiting on counsel; the allow-list is ${signature.state}`
  );

  const ffmpeg = readFfmpegVersion(
    readFileSync(path.join(work, "ffmpeg-version.txt"), "utf8")
  );
  failures.push(...ffmpeg.problems.map((problem) => `FFmpeg: ${problem}`));
  say(
    `FFmpeg ${ffmpeg.version}: ${ffmpeg.licence}${ffmpeg.problems.length ? `, ${ffmpeg.problems.join("; ")}` : ", no GPL or nonfree part"}`
  );

  const [inspected] = inspectSchema.parse(
    JSON.parse(readFileSync(path.join(work, "inspect.json"), "utf8"))
  );
  const measured = {
    uncompressedBytes: inspected?.Size ?? 0,
    compressedBytes: Number(
      readFileSync(path.join(work, "compressed-bytes.txt"), "utf8").trim()
    ),
  };
  const budget = checkBudget(spec.budget, measured);
  if (!budget.passed) failures.push(`Size: ${budget.lines.join("; ")}`);
  for (const line of budget.lines) say(`Size: ${line}`);

  const manifest = manifestSchema.parse(
    JSON.parse(readFileSync(path.join(work, "manifest.json"), "utf8"))
  );
  const skillsHash = treeSha256(skills);
  if (manifest.skillsTreeSha256 !== skillsHash) {
    failures.push(
      `The image holds other skills than ${skills}: rebuild it (image ${manifest.skillsTreeSha256}, repository ${skillsHash}).`
    );
  }

  if (failures.length > 0) {
    say("\nNot recorded. What failed:");
    for (const failure of failures) say(`- ${failure}`);
    process.exitCode = 1;
    return;
  }
  say("Every gate passed.");
  if (!argv.includes("--write-lock")) return;

  mkdirSync(path.dirname(files.sbomFor(platform)), { recursive: true });
  writeFileSync(files.sbomFor(platform), sbomText);
  const lock = readLock() ?? emptyLock();
  const previous = lock.platforms[platform];
  const imageId = required(argv, "image-id");
  const entry: BuiltPlatform = {
    state: "built",
    imageId,
    engine,
    builtOn:
      option(argv, "built-on") ??
      (engine === "podman"
        ? "a local runner (Podman machine, gVisor as its default runtime; build steps with chroot isolation)"
        : "a Docker host with Buildx"),
    uncompressedBytes: measured.uncompressedBytes,
    compressedBytes: measured.compressedBytes,
    sbomSha256: jsonSha256(sbomText.toString("utf8")),
    components: manifest.components,
    licenceGate: {
      stage: "internal",
      allowlistSigned: signature.state === "signed",
      awaitingCounsel: counselSummary(licences),
    },
    // Reached only with no failure above, so FFmpeg's own problems (tools/ffmpeg.ts: --enable-gpl,
    // --enable-nonfree, or a library FFmpeg-Builds keeps out of LGPL builds) were none (HX212).
    ffmpeg: { version: ffmpeg.version, gplFree: true, licence: ffmpeg.licence },
    selfcheck: selfcheckSummary,
    reproducible:
      previous?.state === "built" &&
      previous.imageId === imageId &&
      previous.reproducible.checked
        ? previous.reproducible
        : {
            checked: false,
            reason: "not yet built twice from nothing (./build.sh repro)",
          },
  };
  // A platform image.json names that no build here has made yet waits, with why.
  const waiting = Object.fromEntries(
    spec.platforms
      .filter(
        (other) =>
          other !== platform && lock.platforms[other]?.state !== "built"
      )
      .map((other) => [
        other,
        lock.platforms[other] ?? {
          state: "waiting" as const,
          reason: `not built yet: run ./build.sh build and check --platform ${other} on a ${other} Docker or Podman host, or under emulation`,
        },
      ])
  );
  writeLock({
    ...lock,
    description: lockDescription,
    inputs: currentInputs(skills),
    platforms: { ...lock.platforms, ...waiting, [platform]: entry },
  });
  say(`Recorded ${platform} in image.lock.json and sbom/.`);
}

function repro(argv: readonly string[]) {
  const platform = platformOption.parse(required(argv, "platform"));
  const first = required(argv, "first");
  const second = required(argv, "second");
  const same = first === second;
  process.stdout.write(
    same
      ? `Reproducible: both builds are ${first}\n`
      : `Not reproducible: ${first} then ${second}\n`
  );
  if (!same) process.exitCode = 1;
  if (!argv.includes("--write-lock") || !same) return;
  const lock = readLock();
  const entry = lock?.platforms[platform];
  if (!lock || entry?.state !== "built" || entry.imageId !== first) {
    process.stdout.write(
      "Run ./build.sh check on this build first, then record the repeat.\n"
    );
    process.exitCode = 1;
    return;
  }
  writeLock({
    ...lock,
    platforms: {
      ...lock.platforms,
      [platform]: {
        ...entry,
        reproducible: {
          checked: true,
          firstImageId: first,
          secondImageId: second,
        },
      },
    },
  });
}

async function bundle(argv: readonly string[]) {
  const name = required(argv, "name");
  const out = required(argv, "out");
  const spec = readJson(files.spec, imageSpecSchema);
  const manifest = readJson(files.bundles, bundlesSchema);
  const entry = manifest.bundles[name];
  if (!entry)
    throw new Error(`No bundle named ${name} in bundles/bundles.json`);
  if (entry.status !== "ready")
    throw new Error(`The ${name} bundle is held: ${entry.reason}`);
  const packed = await packBundle(name, entry, out, spec.sourceDateEpoch);
  process.stdout.write(
    `${packed.tarPath}: ${String(packed.files)} files, ${String(packed.bytes)} bytes, sha256 ${packed.tarSha256}\n`
  );
  const lock = readLock() ?? emptyLock();
  writeLock({
    ...lock,
    bundles: {
      ...lock.bundles,
      [name]: {
        tarSha256: packed.tarSha256,
        bytes: packed.bytes,
        files: packed.files,
      },
    },
  });
}

function gate(argv: readonly string[]) {
  const sbom = readJson(required(argv, "sbom"), sbomSchema);
  const allowlist = readJson(files.allowlist, allowlistSchema);
  const stage: Stage = stageOption.parse(option(argv, "stage") ?? "internal");
  const report = gateLicences({
    sbom,
    allowlist,
    stage,
    signature: loadSignatureState(),
  });
  const out = process.stdout;
  out.write(
    `Stage ${stage}: ${report.passed ? "passes" : "blocked"}; the allow-list is ${report.signature.state} (${report.signature.reason})\n`
  );
  for (const line of counselSummary(report))
    out.write(`waits on counsel: ${line}\n`);
  for (const failure of report.failures) out.write(`BLOCK ${failure}\n`);
  if (!report.passed) process.exitCode = 1;
}

/** Counsel (or a founder holding counsel's key) signs the allow-list's exact bytes. */
function signAllowlist(argv: readonly string[]) {
  const key = createPrivateKey(readFileSync(required(argv, "key")));
  const bytes = readFileSync(files.allowlist);
  const signature = signatureSchema.parse({
    schema: 1,
    signer: required(argv, "signer"),
    allowlistSha256: fileSha256(files.allowlist),
    signature: sign(null, bytes, key).toString("base64"),
    signedAt: new Date().toISOString(),
  });
  writeFileSync(files.signature, `${JSON.stringify(signature, null, 2)}\n`);
  process.stdout.write(`Signed: ${loadSignatureState().reason}\n`);
}

async function runCli(argv: readonly string[]) {
  const [command, ...rest] = argv;
  if (command === "check") await check(rest);
  else if (command === "repro") repro(rest);
  else if (command === "bundle") await bundle(rest);
  else if (command === "gate") gate(rest);
  else if (command === "sign") signAllowlist(rest);
  else {
    process.stdout.write(
      `${readFileSync(new URL(import.meta.url), "utf8")
        .split("\n")
        .slice(1, 9)
        .join("\n")}\n`
    );
    process.exitCode = 64;
  }
}

if (import.meta.main) {
  try {
    await runCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`
    );
    process.exitCode = 1;
  }
}
