/**
 * The single-host kit (decisions AH1 to AH16, amended by AH17 onward): its Caddyfile is
 * deploy/Caddyfile with the tunnel's differences and nothing else, its compose override opens no
 * port, its scripts never print a process's environment, no `docker run` that handles a secret
 * keeps a log, its env layering copies by declared name, and the cell it states is Australia's.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { servingHost } from "@config/settings";
import plane from "@config/control-plane";
import { decideCell } from "@core/control-plane/decide";
import { backupPlaceItems } from "../../scripts/ctl/observability-checks";
import {
  buildEffectiveControlPlane,
  parseEnvOverrides,
} from "@core/control-plane/overrides";

const base = readFileSync("deploy/Caddyfile", "utf8");
const tunnelled = readFileSync("deploy/au-host/Caddyfile", "utf8");
const override = readFileSync("deploy/au-host/compose.tunnel.yaml", "utf8");
const server = readFileSync("deploy/au-host/server.sh", "utf8");
const host = readFileSync("deploy/au-host/host.sh", "utf8");
const scripts = [
  "deploy/au-host/host.sh",
  "deploy/au-host/server.sh",
  "deploy/au-host/preflight.sh",
].map((file) => ({ file, text: readFileSync(file, "utf8") }));

/** A Caddyfile's lines that do something: no comment, no blank. */
function directives(text: string) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/** A shell file's commands, a line continued by `\` joined to the next, comments left out. */
function commands(text: string) {
  return text
    .replaceAll(/\\\n\s*/gu, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/** One service's block of a compose file, up to the next one at the same depth. */
function service(file: string, name: string) {
  const start = file.indexOf(`\n  ${name}:\n`);
  if (start === -1) throw new Error(`No service ${name}.`);
  const rest = file.slice(start + 1);
  const next = /\n {2}\S|\n\S/u.exec(rest.slice(name.length + 4));
  return next ? rest.slice(0, next.index + name.length + 4) : rest;
}

describe("the tunnelled host's Caddyfile", () => {
  it("keeps every line of deploy/Caddyfile, in order, but the main site's address", () => {
    const theirs = directives(tunnelled);
    let at = 0;
    const missing: string[] = [];
    for (const line of directives(base)) {
      if (line.startsWith("{$PUBLIC_HOST}")) continue;
      const found = theirs.indexOf(line, at);
      if (found === -1) missing.push(line);
      else at = found + 1;
    }
    expect(missing).toEqual([]);
  });

  it("answers on plain HTTP behind the tunnel, and gets no certificate", () => {
    expect(tunnelled).toContain("auto_https off");
    expect(directives(tunnelled)).toContain("http://{$PUBLIC_HOST} {");
    expect(tunnelled).not.toMatch(/:443\b/u);
  });

  it("keeps what is typed as a secret closed behind a vendor's edge (N2, RH1)", () => {
    for (const path of [
      "/vault",
      "/vault/confirm",
      "/api/trpc/*",
      "/connect/key/*",
      "/connect/apps/key/*",
    ]) {
      expect(directives(tunnelled)).toContain(`respond ${path} 404`);
    }
  });
});

/** The lines inside the block a line opens with `{`, up to its own closing brace. */
function blockAfter(lines: readonly string[], at: number) {
  const indent = /^\s*/u.exec(lines[at] ?? "")?.[0] ?? "";
  const end = lines.findIndex(
    (line, index) => index > at && line === `${indent}}`
  );
  return lines.slice(at + 1, end === -1 ? lines.length : end);
}

// The cold check's pumping finding: behind the tunnel Caddy trusts its peer, so it passed on the
// X-Forwarded-For the client wrote, whose first entry every limit per network keys on: a script
// could name any address there and meet no such limit. Every upstream gets the address Caddy
// resolved itself (Cf-Connecting-Ip, from the tunnel alone) in place of anything a client wrote.
describe("the address every limit per network counts", () => {
  it("is the client address Caddy resolved, handed to every upstream in place of any a client wrote", () => {
    for (const [name, file] of [
      ["deploy/Caddyfile", base],
      ["deploy/au-host/Caddyfile", tunnelled],
    ] as const) {
      const lines = file.split("\n");
      const proxies = lines.flatMap((line, at) =>
        /^\s*reverse_proxy\s/u.test(line) ? [at] : []
      );
      expect({ name, all: proxies.length >= 3 }).toEqual({ name, all: true });
      for (const at of proxies) {
        const line = lines[at]?.trim() ?? "";
        const block = line.endsWith("{") ? blockAfter(lines, at) : [];
        expect({
          name,
          line,
          sets: block.some(
            (inside) =>
              inside.trim() === "header_up X-Forwarded-For {client_ip}"
          ),
        }).toEqual({ name, line, sets: true });
      }
    }
  });
});

describe("the tunnelled host's compose override", () => {
  it("publishes no port, and pins the tunnel's release", () => {
    expect(override).toContain("ports: !reset []");
    expect(override).not.toMatch(/^\s*-\s*"?\d+:\d+/mu);
    expect(override).toMatch(
      /image: cloudflare\/cloudflared:\d{4}\.\d+\.\d+$/mu
    );
  });

  it("keeps the file store on the stack's network, its keys out of its command line (AH27)", () => {
    const files = service(override, "files");
    expect(files).not.toMatch(/ports:/u);
    expect(files).toContain(
      `RCLONE_AUTH_KEY: '"\${BLOB_S3_ACCESS_KEY_ID:-},\${BLOB_S3_SECRET_ACCESS_KEY:-}"'`
    );
    expect(files).not.toMatch(/--auth-key/u);
    for (const name of ["agent", "scheduler", "web"]) {
      expect(service(override, name)).toContain(
        "files: { condition: service_started }"
      );
    }
  });

  // Every service that takes compose's app environment, which says our own Caddy ends TLS, is told
  // here that the vendor's edge does, so none prints or draws the vault as open (LND5, LND17).
  it("tells every service that takes the app environment that a vendor's edge ends TLS", () => {
    const compose = readFileSync("compose.yaml", "utf8");
    const takers = [
      ...compose.matchAll(
        /\n {2}([a-z-]+):\n(?: {4}.*\n)*? {4}(?:environment: \*app-environment| {2}<<: \*app-environment)/gu
      ),
    ].map((match) => match[1] ?? "");
    expect(takers).toEqual(
      expect.arrayContaining(["web", "agent", "scheduler", "preflight", "ctl"])
    );
    for (const name of takers) {
      expect({
        name,
        edge: service(override, name).includes("INGRESS_EDGE: vendor"),
      }).toEqual({
        name,
        edge: true,
      });
    }
  });

  it("keeps no log of the one-off services that print what they read (AH19)", () => {
    for (const name of ["ctl", "migrate", "preflight"]) {
      expect(service(override, name)).toContain("logging: { driver: none }");
    }
  });
});

describe("the kit's scripts", () => {
  it("never print a process's environment or list processes with their arguments", () => {
    const banned = [
      /pgrep -[a-z]*l/u,
      /\bprintenv\b/u,
      /\bps e\b/u,
      /\bps -E\b/u,
      /^\s*env\s*$/mu,
    ];
    for (const { file, text } of scripts) {
      for (const pattern of banned) {
        expect({ file, found: pattern.test(text) }).toEqual({
          file,
          found: false,
        });
      }
    }
  });

  it("run every docker run of the deployment's steps with no log, so no key, passphrase or token reaches the journal (AH19)", () => {
    const files = [
      "deploy/au-host/server.sh",
      "deploy/au-host/host.sh",
      "deploy/au-host/preflight.sh",
      "scripts/deploy.sh",
      "deploy/backup/backup.sh",
    ];
    const logged = files.flatMap((file) =>
      commands(readFileSync(file, "utf8"))
        .filter((line) => /\bdocker (?:-H \S+ )?run\b/u.test(line))
        .filter((line) => !line.includes("--log-driver none"))
        .map((line) => `${file}: ${line}`)
    );
    expect(logged).toEqual([]);
    // The kit's own wrapper, which every part that reads or prints a secret goes through.
    expect(server).toContain(
      'run_quiet() {\n  docker run --rm -i --log-driver none "$@"\n}'
    );
    for (const part of ["env_init", "env_layer", "derive", "webhook"]) {
      const body = server.slice(server.indexOf(`\n${part}() {`));
      const end = body.indexOf("\n}\n");
      expect({ part, quiet: body.slice(0, end).includes("run_quiet") }).toEqual(
        { part, quiet: true }
      );
    }
  });

  it("never make journald Docker's default log, and keep json-file there (AH19)", () => {
    const daemon = /^daemon_json='(?<json>[^']+)'$/mu.exec(server)?.groups
      ?.json;
    expect(daemon).toBeDefined();
    const parsed = z
      .looseObject({ "log-driver": z.string() })
      .parse(JSON.parse(daemon ?? "{}"));
    expect(parsed["log-driver"]).toBe("json-file");
    expect(server).not.toMatch(/"log-driver":\s*"journald"/u);
    // The runner takes provision.sh's runner half alone, which never writes the droplet's journald
    // default, and never writes the host's own daemon.json either: runtime alone does (D1).
    const runnerBody = server.slice(server.indexOf("\nrunner() {"));
    const runner = runnerBody.slice(0, runnerBody.indexOf("\n}\n"));
    expect(runner).toContain(
      'sh deploy/local-host/provision.sh "$link" runner'
    );
    expect(runner).not.toContain("printf '%s\\n' \"$daemon_json\"");
    expect(runner).not.toContain("systemctl restart docker");
  });

  it("keep the operator's ufw and add no firewall table of their own (AH18)", () => {
    expect(server).not.toMatch(/nft -f|table inet ultra \{/u);
    expect(server).toContain("ufw status verbose");
  });

  it("start code from before the data-at-rest release only once every sealed field is back in the clear (DAR12)", () => {
    // The file the kit tells such a release by is the cipher itself, so a rename fails here.
    expect(server).toContain('[ -f "$1/db/sealing/cipher.ts" ]');
    expect(existsSync("db/sealing/cipher.ts")).toBe(true);
    // Writers held and stopped first, then this release's own ctl writes the fields back.
    const body = server.slice(server.indexOf("\nunseal_for_rollback() {"));
    const unseal = body.slice(0, body.indexOf("\n}\n"));
    const steps = [
      ': >"$state/hold"',
      "docker compose stop agent scheduler web browser",
      "ctl vault unseal --for-rollback",
    ].map((step) => unseal.indexOf(step));
    expect(steps.every((at) => at > 0)).toBe(true);
    expect(steps).toEqual(steps.toSorted((a, b) => a - b));
    // The automatic switch back: unsealed from this release's image (agent:local is still its own)
    // before the release before is put in place, and nothing started at all if that fails.
    const releaseBody = server.slice(server.indexOf("\nrelease() {"));
    const release = releaseBody.slice(0, releaseBody.indexOf("\n}\n"));
    const back = release.slice(release.indexOf("did not come up"));
    const order = [
      'if ! reads_sealed_fields "$previous"; then',
      "if ! (unseal_for_rollback); then",
      "exit 1",
      'ln -sfn "$previous" "$link.next"',
      'docker tag "agent:$(short_of "$previous_commit")" agent:local',
      "./scripts/deploy.sh --prebuilt",
    ].map((step) => back.indexOf(step));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(server).toMatch(
      /\n {2}unseal-for-rollback\) unseal_for_rollback ;;/u
    );
  });

  it("let pg_restore alone read a restore's dump: every other compose call there reads /dev/null", () => {
    const body = server.slice(server.indexOf("\nrestore() {"));
    const restore = body.slice(0, body.indexOf("\n}\n"));
    // `docker compose exec`, `up` and `ps` keep standard input open by default (`-T` drops only the
    // terminal), so any of them before pg_restore would eat the start of the dump.
    const statements = restore
      .replace(/\\\n\s*/gu, " ")
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .filter((line) => /docker compose /u.test(line));
    const readers = statements.filter((line) => !line.includes("</dev/null"));
    expect(readers).toHaveLength(1);
    expect(readers[0]).toContain("pg_restore");
  });

  it("give the host its code jobs: the image checked under the runner's gVisor before the stack is pointed at it (AH29)", () => {
    for (const part of ["runner", "sandbox-image", "code-proof"]) {
      expect({
        part,
        dispatched: new RegExp(`\\b${part}\\)`, "u").test(host),
      }).toEqual({
        part,
        dispatched: true,
      });
    }
    const body = server.slice(server.indexOf("\nsandbox_image() {"));
    const image = body.slice(0, body.indexOf("\n}\n"));
    // Built by the repository's own build.sh, loaded into the runner's engine, and checked there.
    const order = [
      "deploy/sandbox-image/build.sh build --platform linux/amd64",
      "docker -H unix:///run/oi-compute/docker.sock load",
      "DOCKER_HOST=unix:///run/oi-compute/docker.sock deploy/sandbox-image/build.sh check --platform linux/amd64",
      "install -m 0600 deploy/sandbox-image/image.lock.json",
    ].map((step) => image.indexOf(step));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    // The template is the lock's own amd64 id, and only once the runner's engine holds it.
    const runnerBody = server.slice(server.indexOf("\nrunner() {"));
    const runner = runnerBody.slice(0, runnerBody.indexOf("\n}\n"));
    expect(runner).toContain('p.get("state") == "built"');
    expect(runner.indexOf("image inspect")).toBeLessThan(
      runner.indexOf("set_env COMPUTE_TEMPLATE")
    );
    // The proof runs as ctl, whose log the override turns off, with its script read-only.
    expect(server).toContain(
      '-v "$state/code-proof.ts:/app/deploy/au-host/code-proof.ts:ro"'
    );
    expect(service(override, "ctl")).toContain("driver: none");
  });

  it("write the operator machine's marker before Telegram's webhook moves (AH23)", () => {
    const webhook = host.slice(host.indexOf("\n  webhook)"));
    expect(
      webhook.indexOf('mv "$owner_marker.next" "$owner_marker"')
    ).toBeLessThan(webhook.indexOf("on_host webhook"));
  });
});

describe("the off-host pull of the sealed nightly copies", () => {
  const part = host.slice(host.indexOf("\n  backup-pull)"));
  const body = part.slice(0, part.indexOf("\n    ;;\n"));

  it("is a part of host.sh, listed among those run on the operator's own machine", () => {
    expect(host).toMatch(/\n {2}backup-pull\)/u);
    const header = host.slice(0, host.indexOf("\nset -eu"));
    const own = header.slice(header.indexOf("# On this machine:"));
    expect(own).toContain("#   backup-pull ");
    // The usage it prints is the whole header, the new line included.
    const printed = /sed -n '2,(\d+)p' "\$0"/u.exec(host)?.[1];
    expect(Number(printed)).toBe(header.split("\n").length);
  });

  it("keeps the copies in the kit's own folder outside every checkout, unless AU_BACKUP_DIR names one", () => {
    expect(host).toContain(
      "backup_dir=${AU_BACKUP_DIR:-$HOME/.ultraagent/au-host-backups}"
    );
    expect(body).toContain('chmod 700 "$backup_dir"');
    expect(body).toContain("(umask 077 && remote");
  });

  it("takes only a backup's own names, checks each copy's sha256 before keeping it, and keeps 7 days", () => {
    expect(body).toContain("agent-[0-9]*Z.dump.gpg) ;; *) continue ;;");
    expect(body).toMatch(
      /if \[ "\$\(sha256_of "\$backup_dir\/\$name\.partial"\)" = "\$sum" \]/u
    );
    expect(body.indexOf('rm -f "$backup_dir/$name.partial"')).toBeGreaterThan(
      body.indexOf("else")
    );
    expect(body).toContain("-mtime +6 -delete");
    // The inner ssh of the nightly pull never reads the list its loop reads.
    expect(body).toMatch(/backup-send \$name" <\/dev\/null/u);
  });

  it("says what it would do on a dry run, and sends nothing", () => {
    const scratch = mkdtempSync(join(tmpdir(), "au-pull-"));
    try {
      const keyFile = join(scratch, "key");
      writeFileSync(keyFile, "not a key");
      const run = spawnSync(
        "sh",
        ["deploy/au-host/host.sh", "--dry-run", "backup-pull"],
        {
          encoding: "utf8",
          env: {
            NODE_ENV: "test",
            PATH: "/usr/bin:/bin",
            HOME: scratch,
            AU_HOST_SSH_HOST: "host.example.com",
            AU_HOST_SSH_PORT: "22",
            AU_HOST_SSH_KEY: keyFile,
          },
        }
      );
      expect(run.status).toBe(0);
      expect(run.stdout.trim()).toBe(
        `would pull every sealed copy the host lists into ${join(scratch, ".ultraagent/au-host-backups")}, check each sha256, and keep 7 days`
      );
      expect(existsSync(join(scratch, ".ultraagent"))).toBe(false);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

describe("the env layering (AH17)", () => {
  const scratch = mkdtempSync(join(tmpdir(), "au-env-"));
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
  const shared = join(scratch, "shared.env");
  const bot = join(scratch, "bot.env");
  writeFileSync(
    shared,
    [
      "OPENAI_API_KEY=made-up-value-for-this-test",
      "TELEGRAM_BOT_TOKEN=123:made-up",
      "TELEGRAM_WEBHOOK_SECRET_TOKEN=the-macs-own",
      "LLM_PROVIDER=openai",
      "NOT_DECLARED_ANYWHERE=1",
      "CLOUDFLARE_API_TOKEN=made-up",
      "",
    ].join("\n")
  );
  writeFileSync(
    bot,
    [
      `BETTER_AUTH_SECRET=${"a".repeat(40)}`,
      `SECRET_ENCRYPTION_KEY=${Buffer.alloc(32, 1).toString("base64")}`,
      "INTERNAL_SUBJECTS=telegram:1",
      "INTERNAL_SUBJECTS_ACK=the-macs-own",
      "COMPUTE_POD_URL=http://127.0.0.1:3300",
      "",
    ].join("\n")
  );
  const layer = (carry: "0" | "1") =>
    spawnSync(
      "node_modules/.bin/tsx",
      [
        "deploy/au-host/env-layer.ts",
        shared,
        bot,
        ".env.example",
        "shared/environment/layers.ts",
        carry,
      ],
      { encoding: "utf8" }
    );

  it("copies only names the env schema declares or the bot's wiring, and leaves what the host makes", () => {
    const run = layer("1");
    expect(run.status).toBe(0);
    const names = run.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("=")[0] ?? "")
      .toSorted((a, b) => a.localeCompare(b));
    expect(names).toEqual(
      [
        "AUDIT_MASTER_KEY",
        "AUDIT_SIGNING_KEY",
        "AUDIT_VERIFY_KEY",
        "BETTER_AUTH_SECRET",
        "INTERNAL_SUBJECTS",
        "OPENAI_API_KEY",
        "SECRET_ENCRYPTION_KEY",
        "SUBJECT_HASH_KEY",
        "TELEGRAM_BOT_TOKEN",
      ].toSorted((a, b) => a.localeCompare(b))
    );
    expect(run.stderr).toContain("NOT_DECLARED_ANYWHERE");
    // Names go to standard error, never a value.
    expect(run.stderr).not.toContain("made-up-value-for-this-test");
  });

  it("stops without the ledger flag when the bot sets no ledger keys (AH10)", () => {
    const run = layer("0");
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("--carry-development-ledger");
  });

  it("never carries the ledger's own key from the operator's machine: the host makes its own (H7)", () => {
    const withKey = join(scratch, "shared-with-key.env");
    writeFileSync(
      withKey,
      `${readFileSync(shared, "utf8")}SESSION_WORDS_KEY=${"9f".repeat(32)}\n`
    );
    const run = spawnSync(
      "node_modules/.bin/tsx",
      [
        "deploy/au-host/env-layer.ts",
        withKey,
        bot,
        ".env.example",
        "shared/environment/layers.ts",
        "1",
      ],
      { encoding: "utf8" }
    );
    expect(run.status).toBe(0);
    expect(run.stdout).not.toContain("SESSION_WORDS_KEY");
    expect(run.stdout).not.toContain("9f".repeat(32));
    expect(run.stderr).not.toContain("9f".repeat(32));
  });
});

/** The env file's lines that set the ledger's own key. */
function keyLines(envfile: string) {
  return readFileSync(envfile, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("SESSION_WORDS_KEY="));
}

describe("the ledger's own key on the host (the convergence cold check on batch 7b, H7)", () => {
  const scratch = mkdtempSync(join(tmpdir(), "au-ledger-key-"));
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
  /** One function of server.sh, as the file defines it. */
  const part = (name: string) => {
    const start = server.indexOf(`\n${name}() {`);
    if (start === -1) throw new Error(`server.sh defines no ${name}.`);
    const end = server.indexOf("\n}\n", start);
    return server.slice(start + 1, end + 2);
  };
  /** The host's step, run on an env file of the test's own, with server.sh's own helpers. */
  const run = (envfile: string) =>
    spawnSync(
      "sh",
      [
        "-eu",
        "-c",
        [
          `envfile='${envfile}'`,
          "say() { printf '%s\\n' \"$*\"; }",
          "fail() { printf '%s\\n' \"$*\" >&2; exit 1; }",
          part("env_value"),
          part("set_env"),
          part("session_words_key"),
          "session_words_key",
        ].join("\n"),
      ],
      { encoding: "utf8" }
    );
  it("makes one when the env file has none: 32 random bytes as hex, never printed", () => {
    const envfile = join(scratch, "fresh.env");
    writeFileSync(envfile, "PUBLIC_HOST=au.example\nSUBJECT_HASH_KEY=kept\n");
    const made = run(envfile);
    expect(made.status).toBe(0);
    const lines = keyLines(envfile);
    expect(lines).toHaveLength(1);
    const value = (lines[0] ?? "").slice("SESSION_WORDS_KEY=".length);
    expect(value).toMatch(/^[0-9a-f]{64}$/u);
    expect(new Set(value).size).toBeGreaterThanOrEqual(10);
    expect(`${made.stdout}${made.stderr}`).not.toContain(value);
    expect(`${made.stdout}${made.stderr}`).not.toContain(value.slice(0, 8));
    // Nothing else in the file moved.
    expect(readFileSync(envfile, "utf8")).toContain("PUBLIC_HOST=au.example\n");
    expect(readFileSync(envfile, "utf8")).toContain("SUBJECT_HASH_KEY=kept\n");
    // A second host's is its own.
    const second = join(scratch, "second.env");
    writeFileSync(second, "PUBLIC_HOST=au.example\n");
    expect(run(second).status).toBe(0);
    expect(keyLines(second)).not.toEqual(lines);
  });

  it("keeps the one the host has, and makes one where its line is empty", () => {
    const envfile = join(scratch, "kept.env");
    const kept = `SESSION_WORDS_KEY=${"5e".repeat(32)}`;
    writeFileSync(envfile, `PUBLIC_HOST=au.example\n${kept}\n`);
    const again = run(envfile);
    expect(again.status).toBe(0);
    expect(keyLines(envfile)).toEqual([kept]);
    expect(`${again.stdout}${again.stderr}`).not.toContain("5e".repeat(32));
    const empty = join(scratch, "empty.env");
    writeFileSync(empty, "PUBLIC_HOST=au.example\nSESSION_WORDS_KEY=\n");
    expect(run(empty).status).toBe(0);
    expect(keyLines(empty)).toEqual([
      expect.stringMatching(/^SESSION_WORDS_KEY=[0-9a-f]{64}$/u),
    ]);
  });

  it("runs on every release, before the stack starts, and the deployment's first keys make one too", () => {
    const release = part("release");
    const at = release.indexOf("session_words_key");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(release.indexOf("./scripts/deploy.sh --prebuilt"));
    expect(readFileSync("scripts/deployment-keys.mjs", "utf8")).toMatch(
      /^ {2}SESSION_WORDS_KEY: hex\(\),$/mu
    );
    // A part of its own as well, for the runbook.
    expect(server).toMatch(/^ {2}session-words-key\) session_words_key ;;$/mu);
  });
});

/** One function of server.sh, as the file defines it. */
function serverPart(name: string) {
  const start = server.indexOf(`\n${name}() {`);
  if (start === -1) throw new Error(`server.sh defines no ${name}.`);
  const end = server.indexOf("\n}\n", start);
  return server.slice(start + 1, end + 2);
}

/** server.sh's own helpers, run on the test's files, then `script`. */
function onServer(
  variables: Readonly<Record<string, string>>,
  parts: readonly string[],
  script: string
) {
  return spawnSync(
    "sh",
    [
      "-eu",
      "-c",
      [
        ...Object.entries(variables).map(
          ([name, value]) => `${name}='${value}'`
        ),
        "say() { printf '%s\\n' \"$*\"; }",
        "fail() { printf '%s\\n' \"$*\" >&2; exit 1; }",
        ...parts.map((name) => serverPart(name)),
        script,
      ].join("\n"),
    ],
    { encoding: "utf8" }
  );
}

describe("the names the tunnel carries (OPH44)", () => {
  const scratch = mkdtempSync(join(tmpdir(), "au-tunnel-"));
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
  const hostsFor = (envLines: string, ...named: string[]) => {
    const envfile = join(scratch, `${String(Math.random()).slice(2)}.env`);
    writeFileSync(envfile, envLines);
    return onServer(
      { envfile },
      ["env_value", "files_host_name", "tunnel_hosts"],
      `tunnel_hosts ${named.join(" ")}`
    );
  };

  it("adds the made-things host whenever the env file sets PUBLIC_FILES_HOST, so host.sh tunnel never drops it", () => {
    const run = hostsFor(
      "PUBLIC_HOST=app.example.com\nPUBLIC_FILES_HOST=http://files.example.com\n",
      "au.example.com",
      "app.example.com"
    );
    expect(run.status).toBe(0);
    expect(run.stdout.split("\n").filter(Boolean)).toEqual([
      "au.example.com",
      "app.example.com",
      "files.example.com",
    ]);
  });

  it("carries only the names given while the env file sets none, and each name once", () => {
    const none = hostsFor(
      "PUBLIC_HOST=app.example.com\n",
      "au.example.com",
      "app.example.com"
    );
    expect(none.status).toBe(0);
    expect(none.stdout.split("\n").filter(Boolean)).toEqual([
      "au.example.com",
      "app.example.com",
    ]);
    const twice = hostsFor(
      "PUBLIC_FILES_HOST=http://files.example.com\n",
      "au.example.com",
      "files.example.com"
    );
    expect(twice.stdout.split("\n").filter(Boolean)).toEqual([
      "au.example.com",
      "files.example.com",
    ]);
  });

  it.each([
    "https://files.example.com",
    "files.example.com",
    "http://files.example.com:8099",
    "http://files.example.com/files",
    "http://",
    "http://Files.example.com",
  ])(
    "refuses PUBLIC_FILES_HOST=%s, which the tunnel cannot carry, and writes nothing",
    (value) => {
      const run = hostsFor(`PUBLIC_FILES_HOST=${value}\n`, "au.example.com");
      expect(run.status).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toContain("PUBLIC_FILES_HOST is not http://<name>");
    }
  );

  it("works the names out before the tunnel's credentials or config move, and writes the config from them", () => {
    const tunnel = serverPart("tunnel");
    const at = tunnel.indexOf('hosts=$(tunnel_hosts "$@")');
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(tunnel.indexOf("cp "));
    expect(tunnel).toContain("for host in $hosts; do");
    expect(tunnel).not.toContain('for host in "$@"; do');
  });

  it("stops a release before anything moves while the env file names a made-things host the tunnel does not carry", () => {
    const release = serverPart("release");
    const check = release.indexOf("files=$(files_host_name)");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(release.indexOf('mkdir "$state/release.lock"'));
    expect(release).toContain(
      'grep -q -x -F "  - hostname: $files" "$cloudflared_dir/config.yml"'
    );
    // The same check, on a config the tunnel part wrote before the made-things host existed.
    const config = join(scratch, "config.yml");
    writeFileSync(
      config,
      "ingress:\n  - hostname: au.example.com\n    service: http://ingress:80\n  - hostname: app.example.com\n    service: http://ingress:80\n  - service: http_status:404\n"
    );
    const envfile = join(scratch, "release.env");
    writeFileSync(envfile, "PUBLIC_FILES_HOST=http://files.example.com\n");
    const line = release.slice(check, release.indexOf("\n  fi\n", check) + 5);
    const refused = onServer(
      { envfile, cloudflared_dir: scratch },
      ["env_value", "files_host_name"],
      `${line}\nsay passed`
    );
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("which the tunnel does not carry");
    writeFileSync(
      config,
      `${readFileSync(config, "utf8")}  - hostname: files.example.com\n    service: http://ingress:80\n`
    );
    const carried = onServer(
      { envfile, cloudflared_dir: scratch },
      ["env_value", "files_host_name"],
      `${line}\nsay passed`
    );
    expect(carried.status).toBe(0);
    expect(carried.stdout).toContain("passed");
  });
});

describe("the operator machine's two files after the env layering (OPH46)", () => {
  const scratch = mkdtempSync(join(tmpdir(), "au-env-layer-"));
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
  /** env_layer with the image's run replaced by `lines`, on a host folder of the test's own. */
  const layered = (name: string, lines: string, runs = true) => {
    const folder = join(scratch, name);
    const workstationEnv = join(folder, "env");
    mkdirSync(workstationEnv, { recursive: true });
    writeFileSync(join(workstationEnv, "app.env.from-workstation"), "A=1\n");
    writeFileSync(
      join(workstationEnv, "bot-wiring.env.from-workstation"),
      "B=2\n"
    );
    const envfile = join(folder, "agent.env");
    writeFileSync(envfile, "PUBLIC_HOST=au.example.com\n");
    const run = onServer(
      { envfile, workstation_env: workstationEnv, state: folder },
      ["env_merge", "env_layer"],
      [
        "in_tree() { :; }",
        "image_of() { printf 'agent:test'; }",
        runs
          ? `run_quiet() { printf '${lines}'; }`
          : "run_quiet() { return 1; }",
        `env_layer ${"0".repeat(40)}`,
      ].join("\n")
    );
    return {
      run,
      envfile,
      left: [
        "app.env.from-workstation",
        "bot-wiring.env.from-workstation",
      ].filter((file) => existsSync(join(workstationEnv, file))),
      lines: existsSync(join(folder, "env-layer.lines")),
    };
  };

  it("removes both once the merge succeeds", () => {
    const done = layered("merged", "OPENAI_API_KEY=made-up\\n");
    expect(done.run.status).toBe(0);
    expect(done.left).toEqual([]);
    expect(done.lines).toBe(false);
    expect(readFileSync(done.envfile, "utf8")).toContain(
      "OPENAI_API_KEY=made-up\n"
    );
    expect(done.run.stdout).not.toContain("made-up");
  });

  it("keeps both when the merge refuses what came in, or the layering fails, for the next try", () => {
    const refused = layered("refused", "not a line\\n");
    expect(refused.run.status).toBe(1);
    expect(refused.left).toEqual([
      "app.env.from-workstation",
      "bot-wiring.env.from-workstation",
    ]);
    expect(readFileSync(refused.envfile, "utf8")).toBe(
      "PUBLIC_HOST=au.example.com\n"
    );
    const failed = layered("failed", "", false);
    expect(failed.run.status).toBe(1);
    expect(failed.left).toEqual([
      "app.env.from-workstation",
      "bot-wiring.env.from-workstation",
    ]);
  });
});

describe("what the host states about itself (AH17)", () => {
  it("states the cell au-1 in Australia, the kit's example country", () => {
    const line = execFileSync(
      "node_modules/.bin/tsx",
      ["deploy/au-host/derive.ts"],
      { encoding: "utf8" }
    );
    const entries = z.record(z.string(), z.json()).parse(JSON.parse(line));
    expect(entries.cell).toEqual({
      id: "au-1",
      atRest: "AU",
      metadata: "AU",
      backups: [{ id: "off-host", atRest: "country:IN" }],
      infrastructure: ["host", "edge"],
      // A founders' place in a market derive does not list keeps its people's data here (CBA9).
      placesAtInternal: true,
    });
    expect(servingHost.country).toBe("AU");
    expect(entries["attestations.blob-bucket-in-cell"]).toMatchObject({
      value: "Yes",
    });
    expect(Object.keys(entries)).not.toContain("host");
    const served = Object.entries(entries)
      .filter(([path]) => path.endsWith(".status"))
      .map(([path, value]) => {
        expect(value).toBe("internal");
        return path.split(".")[1] ?? "";
      });
    expect(served.length).toBeGreaterThan(0);
    const effective = buildEffectiveControlPlane({
      file: plane,
      layers: [parseEnvOverrides(line)],
      declarations: [],
    });
    expect(effective.rejected).toEqual([]);
    expect(effective.plane.host).toEqual({ kind: "cell" });
    for (const id of served) {
      expect({ id, reasons: decideCell(effective.plane, id) }).toEqual({
        id,
        reasons: [],
      });
      expect(effective.plane.markets[id]?.status).toBe("internal");
    }
  });
});

/** The line `server.sh derive` writes, from this checkout. */
const derived = () =>
  execFileSync("node_modules/.bin/tsx", ["deploy/au-host/derive.ts"], {
    encoding: "utf8",
  });

describe("every market the file opens to testers is served by derive (CBA5)", () => {
  it("states the three et keys itself, exactly, and closed-beta's beside them", () => {
    const line = derived();
    const entries = z.record(z.string(), z.json()).parse(JSON.parse(line));
    // The et market's keys (ETP1), written by this script.
    expect(entries["markets.et.status"]).toBe("internal");
    expect(entries["markets.et.dataPolicy.allowAtRestIn"]).toEqual([
      "US",
      "AU",
      "country:IN",
    ]);
    expect(entries["markets.et.dataPolicy.allowMetadataIn"]).toEqual([
      "US",
      "GLOBAL",
      "AU",
    ]);
    expect(entries["markets.closed-beta.status"]).toBe("internal");
    expect(entries["markets.closed-beta.dataPolicy.allowAtRestIn"]).toEqual([
      "US",
      "AU",
      "country:IN",
    ]);
    expect(entries["markets.closed-beta.dataPolicy.allowMetadataIn"]).toEqual([
      "US",
      "GLOBAL",
      "AU",
    ]);
    // Twice is the same line, apart from the attestation's own date.
    const again = z.record(z.string(), z.json()).parse(JSON.parse(derived()));
    expect(again).toEqual(entries);
  });

  it("serves every market whose file gives an inviteCap, and its backups pass the doctor's check (RBB3)", () => {
    const line = derived();
    const entries = z.record(z.string(), z.json()).parse(JSON.parse(line));
    const capped = Object.entries(plane.markets)
      .filter(([, market]) => (market.beta.inviteCap ?? 0) > 0)
      .map(([id]) => id);
    expect(capped).toEqual(
      expect.arrayContaining(["au", "in", "et", "closed-beta"])
    );
    expect(
      capped.filter((id) => entries[`markets.${id}.status`] !== "internal")
    ).toEqual([]);
    const effective = buildEffectiveControlPlane({
      file: plane,
      layers: [parseEnvOverrides(line)],
      declarations: [],
    });
    expect(effective.rejected).toEqual([]);
    expect(
      backupPlaceItems(effective.plane, effective.plane.cell.backups ?? [])
    ).toEqual([]);
  });
});
