/**
 * A slot on disk to a sealed snapshot and back (HX24), on real temporary folders: what is kept
 * and what is left out (links, kernel scratch), that the sealed bytes say nothing in clear, and
 * that a wrong key, a changed byte, a file that changed while it was copied, a planted extra or a
 * name that climbs out each fail with the slot left empty. Made-up files only.
 */
import { createHash } from "node:crypto";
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
import { zstdCompressSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildManifest,
  manifestPath,
  tarEnd,
  tarEntryHeader,
  tarPadding,
} from "@core/compute/project-format";
import { encryptTo, newAgeKeyPair } from "../age";
import { packProject, unpackProject } from "../project-archive";

const project = "0123456789abcdef0123456789abcdef";
const caps = { maxBytes: 10_000_000, maxFiles: 1000, maxFileBytes: 5_000_000 };
const made: string[] = [];

function folder() {
  const path = mkdtempSync(join(tmpdir(), "oi-slot-"));
  made.push(path);
  return path;
}

afterEach(() => {
  for (const path of made.splice(0))
    rmSync(path, { recursive: true, force: true });
});

async function collect(stream: AsyncIterable<Uint8Array>) {
  const parts: Uint8Array[] = [];
  for await (const part of stream) parts.push(part);
  return Buffer.concat(parts);
}

async function* once(bytes: Uint8Array) {
  yield bytes;
}

function slotWithWork() {
  const root = folder();
  mkdirSync(join(root, "in"));
  mkdirSync(join(root, "out/charts"), { recursive: true });
  mkdirSync(join(root, "empty"));
  mkdirSync(join(root, ".ipython/profile_default"), { recursive: true });
  mkdirSync(join(root, "src/__pycache__"), { recursive: true });
  writeFileSync(
    join(root, "in/statement.csv"),
    "date,amount\n2026-11-01,-123.45\n"
  );
  writeFileSync(
    join(root, "out/charts/spend.png"),
    Buffer.alloc(200_000, 0xab)
  );
  writeFileSync(join(root, "run.sh"), "#!/bin/sh\necho hi\n");
  chmodSync(join(root, "run.sh"), 0o755);
  writeFileSync(
    join(root, ".ipython/profile_default/history.sqlite"),
    "planted-kernel-history"
  );
  writeFileSync(join(root, "src/__pycache__/a.pyc"), "cache");
  const long = `${"nested-folder/".repeat(9)}a-file-name-long-enough-to-need-pax.txt`;
  mkdirSync(join(root, long.split("/").slice(0, -1).join("/")), {
    recursive: true,
  });
  writeFileSync(join(root, long), "deep");
  // A link out of the slot: a host-side copy that followed it would read the host.
  symlinkSync("/etc/hosts", join(root, "in/hosts-link"));
  return { root, long };
}

function byName(left: string, right: string) {
  return left.localeCompare(right);
}

async function sealedOf(root: string, recipient: string, generation = 4) {
  const sealed = await packProject({
    root,
    project,
    generation,
    parent: generation - 1,
    branch: null,
    recipient,
    caps,
    now: () => 1_700_000_000_000,
  });
  const bytes = await collect(sealed.chunks);
  const { manifest, sha256, bytes: length } = await sealed.result;
  expect(length).toBe(bytes.length);
  return { bytes, manifest, sha256 };
}

describe("a snapshot of a slot", () => {
  it("keeps the work, leaves out links and kernel scratch, and restores byte for byte", async () => {
    const { root, long } = slotWithWork();
    const keys = newAgeKeyPair();
    const { bytes, manifest, sha256 } = await sealedOf(root, keys.recipient);

    expect(manifest.files.map((file) => file.path).toSorted(byName)).toEqual(
      ["in/statement.csv", long, "out/charts/spend.png", "run.sh"].toSorted(
        byName
      )
    );
    expect(manifest.skipped).toEqual({ links: 1, special: 0, excluded: 2 });
    expect(sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    // Sealed: nothing they wrote, and no name of theirs, is readable in it.
    expect(bytes.includes("-123.45")).toBe(false);
    expect(bytes.includes("statement")).toBe(false);
    expect(bytes.includes("planted-kernel-history")).toBe(false);

    const target = folder();
    const restored = await unpackProject({
      root: target,
      project,
      generation: 4,
      identity: keys.identity,
      caps,
      sha256,
      sealed: once(bytes),
    });
    expect(restored.files).toHaveLength(4);
    expect(readFileSync(join(target, "in/statement.csv"), "utf8")).toContain(
      "-123.45"
    );
    expect(
      readFileSync(join(target, "out/charts/spend.png")).equals(
        Buffer.alloc(200_000, 0xab)
      )
    ).toBe(true);
    expect(readFileSync(join(target, long), "utf8")).toBe("deep");
    expect(statSync(join(target, "run.sh")).mode & 0o111).not.toBe(0);
    expect(statSync(join(target, "empty")).isDirectory()).toBe(true);
    expect(readdirSync(join(target, "in"))).toEqual(["statement.csv"]);
    expect(readdirSync(target)).not.toContain(".ipython");
  });

  it("opens with no key but the project's own, and leaves the slot empty when it cannot", async () => {
    const { root } = slotWithWork();
    const keys = newAgeKeyPair();
    const { bytes, sha256 } = await sealedOf(root, keys.recipient);
    const target = folder();
    await expect(
      unpackProject({
        root: target,
        project,
        generation: 4,
        identity: newAgeKeyPair().identity,
        caps,
        sha256,
        sealed: once(bytes),
      })
    ).rejects.toMatchObject({ code: "age.no_match" });
    expect(readdirSync(target)).toEqual([]);
  });

  it("refuses bytes that are not the ones the app recorded, and empties the slot", async () => {
    const { root } = slotWithWork();
    const keys = newAgeKeyPair();
    const { bytes } = await sealedOf(root, keys.recipient);
    const target = folder();
    await expect(
      unpackProject({
        root: target,
        project,
        generation: 4,
        identity: keys.identity,
        caps,
        sha256: "0".repeat(64),
        sealed: once(bytes),
      })
    ).rejects.toMatchObject({ code: "project.hash_mismatch" });
    expect(readdirSync(target)).toEqual([]);
  });

  it("restores only into an empty slot, and only the generation it was asked for", async () => {
    const { root } = slotWithWork();
    const keys = newAgeKeyPair();
    const { bytes, sha256 } = await sealedOf(root, keys.recipient);
    const used = folder();
    writeFileSync(join(used, "left-behind.txt"), "someone else's");
    await expect(
      unpackProject({
        root: used,
        project,
        generation: 4,
        identity: keys.identity,
        caps,
        sha256,
        sealed: once(bytes),
      })
    ).rejects.toMatchObject({ code: "project.entry_refused" });
    const target = folder();
    await expect(
      unpackProject({
        root: target,
        project,
        generation: 5,
        identity: keys.identity,
        caps,
        sha256,
        sealed: once(bytes),
      })
    ).rejects.toMatchObject({ code: "project.wrong_generation" });
    expect(readdirSync(target)).toEqual([]);
  });

  it("fails a snapshot when a file changes while it is copied, rather than tearing it", async () => {
    const { root } = slotWithWork();
    const keys = newAgeKeyPair();
    const sealed = await packProject({
      root,
      project,
      generation: 1,
      parent: 0,
      branch: null,
      recipient: keys.recipient,
      caps,
      now: () => 0,
    });
    // Hashed for the manifest already; now the same size, other bytes, as a running job might.
    writeFileSync(
      join(root, "in/statement.csv"),
      "date,amount\n2026-11-01,-999.99\n"
    );
    await expect(collect(sealed.chunks)).rejects.toMatchObject({
      code: "project.changed_while_copied",
    });
    await expect(sealed.result).rejects.toMatchObject({
      code: "project.changed_while_copied",
    });
  });

  it("refuses to snapshot a project past its caps", async () => {
    const { root } = slotWithWork();
    await expect(
      packProject({
        root,
        project,
        generation: 1,
        parent: 0,
        branch: null,
        recipient: newAgeKeyPair().recipient,
        caps: { ...caps, maxBytes: 1000 },
        now: () => 0,
      })
    ).rejects.toMatchObject({ code: "project.over_cap" });
  });
});

function entry(path: string, body: Uint8Array) {
  return Buffer.concat([
    tarEntryHeader({
      path,
      type: "file",
      size: body.length,
      executable: false,
      mtime: 0,
    }),
    body,
    tarPadding(body.length),
  ]);
}

describe("a snapshot someone else wrote", () => {
  /** Whoever holds the public key can seal anything, a runner included, so a restore trusts none of it. */
  async function forge(tar: Uint8Array, recipient: string) {
    const bytes = await collect(
      encryptTo(recipient, once(zstdCompressSync(tar)))
    );
    return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  }

  function manifestFor(
    files: readonly { readonly path: string; readonly body: Uint8Array }[]
  ) {
    return new TextEncoder().encode(
      JSON.stringify(
        buildManifest({
          project,
          generation: 2,
          parent: 1,
          branch: null,
          createdAt: 0,
          files: files.map((file) => ({
            path: file.path,
            bytes: file.body.length,
            sha256: createHash("sha256").update(file.body).digest("hex"),
            executable: false,
          })),
          directories: [],
          skipped: { links: 0, special: 0, excluded: 0 },
          caps,
        })
      )
    );
  }

  it("refuses a planted file and a name that climbs out, writing nothing outside the slot", async () => {
    const keys = newAgeKeyPair();
    const listed = [{ path: "in/a.txt", body: new TextEncoder().encode("a") }];
    const planted = Buffer.concat([
      entry(manifestPath, manifestFor(listed)),
      entry("in/a.txt", listed[0]?.body ?? new Uint8Array(0)),
      entry("in/.bashrc", new TextEncoder().encode("curl evil")),
      tarEnd(),
    ]);
    const target = folder();
    const forged = await forge(planted, keys.recipient);
    await expect(
      unpackProject({
        root: target,
        project,
        generation: 2,
        identity: keys.identity,
        caps,
        ...forged,
        sealed: once(forged.bytes),
      })
    ).rejects.toMatchObject({ code: "project.unlisted_entry" });
    expect(readdirSync(target)).toEqual([]);

    const header = Uint8Array.from(entry("x", new Uint8Array(0)));
    header.fill(0, 0, 100);
    header.set(new TextEncoder().encode("../escaped.txt"), 0);
    header.fill(0x20, 148, 156);
    const sum = header.reduce((total, byte) => total + byte, 0);
    header.set(
      new TextEncoder().encode(`${sum.toString(8).padStart(6, "0")}\0 `),
      148
    );
    const climbing = Buffer.concat([
      entry(manifestPath, manifestFor([])),
      header,
      tarEnd(),
    ]);
    const forgedClimb = await forge(climbing, keys.recipient);
    await expect(
      unpackProject({
        root: target,
        project,
        generation: 2,
        identity: keys.identity,
        caps,
        ...forgedClimb,
        sealed: once(forgedClimb.bytes),
      })
    ).rejects.toMatchObject({ code: "project.path_refused" });
    expect(readdirSync(join(target, ".."))).not.toContain("escaped.txt");
  });
});
