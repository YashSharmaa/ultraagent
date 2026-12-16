/**
 * The sealed backups' second home (decisions RBB1 to RBB3), against a far host on this machine:
 * OpenSSH's sshd on loopback, keys made for the run, and the upload-only line the far host is asked
 * to keep (deploy/backup/sftp-fixture.sh). Nothing in ~/.ssh is touched and no other host is asked.
 * Sealed files here are made the way rclone's crypt lays them out (its header, a random nonce and
 * random blocks of a length only sealing makes), so the checks run with no passphrase anywhere;
 * deploy/backup/drill.sh seals with rclone itself.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { retentionSchedule } from "@core/rights/retention";
import controlPlane from "@config/control-plane";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const script = "deploy/backup/sftp.sh";
const fixture = "deploy/backup/sftp-fixture.sh";
/** One of builder RBB's ports (60150 to 60199), for this file alone. */
const port = 60170;

const haveOpenSsh =
  ["/usr/sbin/sshd", "/usr/local/sbin/sshd"].some((path) => existsSync(path)) &&
  [
    "/usr/libexec/sftp-server",
    "/usr/lib/openssh/sftp-server",
    "/usr/libexec/openssh/sftp-server",
  ].some((path) => existsSync(path));

const root = mkdtempSync(join(tmpdir(), "backup-sftp-"));
const host = join(root, "far-host");
const far = join(host, "far");
afterAll(() => {
  spawnSync("/bin/sh", [fixture, "stop", "--dir", host]);
  rmSync(root, { recursive: true, force: true });
});

/** The BACKUP_SFTP_ names the fixture wrote, and nothing else from this process. */
function farEnv(extra: Readonly<Record<string, string>> = {}) {
  const names = readFileSync(join(host, "env"), "utf8")
    .split("\n")
    .flatMap((line) => {
      const match = /^(BACKUP_SFTP_[A-Z_]+)=(.*)$/u.exec(line);
      return match?.[1] ? [[match[1], match[2] ?? ""] as const] : [];
    });
  return {
    NODE_ENV: "test" as const,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: root,
    ...Object.fromEntries(names),
    ...extra,
  };
}

function run(args: readonly string[], extra: Record<string, string> = {}) {
  const result = spawnSync("/bin/sh", [script, ...args], {
    env: farEnv(extra),
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: result.status, out: result.stdout, err: result.stderr };
}

function stampAt(at: number) {
  return new Date(at).toISOString().replace(/[-:]/gu, "").replace(/\.\d+/u, "");
}

/** A file laid out as rclone's crypt seals one: header, nonce, and sealed 64 KiB blocks. */
function sealedBytes(plainLength: number) {
  const blocks = Math.ceil(plainLength / 65_536);
  return Buffer.concat([
    Buffer.from("RCLONE\0\0", "latin1"),
    randomBytes(24 + plainLength + blocks * 16),
  ]);
}

let folders = 0;
function folderWith(files: Record<string, Buffer | string>) {
  folders += 1;
  const folder = join(root, `out-${String(folders)}`);
  mkdirSync(folder);
  for (const [name, bytes] of Object.entries(files)) {
    writeFileSync(join(folder, name), bytes);
  }
  return folder;
}

function farNames() {
  return readdirSync(far).toSorted();
}

function clearFar() {
  for (const name of readdirSync(far)) rmSync(join(far, name));
}

describe.skipIf(!haveOpenSsh)(
  "the SFTP target, against a far host here",
  () => {
    beforeAll(() => {
      const started = spawnSync(
        "/bin/sh",
        [fixture, "start", "--dir", host, "--port", String(port)],
        { encoding: "utf8" }
      );
      if (started.status !== 0) {
        throw new Error(`The far host did not start: ${started.stderr}`);
      }
    });

    it("refuses a file that is not sealed, and copies nothing", () => {
      const stamp = stampAt(Date.now());
      const sealed = sealedBytes(300_000);
      const forged = Buffer.concat([
        Buffer.from("RCLONE\0\0", "latin1"),
        Buffer.from("a".repeat(24 + 100_000 + 32)),
      ]);
      const cases: readonly [string, Buffer | string, string][] = [
        [`agent-${stamp}.dump`, "PGDMP plain dump", "is not named as"],
        [`agent-${stamp}.dump.bin`, "PGDMP plain dump", "does not open with"],
        [`agent-${stamp}.dump.bin`, forged, "compresses"],
        [
          `agent-${stamp}.dump.bin`,
          Buffer.concat([sealed, Buffer.from("x")]).subarray(
            0,
            32 + 65_552 + 5
          ),
          "a length sealing cannot make",
        ],
      ];
      for (const [name, bytes, said] of cases) {
        const folder = folderWith({
          [`roles-${stamp}.sql.bin`]: sealedBytes(900),
          [name]: bytes,
        });
        const result = run(["put", folder]);
        expect(result.status).toBe(1);
        expect(result.err).toContain("refused, and nothing was copied");
        expect(result.err).toContain(said);
        expect(farNames()).toEqual([]);
        const alone = run(["sealed", join(folder, name)]);
        expect(alone.status).toBe(1);
      }
      const linked = folderWith({});
      symlinkSync("/etc/hosts", join(linked, `agent-${stamp}.dump.bin`));
      expect(run(["put", linked]).err).toContain("is not a plain file");
      expect(farNames()).toEqual([]);
    });

    it("never runs beside the passphrase", () => {
      const folder = folderWith({
        [`agent-${stampAt(Date.now())}.dump.bin`]: sealedBytes(5_000),
      });
      const made = `made-up-${randomBytes(8).toString("hex")}`;
      for (const name of [
        "BACKUP_PASSPHRASE",
        "RCLONE_CONFIG_SEALED_PASSWORD",
      ]) {
        const result = run(["put", folder], { [name]: made });
        expect(result.status).toBe(1);
        expect(result.err).toContain(
          `${name} is in this process's environment`
        );
      }
      expect(farNames()).toEqual([]);
    });

    it("copies only sealed files, checks what arrived by size and SHA-256, and fetches the newest back", () => {
      clearFar();
      const older = stampAt(Date.now() - 2 * 86_400_000);
      const newer = stampAt(Date.now());
      const files = {
        [`agent-${older}.dump.bin`]: sealedBytes(70_000),
        [`roles-${older}.sql.bin`]: sealedBytes(1_200),
        [`agent-${newer}.dump.bin`]: sealedBytes(400_000),
        [`roles-${newer}.sql.bin`]: sealedBytes(1_300),
        // The list of deletions kept outside the database travels beside the dump (RBA5).
        [`erasures-${older}.jsonl.bin`]: sealedBytes(600),
        [`erasures-${newer}.jsonl.bin`]: sealedBytes(700),
      };
      const folder = folderWith(files);
      const result = run(["put", folder]);
      expect(result.err).toBe("");
      expect(result.status).toBe(0);
      const total = Object.values(files).reduce(
        (sum, file) => sum + file.length,
        0
      );
      expect(result.out).toContain(
        `copied: 6 sealed files, ${String(total)} bytes, each checked by size and SHA-256 on arrival`
      );
      expect(result.out).toContain(
        "window: 6 copies listed, none older than 7 days"
      );
      for (const [name, bytes] of Object.entries(files)) {
        expect(readFileSync(join(far, name)).equals(bytes)).toBe(true);
      }
      // The same copy again is never written over.
      const again = run([
        "put",
        folderWith({ [`agent-${newer}.dump.bin`]: sealedBytes(10) }),
      ]);
      expect(again.status).toBe(1);
      expect(again.err).toContain(
        "is already there, and a copy is never written over"
      );
      // The upload-only key could not have deleted anything either.
      expect(farNames()).toEqual(Object.keys(files).toSorted());

      const fetched = join(root, "fetched");
      const got = run(["get", fetched]);
      expect(got.status).toBe(0);
      expect(readdirSync(fetched).toSorted()).toEqual(
        [
          `agent-${newer}.dump.bin`,
          `roles-${newer}.sql.bin`,
          `erasures-${newer}.jsonl.bin`,
        ].toSorted()
      );
      expect(
        readFileSync(join(fetched, `agent-${newer}.dump.bin`)).equals(
          files[`agent-${newer}.dump.bin`] ?? Buffer.alloc(0)
        )
      ).toBe(true);
    });

    it("fails the run when the far folder lists a copy older than the window, or a stranger", () => {
      clearFar();
      const fresh = stampAt(Date.now());
      const folder = folderWith({
        [`agent-${fresh}.dump.bin`]: sealedBytes(8_000),
      });
      expect(run(["put", folder]).status).toBe(0);
      expect(run(["check"]).status).toBe(0);

      // Just inside the window and the prune's slack: kept. Past it: the far host is not pruning.
      const inside = stampAt(Date.now() - (7 * 24 + 1) * 3_600_000);
      const outside = stampAt(Date.now() - (7 * 24 + 3) * 3_600_000);
      writeFileSync(join(far, `roles-${inside}.sql.bin`), sealedBytes(100));
      expect(run(["check"]).status).toBe(0);
      writeFileSync(join(far, `agent-${outside}.dump.bin`), sealedBytes(100));
      const old = run(["check"]);
      expect(old.status).toBe(1);
      expect(old.err).toContain(
        "still lists copies older than the 7-day window"
      );
      expect(old.err).toContain(`agent-${outside}.dump.bin (171 hours old)`);
      // A copy that went up fine still fails the run while the old one is listed.
      const next = run([
        "put",
        folderWith({ [`roles-${fresh}.sql.bin`]: sealedBytes(50) }),
      ]);
      expect(next.out).toContain("copied: 1 sealed files");
      expect(next.status).toBe(1);

      rmSync(join(far, `agent-${outside}.dump.bin`));
      writeFileSync(join(far, "notes.txt"), "someone else's");
      const stranger = run(["check"]);
      expect(stranger.status).toBe(1);
      expect(stranger.err).toContain(
        "holds what is not one of our copies: notes.txt"
      );
      rmSync(join(far, "notes.txt"));
    });

    it("refuses a host whose key it was not given", () => {
      const other = join(root, "other-host-key");
      spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", other]);
      const knownHosts = join(root, "other-known-hosts");
      const [kind, key] = readFileSync(`${other}.pub`, "utf8").split(" ");
      writeFileSync(
        knownHosts,
        `[127.0.0.1]:${String(port)} ${kind ?? ""} ${key ?? ""}\n`
      );
      const result = run(["check"], { BACKUP_SFTP_KNOWN_HOSTS: knownHosts });
      expect(result.status).toBe(1);
      expect(result.err).toContain("could not list the far folder");
    });
  }
);

it.runIf(process.platform === "darwin")(
  "ran the far-host tests above on this machine, which has OpenSSH",
  () => {
    expect(haveOpenSsh).toBe(true);
  }
);

describe("the window", () => {
  it("is the retention schedule's 7 days, and the check's slack keeps it under its 30 at most", () => {
    const text = readFileSync(script, "utf8");
    const days = Number(/^window_days=(\d+)$/mu.exec(text)?.[1]);
    const grace = Number(/^grace_hours=(\d+)$/mu.exec(text)?.[1]);
    const us = controlPlane.markets.us;
    if (!us) throw new Error("the plane has no US market");
    const row = retentionSchedule(us).find(
      (entry) => entry.class === "backups"
    );
    const stated = /(\d+) days and (\d+) at most/u.exec(row?.kept ?? "");
    expect(days).toBe(Number(stated?.[1]));
    expect(days).toBe(7);
    expect(days * 24 + grace).toBeLessThan(Number(stated?.[2]) * 24);
  });
});

/** A copy of what backup.sh reads, with a cell file changed as given. */
function tree(cellLine?: string) {
  const at = mkdtempSync(join(root, "tree-"));
  for (const path of ["deploy/cells", "deploy/backup"]) {
    cpSync(path, join(at, path), { recursive: true });
  }
  if (cellLine) {
    const file = join(at, "deploy/cells/in-1.conf");
    writeFileSync(file, `${readFileSync(file, "utf8")}${cellLine}\n`);
  }
  return at;
}

function dryRun(at: string, to: string) {
  const traps = join(at, "traps");
  mkdirSync(traps);
  const log = join(at, "called.log");
  for (const program of [
    "docker",
    "sed",
    "sftp",
    "ssh",
    "rclone",
    "env",
    "mkdir",
    "date",
  ]) {
    writeFileSync(
      join(traps, program),
      `#!/bin/sh\necho "$0" >> "${log}"\nexit 97\n`,
      {
        mode: 0o755,
      }
    );
  }
  const result = spawnSync(
    "/bin/sh",
    [join(at, "deploy/backup/backup.sh"), "in-1", `--to=${to}`, "--dry-run"],
    { env: { NODE_ENV: "test", PATH: traps, HOME: at }, encoding: "utf8" }
  );
  return {
    status: result.status,
    out: result.stdout,
    err: result.stderr,
    called: existsSync(log) ? readFileSync(log, "utf8") : "",
  };
}

describe("backup.sh's second home", () => {
  it("refuses a second home for a cell that declares no country for it", () => {
    for (const to of ["sftp", "both"]) {
      const result = dryRun(tree(), to);
      expect(result.status).toBe(2);
      expect(result.err).toContain(
        "Cell in-1 declares no country for a second home"
      );
      expect(result.called).toBe("");
    }
    const bloc = dryRun(tree("CELL_BACKUP_SFTP_AT_REST=EU"), "sftp");
    expect(bloc.status).toBe(2);
  });

  it("with a declared country, seals here first and copies only the sealed folder, without the passphrase", () => {
    const result = dryRun(tree("CELL_BACKUP_SFTP_AT_REST=country:IN"), "both");
    expect(result.err).toBe("");
    expect(result.status).toBe(0);
    expect(result.called).toBe("");
    expect(result.out).toContain("a second home in country:IN");
    expect(result.out).toContain("spaces:agent-in-1-backups/postgres");
    const steps = result.out;
    const unset = steps.indexOf("unset RCLONE_CONFIG_SEALED_PASSWORD");
    const copy = steps.indexOf("deploy/backup/sftp.sh put");
    expect(unset).toBeGreaterThan(-1);
    expect(copy).toBeGreaterThan(unset);
    expect(steps.substring(copy - 600, copy)).toContain("env -i");
    expect(steps.substring(copy - 600, copy)).not.toContain(
      "BACKUP_PASSPHRASE"
    );
    expect(steps).toContain('sftp.sh put "<a scratch folder>/sealed"');
  });

  it("still copies to the bucket alone by default", () => {
    const result = dryRun(tree(), "bucket");
    expect(result.status).toBe(0);
    expect(result.out).not.toContain("sftp.sh");
    expect(result.out).toContain("spaces:agent-in-1-backups/postgres");
  });
});
