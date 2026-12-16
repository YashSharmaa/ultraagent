/**
 * The runner's project vault (HX24) end to end on real folders: a workspace tarred by the system's
 * own `tar`, as a runner hands one over, is sealed into our format with its link left out, stored
 * under a name that says its project and generation, and opened back into a tar the system's `tar`
 * reads, byte for byte. A wrong key, a copy that is not the one recorded, or another project's name
 * is refused. Made-up files only.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { newAgeKeyPair } from "../age";
import { createProjectVault, snapshotKeyParts } from "../project-vault";
import type { SealedObjects } from "../project-vault";

const project = "fedcba9876543210fedcba9876543210";
const made: string[] = [];

function folder() {
  const path = mkdtempSync(join(tmpdir(), "oi-vault-"));
  made.push(path);
  return path;
}

afterEach(() => {
  for (const path of made.splice(0))
    rmSync(path, { recursive: true, force: true });
});

function memoryObjects() {
  const kept = new Map<string, Buffer>();
  const objects: SealedObjects = {
    async put(key, body) {
      const parts: Uint8Array[] = [];
      for await (const part of body) parts.push(part);
      kept.set(key, Buffer.concat(parts));
    },
    get(key) {
      const bytes = kept.get(key);
      return Promise.resolve(
        bytes === undefined
          ? undefined
          : (async function* whole() {
              yield bytes;
            })()
      );
    },
  };
  return { objects, kept };
}

async function* once(bytes: Uint8Array) {
  yield bytes;
}

async function collect(stream: AsyncIterable<Uint8Array>) {
  const parts: Uint8Array[] = [];
  for await (const part of stream) parts.push(part);
  return Buffer.concat(parts);
}

/** The system's own tar of a folder, as a runner's copy of a workspace would be. */
function tarOf(root: string) {
  // No AppleDouble files from a Mac's tar: a Linux runner's copy has none.
  const run = spawnSync("/usr/bin/tar", ["-C", root, "-cf", "-", "."], {
    maxBuffer: 64 * 1024 * 1024,
    env: { NODE_ENV: "test", PATH: "/usr/bin:/bin", COPYFILE_DISABLE: "1" },
  });
  expect(run.status).toBe(0);
  return run.stdout;
}

function workspace() {
  const root = folder();
  mkdirSync(join(root, "out/charts"), { recursive: true });
  mkdirSync(join(root, ".ipython"));
  writeFileSync(
    join(root, "out/charts/spend.csv"),
    "month,total\n2026-10,4512.25\n"
  );
  writeFileSync(join(root, "make.sh"), "#!/bin/sh\n");
  chmodSync(join(root, "make.sh"), 0o755);
  writeFileSync(join(root, ".ipython/history"), "kernel scratch");
  const long = `${"a-long-folder-name/".repeat(7)}result-with-a-long-name.json`;
  mkdirSync(join(root, long.split("/").slice(0, -1).join("/")), {
    recursive: true,
  });
  writeFileSync(join(root, long), "{}");
  symlinkSync("/etc/passwd", join(root, "out/passwd"));
  return { root, long };
}

describe("the project vault", () => {
  it("seals a runner's tar into our format and opens it back into one any tar reads", async () => {
    const { root, long } = workspace();
    const keys = newAgeKeyPair();
    const { objects, kept } = memoryObjects();
    const vault = createProjectVault({
      objects,
      spoolDir: folder(),
      now: () => 1_700_000_000_000,
    });
    const signal = new AbortController().signal;

    const sealed = await vault.seal({
      project,
      generation: 7,
      sealTo: keys.recipient,
      tar: once(tarOf(root)),
      signal,
    });
    expect(snapshotKeyParts(sealed.snapshot)).toEqual({
      project,
      generation: 7,
    });
    expect(sealed.skipped.links).toBe(1);
    expect(sealed.skipped.excluded).toBeGreaterThanOrEqual(1);
    const stored = kept.get(sealed.snapshot);
    expect(stored?.length).toBe(sealed.bytes);
    expect(stored?.includes("4512.25")).toBe(false);

    const plain = await collect(
      await vault.open({
        project,
        snapshot: sealed.snapshot,
        openWith: keys.identity,
        signal,
        sha256: sealed.sha256,
      })
    );
    const target = folder();
    const untar = spawnSync("/usr/bin/tar", ["-C", target, "-xf", "-"], {
      input: plain,
    });
    expect(untar.status).toBe(0);
    expect(
      readFileSync(join(target, "out/charts/spend.csv"), "utf8")
    ).toContain("4512.25");
    expect(readFileSync(join(target, long), "utf8")).toBe("{}");
    expect(statSync(join(target, "make.sh")).mode & 0o111).not.toBe(0);
    expect(readdirSync(join(target, "out"))).toEqual(["charts"]);
    expect(readdirSync(target)).not.toContain(".ipython");
    // Its working copy on the runner's disk is gone.
    expect(readdirSync(made[1] ?? "")).toEqual([]);
  });

  it("refuses the wrong key, a copy that is not the one recorded, and another project's name", async () => {
    const { root } = workspace();
    const keys = newAgeKeyPair();
    const { objects } = memoryObjects();
    const vault = createProjectVault({
      objects,
      spoolDir: folder(),
      now: () => 0,
    });
    const signal = new AbortController().signal;
    const sealed = await vault.seal({
      project,
      generation: 1,
      sealTo: keys.recipient,
      tar: once(tarOf(root)),
      signal,
    });

    await expect(
      collect(
        await vault.open({
          project,
          snapshot: sealed.snapshot,
          openWith: newAgeKeyPair().identity,
          signal,
        })
      )
    ).rejects.toMatchObject({ code: "age.no_match" });
    await expect(
      collect(
        await vault.open({
          project,
          snapshot: sealed.snapshot,
          openWith: keys.identity,
          signal,
          sha256: "0".repeat(64),
        })
      )
    ).rejects.toMatchObject({ code: "project.hash_mismatch" });
    await expect(
      vault.open({
        project: "0".repeat(32),
        snapshot: sealed.snapshot,
        openWith: keys.identity,
        signal,
      })
    ).rejects.toMatchObject({ code: "project.wrong_project" });
  });
});
