/**
 * The ledger's checkpoint copies on the single host (decisions OPH28 to OPH32): kept on this
 * server, outside the database; no copy off the server. A folder of the host's own disk, made by
 * every release for the image's own user with mode 0700 before the stack starts, mounted into the
 * agents, the scheduler and ctl alone and named to them, never into the database's container; sealed
 * into the nightly backup beside the database and kept on the host; and earlier us-1 copies brought
 * in from the operator's machine by one command. Read as text, as tests/deploy/au-host.test.ts reads
 * the kit; the operator machine's side runs in its dry run.
 */
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { stacks } from "@config/stacks";

const read = (file: string) => readFileSync(file, "utf8");
const base = read("compose.yaml");
const override = read("deploy/au-host/compose.tunnel.yaml");
const server = read("deploy/au-host/server.sh");
const host = read("deploy/au-host/host.sh");
const envLayer = read("deploy/au-host/env-layer.ts");

/** One service's block of a compose file, up to the next one at the same depth. */
function service(file: string, name: string) {
  const start = file.indexOf(`\n  ${name}:\n`);
  if (start === -1) return "";
  const rest = file.slice(start + 1);
  const next = /\n {2}\S|\n\S/u.exec(rest.slice(name.length + 4));
  return next ? rest.slice(0, next.index + name.length + 4) : rest;
}

/** A shell function's body, from its name to the closing brace at the line's start. */
function body(text: string, name: string) {
  const start = text.indexOf(`\n${name}() {\n`);
  if (start === -1) throw new Error(`No ${name}().`);
  return text.slice(start, text.indexOf("\n}\n", start) + 3);
}

const mount = "- /var/lib/ultra-anchor:/var/lib/anchor";
const named = "AUDIT_ANCHOR_SERVER_DIR: /var/lib/anchor";

describe("the checkpoint copies' folder in the host's compose", () => {
  it("is mounted and named for the agents, the scheduler and ctl, which write and read the copies", () => {
    for (const name of ["agent", "scheduler", "ctl"]) {
      const block = service(override, name);
      expect({ name, mounted: block.includes(mount) }).toEqual({
        name,
        mounted: true,
      });
      expect({ name, named: block.includes(named) }).toEqual({
        name,
        named: true,
      });
    }
  });

  it("is never mounted into the database's container, nor into anything else", () => {
    for (const name of [
      "postgres",
      "migrate",
      "web",
      "browser",
      "ingress",
      "preflight",
      "tunnel",
      "files",
      "compute",
    ]) {
      for (const file of [base, override]) {
        expect({
          name,
          mounted: service(file, name).includes("ultra-anchor"),
        }).toEqual({ name, mounted: false });
      }
    }
    // Nothing in the stack's own file names it but those three services' lines and the comment.
    expect(
      override.split("\n").filter((line) => line.includes(mount))
    ).toHaveLength(3);
    expect(base).not.toContain("ultra-anchor");
    expect(base).not.toContain("AUDIT_ANCHOR_SERVER_DIR");
  });

  it("names the one store that serves it, after the locked bucket, while development keeps its folder", () => {
    for (const [name, stack] of Object.entries(stacks)) {
      expect({ name, anchor: stack.anchor }).toEqual({
        name,
        anchor: ["s3-object-lock", "server-disk", "local-file"],
      });
    }
    const byId = new Map(adapterRegistry.map((entry) => [entry.id, entry]));
    expect(byId.get("server-disk")?.devOnly).toBe(false);
    expect(byId.get("local-file")?.devOnly).toBe(true);
    expect(byId.get("server-disk")?.requiredEnv).toEqual([
      "AUDIT_ANCHOR_SERVER_DIR",
    ]);
  });

  it("is never carried from the operator machine's env files: the host's compose names it", () => {
    const never = envLayer.slice(
      envLayer.indexOf("const never = new Set(["),
      envLayer.indexOf("]);", envLayer.indexOf("const never = new Set(["))
    );
    expect(never).toContain('"AUDIT_ANCHOR_SERVER_DIR"');
  });
});

describe("the checkpoint copies' folder on the host", () => {
  it("is made by every release before the stack starts, for the image's own user and nobody else", () => {
    const release = body(server, "release");
    const made = release.indexOf('anchor_store "agent:$short"');
    expect(made).toBeGreaterThan(-1);
    expect(made).toBeLessThan(
      release.indexOf("./scripts/deploy.sh --prebuilt")
    );
    const store = body(server, "anchor_store");
    expect(store).toContain("--entrypoint id");
    expect(store).toContain(
      'install -d -m 0700 -o "$uid" -g "$gid" "$anchor_dir"'
    );
    // Never root's, and never a copy rewritten: owner and mode of the folder alone, not -R.
    expect(store).toMatch(/0:\*/u);
    expect(store).not.toMatch(/chown -R|chmod -R/u);
    expect(server).toContain("anchor_dir=/var/lib/ultra-anchor");
  });

  it("goes into the nightly sealed backup, checked by its count, and stays on this host", () => {
    const backup = body(server, "backup");
    expect(backup).toContain(
      'tar -C "$anchor_dir" --exclude ./.waiting -cf - .'
    );
    expect(backup).toContain("gpg_quiet --symmetric --cipher-algo AES256");
    // Counted before the tar, and every one of those sealed: a copy the hourly checkpoint adds
    // while the tar runs is no failure, and a copy left out always is (copies are never removed).
    const counted = backup.indexOf("anchor_files=$(find");
    expect(counted).toBeGreaterThan(-1);
    expect(counted).toBeLessThan(backup.indexOf('tar -C "$anchor_dir"'));
    expect(backup).toContain('"${anchor_entries:-0}" -lt "$anchor_files"');
    expect(backup).toContain("'anchor-*.tar.gpg*' -mtime +6 -delete");
    // Only the database's sealed copies are sent off the host, so no copy of the folder leaves it.
    expect(body(server, "backup_send")).toContain("agent-[0-9]*Z.dump.gpg) ;;");
    expect(body(server, "backup_list")).toContain("agent-*.dump.gpg.sha256");
    expect(body(server, "backup_list")).not.toContain("anchor-");
  });

  it("brings the earlier copies in through ctl, read-only, with who sent on standard input rather than on ssh's command line", () => {
    const imported = body(server, "anchor_import");
    expect(imported).toContain("IFS= read -r by");
    expect(imported).toContain("tar -x --no-same-owner --no-same-permissions");
    expect(imported).toContain('-v "$work:/var/lib/anchor-import:ro" ctl');
    expect(imported).toContain(
      'audit anchor-import --from /var/lib/anchor-import --by "$by" --reason "$reason"'
    );
    expect(host).toMatch(
      /printf '%s\\n' "\$by"; COPYFILE_DISABLE=1 tar -C "\$folder" -cf - checkpoints; \} \|\n\s+remote "sh \/var\/lib\/ultra\/server.sh anchor-import \$reason"/u
    );
  });
});

/** host.sh's dry run, which sends nothing and reaches no host. */
const dryRun = (...args: readonly string[]) =>
  spawnSync(
    "sh",
    ["deploy/au-host/host.sh", "--dry-run", "anchor-import", ...args],
    { encoding: "utf8" }
  );

describe("host.sh anchor-import, on the operator's machine", () => {
  const folder = mkdtempSync(join(tmpdir(), "au-anchor-import-"));
  mkdirSync(join(folder, "checkpoints/us-1"), { recursive: true });
  writeFileSync(join(folder, "checkpoints/us-1/000000000001.json"), "{}");
  writeFileSync(join(folder, "checkpoints/us-1/000000000002.json"), "{}");
  afterAll(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it("says what it would send, and runs nothing, on a dry run", () => {
    const dry = dryRun(
      folder,
      "copies_from_development",
      "Jane Doe and John Roe"
    );
    expect(dry.stderr).toBe("");
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain(
      `would send 2 copies from ${folder}/checkpoints to the host, for ctl audit anchor-import --by "Jane Doe and John Roe" --reason copies_from_development`
    );
  });

  it("refuses a folder with no checkpoints, a reason with spaces, or who in anything but letters", () => {
    expect(
      dryRun(join(folder, "checkpoints"), "copies_from_development", "Both")
        .status
    ).toBe(1);
    expect(dryRun(folder, "two words", "Both").status).toBe(1);
    expect(dryRun(folder, "copies_from_development", "$(id)").status).toBe(1);
    expect(dryRun(folder, "copies_from_development", "").status).toBe(1);
  });
});
