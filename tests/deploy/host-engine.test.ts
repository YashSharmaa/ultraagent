/**
 * A tunnelled host's engine and its weekly window, as they were first set by hand on 7 December
 * 2026 and as `server.sh` now sets them (decisions HDK1 to HDK7), proved on folders of the test's
 * own with server.sh's own functions and a `systemctl`, `apt-get`, `apt-mark`, `dpkg-query`, `gpg`
 * and `curl` that write down what they were told, as tests/deploy/release-story.test.ts drives
 * `release`:
 *
 * - `units` writes the weekly window's guard, ultra-reboot.service and .timer and ultra-stack.service
 *   byte for byte as the session's run-W1.sh wrote them (tests/fixtures/au-host/reboot-window-w1.txt
 *   is that file, unchanged), but for the one guard line HDK6 names; a second `units` writes nothing
 *   and reloads nothing, and on today's host it writes the guard alone and the network's wait;
 * - the guard's list of server.sh parts is every part that writes, read from server.sh's own
 *   dispatch, and never the health timer's;
 * - the network's wait at boot is bounded, and the stack's unit is left as it was;
 * - `runtime` takes Docker from Docker's own source only behind its key's fingerprint, at the pins,
 *   held, leaves a host that has them alone, and refuses anything else with nothing changed;
 * - nothing in the kit removes or purges a package;
 * - `status` says the engine's versions, the pins and their holds, and a newer build on offer.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const server = readFileSync("deploy/au-host/server.sh", "utf8");
/** What an operator ran on the host by hand to install the window (run-W1.sh, as it ran). */
const w1 = readFileSync("tests/fixtures/au-host/reboot-window-w1.txt", "utf8");

/** One function of server.sh, as the file defines it. */
function part(name: string) {
  const start = server.indexOf(`\n${name}() {`);
  if (start === -1) throw new Error(`server.sh defines no ${name}.`);
  const end = server.indexOf("\n}\n", start);
  return server.slice(start + 1, end + 2);
}

/** One top-level assignment of server.sh, as the file writes it. */
function assignment(name: string) {
  const line = new RegExp(`^${name}=.*$`, "mu").exec(server)?.[0];
  if (line === undefined) throw new Error(`server.sh sets no ${name}.`);
  return line;
}

/** The bodies of a script's quoted here-documents, in order. */
function heredocs(text: string) {
  return [...text.matchAll(/<<'EOF'\n([\s\S]*?\n)EOF\n/gu)].map(
    (match) => match[1] ?? ""
  );
}

const [w1Guard = "", w1Reboot = "", w1Timer = "", w1Stack = ""] = heredocs(w1);

/** The guard's one line that HDK6 changed, as W1 wrote it. */
const w1GuardLine =
  "pgrep -f 'server[.]sh (image|release|restore|drill|backup|runner|sandbox-image|sandbox-record|code-proof|units|migrations|dump-out|anchor-import)' >/dev/null && no \"a server.sh part is running\"";

const scratch = mkdtempSync(join(tmpdir(), "host-engine-"));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function executable(path: string, text: string) {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** A shell script's run with these fakes first on its PATH. */
function run(
  bin: string,
  script: string,
  env: Readonly<Record<string, string>> = {}
) {
  const result = spawnSync("sh", ["-eu", "-c", script], {
    encoding: "utf8",
    env: { NODE_ENV: "test", PATH: `${bin}:/usr/bin:/bin`, ...env },
  });
  return { ...result, said: `${result.stdout}${result.stderr}` };
}

const prelude = [
  "say() { printf '%s\\n' \"$*\"; }",
  "fail() { printf '%s\\n' \"$*\" >&2; exit 1; }",
];

interface UnitsHost {
  readonly folder: string;
  readonly units: string;
  readonly guard: string;
  readonly log: string;
  readonly bin: string;
}

/** A host for `units`: a release in place, its state folder, and the systemd folder of its own. */
function unitsHost(): UnitsHost {
  const folder = mkdtempSync(join(scratch, "units-"));
  const link = join(folder, "agent");
  mkdirSync(join(link, "deploy/au-host"), { recursive: true });
  writeFileSync(join(link, "deploy/au-host/server.sh"), "# server.sh\n");
  mkdirSync(join(folder, "state"));
  mkdirSync(join(folder, "systemd"));
  mkdirSync(join(folder, "sbin"));
  const bin = join(folder, "bin");
  mkdirSync(bin);
  const log = join(folder, "systemctl.log");
  executable(
    join(bin, "systemctl"),
    `#!/bin/sh\nprintf 'systemctl %s\\n' "$*" >> "${log}"\nexit 0\n`
  );
  return {
    folder,
    units: join(folder, "systemd"),
    guard: join(folder, "sbin/ultra-reboot-guard"),
    log,
    bin,
  };
}

function units(at: UnitsHost) {
  const script = [
    `link='${join(at.folder, "agent")}'`,
    `state='${join(at.folder, "state")}'`,
    `units_dir='${at.units}'`,
    `reboot_guard='${at.guard}'`,
    "compose_files=compose.yaml:deploy/au-host/compose.tunnel.yaml",
    ...prelude,
    part("in_release"),
    part("put_unit"),
    part("units"),
    "units",
  ].join("\n");
  const before = existsSync(at.log) ? readFileSync(at.log, "utf8") : "";
  const result = run(at.bin, script);
  const after = existsSync(at.log) ? readFileSync(at.log, "utf8") : "";
  return {
    ...result,
    systemctl: after.slice(before.length).trim().split("\n").filter(Boolean),
  };
}

function mode(path: string) {
  return (statSync(path).mode & 0o777).toString(8);
}

describe("units installs the weekly window as it was written by hand (HDK4, HDK6)", () => {
  it("reads the four files from the hand-run run-W1.sh", () => {
    expect(heredocs(w1)).toHaveLength(4);
    expect(w1Guard.startsWith("#!/bin/sh\n")).toBe(true);
    expect(w1Reboot).toContain("ExecStart=/usr/bin/systemctl reboot\n");
    expect(w1Timer).toContain("OnCalendar=Sat *-*-* 22:00:00 UTC\n");
    expect(w1Stack).toContain("Wants=network-online.target docker.service\n");
  });

  it("writes ultra-reboot.service and ultra-stack.service byte for byte, the timer but for its hour, and the guard but for its lines of parts and builds and its wait for work in flight", () => {
    const at = unitsHost();
    const first = units(at);
    expect(first.status).toBe(0);
    expect(readFileSync(join(at.units, "ultra-reboot.service"), "utf8")).toBe(
      w1Reboot
    );
    expect(readFileSync(join(at.units, "ultra-stack.service"), "utf8")).toBe(
      w1Stack
    );
    // The timer: W1's, but for its hour, the quietest across India and Australia (D5).
    const timer = readFileSync(
      join(at.units, "ultra-reboot.timer"),
      "utf8"
    ).split("\n");
    const w1TimerLines = w1Timer.split("\n");
    expect(timer).toHaveLength(w1TimerLines.length);
    expect(
      timer
        .map((line, index) => ({ line, was: w1TimerLines[index] }))
        .filter(({ line, was }) => line !== was)
    ).toEqual([
      {
        line: "Description=The weekly maintenance window: Sunday 00:00 India time (Saturday 18:30 UTC)",
        was: "Description=The weekly maintenance window: Sunday 03:30 India time (Saturday 22:00 UTC)",
      },
      {
        line: "OnCalendar=Sat *-*-* 18:30:00 UTC",
        was: "OnCalendar=Sat *-*-* 22:00:00 UTC",
      },
    ]);
    // The guard: W1's lines, but for its list of parts (HDK6) and its match of a build or a
    // one-off container (D5), with its wait for a turn or a job in flight before the rest (D5).
    const written = readFileSync(at.guard, "utf8");
    const waitStart = written.indexOf("# A person's turn or a background job");
    const waitEnd = written.indexOf("\ndone\n", waitStart) + "\ndone\n".length;
    expect(waitStart).toBeGreaterThan(0);
    const guard = (written.slice(0, waitStart) + written.slice(waitEnd)).split(
      "\n"
    );
    const original = w1Guard.split("\n");
    expect(guard).toHaveLength(original.length);
    const changed = guard
      .map((line, index) => ({ line, index, was: original[index] }))
      .filter(({ line, was }) => line !== was);
    expect(changed.map(({ index, was }) => ({ index, was }))).toEqual([
      { index: 9, was: w1GuardLine },
      {
        index: 11,
        was: "pgrep -f 'docker-compose compose (build|run)|buildx (build|bake)' >/dev/null && no \"a build or a one-off container is running\"",
      },
    ]);
    expect(mode(at.guard)).toBe("700");
    for (const name of [
      "ultra-reboot.service",
      "ultra-reboot.timer",
      "ultra-stack.service",
    ])
      expect(mode(join(at.units, name))).toBe("644");
    // Enabled as W1 enabled them: the stack at boot, the timer now; one reload for what it wrote.
    expect(first.systemctl).toEqual([
      "systemctl daemon-reload",
      "systemctl enable ultra-stack.service",
      "systemctl enable --now ultra-backup.timer ultra-health.timer ultra-reboot.timer",
    ]);
  });

  it("changes nothing when run again: no file written, no reload", () => {
    const at = unitsHost();
    expect(units(at).status).toBe(0);
    const files = [
      at.guard,
      ...[
        "ultra-backup.service",
        "ultra-backup.timer",
        "ultra-health.service",
        "ultra-health.timer",
        "ultra-reboot.service",
        "ultra-reboot.timer",
        "ultra-stack.service",
        "systemd-networkd-wait-online.service.d/ultra-boot.conf",
      ].map((name) => join(at.units, name)),
    ];
    const before = files.map((path) => ({
      path,
      text: readFileSync(path, "utf8"),
      changed: statSync(path).mtimeMs,
    }));
    const again = units(at);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain(
      "written: nothing, every file was already as written"
    );
    expect(again.systemctl).not.toContain("systemctl daemon-reload");
    expect(
      files.map((path) => ({
        path,
        text: readFileSync(path, "utf8"),
        changed: statSync(path).mtimeMs,
      }))
    ).toEqual(before);
    expect(existsSync(`${at.guard}.next`)).toBe(false);
  });

  it("on today's host, as W1 left it, writes the guard, the timer and the network's wait alone", () => {
    const at = unitsHost();
    expect(units(at).status).toBe(0);
    // The host as it was left by hand: W1's own four files over what units wrote.
    writeFileSync(at.guard, w1Guard);
    chmodSync(at.guard, 0o700);
    writeFileSync(join(at.units, "ultra-reboot.service"), w1Reboot);
    writeFileSync(join(at.units, "ultra-reboot.timer"), w1Timer);
    writeFileSync(join(at.units, "ultra-stack.service"), w1Stack);
    rmSync(join(at.units, "systemd-networkd-wait-online.service.d"), {
      recursive: true,
    });
    const today = units(at);
    expect(today.status).toBe(0);
    expect(today.stdout).toContain(
      `written: ${at.guard} ultra-reboot.timer systemd-networkd-wait-online.service.d/ultra-boot.conf\n`
    );
  });
});

/** The guard's list of server.sh parts, as `units` writes it. */
const guardParts = (() => {
  const line = heredocs(part("units")).find((body) =>
    body.startsWith("#!/bin/sh\n")
  );
  const parts = /server\[\.\]sh \(([^)]+)\)/u.exec(
    (line ?? "").split("\n").find((text) => text.includes("pgrep")) ?? ""
  )?.[1];
  if (parts === undefined) throw new Error("No list of parts in the guard.");
  return parts.split("|");
})();

/** Every part server.sh's dispatch runs. */
const dispatched = (() => {
  const body = server.slice(server.lastIndexOf('\ncase "$part" in\n'));
  return [...body.matchAll(/^ {2}([a-z][a-z-]*)\) /gmu)].map(
    (match) => match[1] ?? ""
  );
})();

/** The parts a reboot may cut off: each only reads, or is the health timer's own. */
const readsOnly = [
  "status",
  "release-log",
  "health",
  "doctor",
  "counts",
  "audit-verify",
  "backup-list",
  "webhook-info",
  "webhook-hash",
  "webhook-released",
];

describe("the guard's list of server.sh parts (HDK6)", () => {
  it("names every part that writes, from the dispatch server.sh has today, and only real parts", () => {
    expect(dispatched.length).toBeGreaterThan(40);
    expect(dispatched).toContain("check");
    expect(dispatched).toContain("release-log");
    expect(readsOnly.filter((name) => !dispatched.includes(name))).toEqual([]);
    // The guard's pgrep reads a name as the start of a part's: `backup` also stops a reboot during
    // backup-passphrase and backup-send, `release` during release-log.
    const pattern = new RegExp(`server[.]sh (${guardParts.join("|")})`, "u");
    const unaccounted = dispatched.filter(
      (name) =>
        !pattern.test(`sh /var/lib/ultra/server.sh ${name}`) &&
        !readsOnly.includes(name)
    );
    expect(unaccounted).toEqual([]);
    expect(guardParts.filter((name) => !dispatched.includes(name))).toEqual([]);
    // Everything W1's guard named stays named: the list only grows.
    const w1Parts =
      /server\[\.\]sh \(([^)]+)\)/u.exec(w1GuardLine)?.[1]?.split("|") ?? [];
    expect(w1Parts.filter((name) => !guardParts.includes(name))).toEqual([]);
    expect(guardParts).toContain("check");
  });

  it("matches each such part as host.sh runs it, and never the health timer's run", () => {
    const pattern = new RegExp(`server[.]sh (${guardParts.join("|")})`, "u");
    for (const name of guardParts)
      expect({
        name,
        matched: pattern.test(`sh /var/lib/ultra/server.sh ${name} x`),
      }).toEqual({ name, matched: true });
    // A retry is a release's own argument.
    expect(
      pattern.test(
        `sh /var/lib/ultra/server.sh release ${"a".repeat(40)} --retry`
      )
    ).toBe(true);
    expect(pattern.test("/bin/sh /var/lib/ultra/server.sh health")).toBe(false);
    expect(pattern.test("/bin/sh /var/lib/ultra/server.sh status")).toBe(false);
  });

  it("refuses the reboot while a check runs, and allows it while health runs", () => {
    const at = unitsHost();
    expect(units(at).status).toBe(0);
    const journal = join(at.folder, "journal");
    executable(
      join(at.bin, "pgrep"),
      '#!/bin/sh\n[ "$1" = -f ] || exit 2\nprintf \'%s\\n\' "$FAKE_PS" | grep -E -q "$2"\n'
    );
    executable(join(at.bin, "fuser"), "#!/bin/sh\nexit 1\n");
    executable(join(at.bin, "systemctl"), "#!/bin/sh\nexit 3\n");
    // Nothing in flight (D5).
    executable(join(at.bin, "docker"), "#!/bin/sh\necho 0\n");
    executable(
      join(at.bin, "logger"),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> "${journal}"\n`
    );
    const guard = (ps: string) =>
      spawnSync("sh", [at.guard], {
        encoding: "utf8",
        env: {
          NODE_ENV: "test",
          PATH: `${at.bin}:/usr/bin:/bin`,
          FAKE_PS: ps,
        },
      }).status;
    expect(guard(`sh /var/lib/ultra/server.sh check ${"a".repeat(40)}`)).toBe(
      1
    );
    expect(readFileSync(journal, "utf8")).toContain(
      "weekly window: no reboot this time: a server.sh part is running"
    );
    expect(guard("/bin/sh /var/lib/ultra/server.sh health")).toBe(0);
  }, 30_000);
});

describe("the network's wait at boot (HDK5)", () => {
  it("is one managed link or 20 seconds, in a drop-in, and the stack's unit is W1's", () => {
    const at = unitsHost();
    expect(units(at).status).toBe(0);
    const dropIn = readFileSync(
      join(at.units, "systemd-networkd-wait-online.service.d/ultra-boot.conf"),
      "utf8"
    );
    const lines = dropIn
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([
      "[Service]",
      "ExecStart=",
      "ExecStart=/usr/lib/systemd/systemd-networkd-wait-online --any --timeout=20",
    ]);
    expect(readFileSync(join(at.units, "ultra-stack.service"), "utf8")).toBe(
      w1Stack
    );
  });
});

const pins = assignment("docker_pins");
const pinned = (/'([^']+)'/u.exec(pins)?.[1] ?? "").split(" ");

/** A pin's package and version. */
function pinOf(pin: string) {
  const [name = "", version = ""] = pin.split("=");
  return { name, version };
}
const fingerprint = "9DC858229FC7DD38854AE2D88D81803C0EBFCD88";

interface EngineHost {
  readonly folder: string;
  readonly bin: string;
  readonly dpkg: string;
  readonly holds: string;
  readonly apt: string;
  readonly keyring: string;
  readonly sources: string;
}

/** A host for the engine: dpkg's records, apt's holds and calls, Docker's key and versions. */
function engineHost(
  packages: readonly string[],
  holds: readonly string[] = []
): EngineHost {
  const folder = mkdtempSync(join(scratch, "engine-"));
  const bin = join(folder, "bin");
  mkdirSync(bin);
  mkdirSync(join(folder, "apt/keyrings"), { recursive: true });
  mkdirSync(join(folder, "apt/sources.list.d"), { recursive: true });
  const dpkg = join(folder, "dpkg");
  const holdsFile = join(folder, "holds");
  const apt = join(folder, "apt.log");
  writeFileSync(dpkg, packages.map((line) => `${line}\n`).join(""));
  writeFileSync(holdsFile, holds.map((name) => `${name}\n`).join(""));
  writeFileSync(apt, "");
  writeFileSync(
    join(folder, "os-release"),
    'NAME="Ubuntu"\nVERSION_CODENAME=noble\n'
  );
  // dpkg's records: one line each, "<name> <abbreviation> <version>".
  executable(
    join(bin, "dpkg-query"),
    [
      "#!/bin/sh",
      'for last in "$@"; do :; done',
      "format=$2",
      `line=$(grep "^$last " "${dpkg}") || { echo "dpkg-query: no packages found matching $last" >&2; exit 1; }`,
      "set -- $line",
      'case "$format" in',
      '  *Version*) printf \'%s  %s\\n\' "$2" "$3" ;;',
      "  *) printf '%s ' \"$2\" ;;",
      "esac",
      "",
    ].join("\n")
  );
  executable(
    join(bin, "apt-get"),
    [
      "#!/bin/sh",
      `printf 'apt-get %s\\n' "$*" >> "${apt}"`,
      'case " $* " in *" install "*) ;; *) exit 0 ;; esac',
      'for word in "$@"; do',
      '  case "$word" in *=*) name=${word%%=*}; version=${word#*=};',
      `    grep -v "^$name " "${dpkg}" > "${dpkg}.next" || true; mv "${dpkg}.next" "${dpkg}";`,
      `    printf '%s ii %s\\n' "$name" "$version" >> "${dpkg}" ;; esac`,
      "done",
      "",
    ].join("\n")
  );
  executable(
    join(bin, "apt-mark"),
    [
      "#!/bin/sh",
      `printf 'apt-mark %s\\n' "$*" >> "${apt}"`,
      'case "$1" in',
      `  showhold) cat "${holdsFile}" ;;`,
      `  hold) shift; for name in "$@"; do printf '%s\\n' "$name" >> "${holdsFile}"; done ;;`,
      "  *) exit 2 ;;",
      "esac",
      "",
    ].join("\n")
  );
  // apt's candidate: the one CANDIDATES names ("<name>=<version> ..."), else what is installed.
  executable(
    join(bin, "apt-cache"),
    [
      "#!/bin/sh",
      '[ "$1" = policy ] || exit 2',
      `have=$(grep "^$2 " "${dpkg}" | awk '{print $3}')`,
      "candidate=$have",
      'for pair in $CANDIDATES; do [ "${pair%%=*}" = "$2" ] && candidate=${pair#*=}; done',
      'printf \'%s:\\n  Installed: %s\\n  Candidate: %s\\n\' "$2" "${have:-(none)}" "${candidate:-(none)}"',
      "",
    ].join("\n")
  );
  executable(
    join(bin, "dpkg"),
    [
      "#!/bin/sh",
      'case "$1" in',
      "  --print-architecture) echo amd64 ;;",
      '  --compare-versions) [ "$3" = gt ] || exit 2; [ "$2" != "$4" ] && [ "$(printf \'%s\\n%s\\n\' "$2" "$4" | sort -V | tail -n 1)" = "$2" ] ;;',
      "  *) exit 2 ;;",
      "esac",
      "",
    ].join("\n")
  );
  // The key as it is downloaded: KEY holds its primary keys' fingerprints, each with a subkey.
  executable(
    join(bin, "curl"),
    [
      "#!/bin/sh",
      `printf 'curl %s\\n' "$*" >> "${apt}"`,
      '[ -n "$KEY" ] || exit 22',
      'while [ "$#" -gt 0 ]; do [ "$1" = -o ] && { printf \'%s\\n\' "$KEY" > "$2"; exit 0; }; shift; done',
      "exit 2",
      "",
    ].join("\n")
  );
  executable(
    join(bin, "gpg"),
    [
      "#!/bin/sh",
      'for file in "$@"; do :; done',
      '[ -f "$file" ] || exit 2',
      'for key in $(cat "$file"); do',
      '  printf \'pub:-:4096:1:%s:1490000000:::-:::scESC:::::::::0:\\nfpr:::::::::%s:\\nuid:-::::1490000000::X::Docker Release (CE deb) <docker@docker.com>::::::::::0:\\nsub:-:4096:1:%s:1490000000::::::s:::::::::\\nfpr:::::::::SUB%s:\\n\' "$key" "$key" "$key" "$key"',
      "done",
      "",
    ].join("\n")
  );
  executable(
    join(bin, "docker"),
    [
      "#!/bin/sh",
      'case "$*" in',
      "  'version --format {{.Server.Version}}') echo 29.10.1 ;;",
      "  'compose version --short') echo 5.8.1 ;;",
      "  'buildx version') echo 'github.com/docker/buildx v0.39.1 abcdef' ;;",
      "  *) exit 1 ;;",
      "esac",
      "",
    ].join("\n")
  );
  executable(
    join(bin, "containerd"),
    "#!/bin/sh\necho 'containerd containerd v2.4.2 b7a25261e029'\n"
  );
  executable(join(bin, "runc"), "#!/bin/sh\necho 'runc version 1.5.3'\n");
  return {
    folder,
    bin,
    dpkg,
    holds: holdsFile,
    apt,
    keyring: join(folder, "apt/keyrings/docker.asc"),
    sources: join(folder, "apt/sources.list.d/docker.sources"),
  };
}

function engine(
  at: EngineHost,
  call: "docker_engine" | "engine_status",
  env: Readonly<Record<string, string>> = {}
) {
  const script = [
    pins,
    assignment("docker_key_url"),
    assignment("docker_key_fingerprint"),
    `docker_keyring='${at.keyring}'`,
    `docker_sources='${at.sources}'`,
    `os_release='${join(at.folder, "os-release")}'`,
    ...prelude,
    part("installed_version"),
    part("dpkg_has"),
    part("key_fingerprints"),
    part("docker_source_text"),
    part("docker_trust_differs"),
    part("docker_engine"),
    part("engine_status"),
    call,
  ].join("\n");
  const result = run(at.bin, script, env);
  return {
    ...result,
    apt: readFileSync(at.apt, "utf8").trim().split("\n").filter(Boolean),
    holds: readFileSync(at.holds, "utf8").trim().split("\n").filter(Boolean),
  };
}

/** Today's host: the five at their pins and held, Ubuntu's two left in dpkg's 'rc' state. */
const today = [
  ...pinned.map((pin) => `${pinOf(pin).name} hi ${pinOf(pin).version}`),
  "docker.io rc 29.1.3-0ubuntu3~24.04.2",
  "containerd rc 2.2.1-0ubuntu1~24.04.4",
];
const names = pinned.map((pin) => pin.split("=")[0] ?? "");

/** Docker's source as step P2 wrote it on the host by hand, for this host's own keyring. */
function sourceOf(at: EngineHost) {
  return `Types: deb\nURIs: https://download.docker.com/linux/ubuntu\nSuites: noble\nComponents: stable\nArchitectures: amd64\nSigned-By: ${at.keyring}\n`;
}

/** The key and the source today's host has: Docker's own, as they were fetched and written by hand. */
function trusted(at: EngineHost) {
  writeFileSync(at.keyring, `${fingerprint}\n`);
  writeFileSync(at.sources, sourceOf(at));
  return at;
}

/** No call that removes or purges a package, of apt or of dpkg. */
const removes =
  /\b(?:apt|apt-get|aptitude) (?:\S+ )*?(?:purge|autoremove|remove)\b|--purge\b|--auto-remove\b|\bdpkg (?:-\S+ )*(?:-P|--purge|-r|--remove)\b/u;

describe("Docker's engine on the host (HDK1 to HDK3)", () => {
  it("writes the pins once, for the five packages on the host, at the versions it runs", () => {
    expect(pinned).toEqual([
      "docker-ce=5:29.10.1-1~ubuntu.24.04~noble",
      "docker-ce-cli=5:29.10.1-1~ubuntu.24.04~noble",
      "containerd.io=2.4.2-4~ubuntu.24.04~noble",
      "docker-buildx-plugin=0.39.1-1~ubuntu.24.04~noble",
      "docker-compose-plugin=5.8.1-1~ubuntu.24.04~noble",
    ]);
    // One place: no version of them is written anywhere else in the kit's scripts.
    for (const file of [
      "deploy/au-host/server.sh",
      "deploy/au-host/host.sh",
      "deploy/au-host/preflight.sh",
      "scripts/deploy.sh",
    ]) {
      const text = readFileSync(file, "utf8");
      for (const pin of pinned) {
        const version = pin.split("=")[1] ?? "";
        const written = file.endsWith("server.sh") ? pin : version;
        expect({
          file,
          written,
          times: text.split(written).length - 1,
        }).toEqual({
          file,
          written,
          times: file.endsWith("server.sh") ? 1 : 0,
        });
      }
    }
    // docker-ce and docker-ce-cli share their version: written twice, each within its own pin.
    expect(server.split("5:29.10.1").length - 1).toBe(2);
    expect(assignment("docker_key_fingerprint")).toBe(
      `docker_key_fingerprint=${fingerprint}`
    );
  });

  it("on a host with none, installs them from Docker's own source behind the key's fingerprint, and holds them", () => {
    const at = engineHost([]);
    const fresh = engine(at, "docker_engine", { KEY: fingerprint });
    expect(fresh.status).toBe(0);
    expect(readFileSync(at.keyring, "utf8")).toBe(`${fingerprint}\n`);
    expect(mode(at.keyring)).toBe("644");
    expect(readFileSync(at.sources, "utf8")).toBe(
      `Types: deb\nURIs: https://download.docker.com/linux/ubuntu\nSuites: noble\nComponents: stable\nArchitectures: amd64\nSigned-By: ${at.keyring}\n`
    );
    const install = `apt-get install -y -q --no-install-recommends ${pinned.join(" ")}`;
    expect(fresh.apt).toContain(install);
    expect(fresh.apt.at(-1)).toBe(`apt-mark hold ${names.join(" ")}`);
    // The key is fetched and checked before the source is used for anything.
    const order = [
      "curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o",
      install,
    ].map((step) => fresh.apt.findIndex((line) => line.startsWith(step)));
    expect(order[0]).toBeGreaterThanOrEqual(0);
    expect(order[0]).toBeLessThan(order[1] ?? -1);
    expect(fresh.holds).toEqual(names);
    expect(fresh.stdout).toContain(
      `Docker's engine installed from ${at.sources} at its pins, and held: ${names.join(" ")}`
    );
    // And a second run leaves it as it is.
    const again = engine(at, "docker_engine", { KEY: fingerprint });
    expect(again.status).toBe(0);
    expect(again.apt).toEqual(fresh.apt.concat("apt-mark showhold"));
  }, 30_000);

  it("refuses a key of another fingerprint, or one with a second key in it, and adds no key, source or package", () => {
    for (const key of [
      "0000000000000000000000000000000000000000",
      `${fingerprint} 1111111111111111111111111111111111111111`,
      "",
    ]) {
      const at = engineHost([]);
      const refused = engine(at, "docker_engine", { KEY: key });
      expect(refused.status).toBe(1);
      expect(refused.said).toMatch(
        key === ""
          ? /Docker's key did not download from https:\/\/download\.docker\.com\/linux\/ubuntu\/gpg: no Docker key, source or package was added \(only ca-certificates, curl and gnupg, where they were missing\)\./u
          : /, not 9DC858229FC7DD38854AE2D88D81803C0EBFCD88 alone: no Docker key, source or package was added \(only ca-certificates, curl and gnupg, where they were missing\)\./u
      );
      expect(existsSync(at.keyring)).toBe(false);
      expect(existsSync(at.sources)).toBe(false);
      expect(refused.apt.some((line) => line.includes("docker-ce="))).toBe(
        false
      );
      expect(refused.apt.some((line) => line.startsWith("apt-mark hold"))).toBe(
        false
      );
    }
  }, 30_000);

  it("leaves today's host alone: its pins held, its key and source checked and untouched, Ubuntu's two left in 'rc'", () => {
    const at = trusted(engineHost(today, names));
    const kept = engine(at, "docker_engine", { KEY: fingerprint });
    expect(kept.status).toBe(0);
    expect(kept.stdout).toBe(
      "Docker's engine is here at its pins and held: left as it is\n"
    );
    expect(kept.apt).toEqual(["apt-mark showhold"]);
    expect(readFileSync(at.keyring, "utf8")).toBe(`${fingerprint}\n`);
    expect(readFileSync(at.sources, "utf8")).toBe(sourceOf(at));
    expect(readFileSync(at.dpkg, "utf8")).toBe(
      today.map((line) => `${line}\n`).join("")
    );
  });

  it("holds again a pinned package whose hold was lifted, and nothing else", () => {
    const at = trusted(
      engineHost(
        today.map((line) =>
          line.replace(/^containerd\.io hi /u, "containerd.io ii ")
        ),
        names.filter((name) => name !== "containerd.io")
      )
    );
    const held = engine(at, "docker_engine");
    expect(held.status).toBe(0);
    expect(held.apt).toEqual([
      "apt-mark showhold",
      "apt-mark hold containerd.io",
    ]);
    expect(held.stdout).toContain("held again: containerd.io");
  });

  it("refuses, with nothing changed, a pinned package at another version, Ubuntu's docker.io, or another Ubuntu", () => {
    const moved = engineHost(
      today.map((line) =>
        line.startsWith("docker-ce ")
          ? "docker-ce hi 5:29.11.0-1~ubuntu.24.04~noble"
          : line
      ),
      names
    );
    const movedRun = engine(moved, "docker_engine", { KEY: fingerprint });
    expect(movedRun.status).toBe(1);
    expect(movedRun.said).toContain(
      "Docker's docker-ce is 5:29.11.0-1~ubuntu.24.04~noble here, not its pin 5:29.10.1-1~ubuntu.24.04~noble: runtime moves no pin, and nothing changed"
    );
    expect(movedRun.apt).toEqual([]);

    const ubuntu = engineHost([
      "docker.io ii 29.1.3-0ubuntu3~24.04.2",
      "containerd ii 2.2.1-0ubuntu1~24.04.4",
    ]);
    const ubuntuRun = engine(ubuntu, "docker_engine", { KEY: fingerprint });
    expect(ubuntuRun.status).toBe(1);
    expect(ubuntuRun.said).toContain(
      "Ubuntu's docker.io is installed here: Docker's packages replace it only by a hand step, never by this script. Nothing changed."
    );
    expect(ubuntuRun.apt).toEqual([]);

    const other = engineHost([]);
    writeFileSync(
      join(other.folder, "os-release"),
      "VERSION_CODENAME=plucky\n"
    );
    const otherRun = engine(other, "docker_engine", { KEY: fingerprint });
    expect(otherRun.status).toBe(1);
    expect(otherRun.said).toContain(
      "The pins are built for another Ubuntu than this host's (plucky): nothing changed."
    );
    expect(otherRun.apt).toEqual([]);
  }, 30_000);

  it("is what runtime and runner meet first, and runtime installs no Ubuntu Docker package", () => {
    const runtime = part("runtime");
    expect(runtime.indexOf("  docker_engine\n")).toBeGreaterThan(0);
    expect(runtime.indexOf("  docker_engine\n")).toBeLessThan(
      runtime.indexOf("command -v docker")
    );
    expect(runtime).not.toMatch(/docker-compose-v2|docker-buildx |docker\.io/u);
    const runner = part("runner");
    expect(runner.indexOf("  docker_engine\n")).toBeGreaterThan(0);
    expect(runner.indexOf("  docker_engine\n")).toBeLessThan(
      runner.indexOf('sh deploy/local-host/provision.sh "$link"')
    );
  });

  it("puts update-notifier-common, which marks a reboot a package asked for, among harden's packages", () => {
    expect(part("harden")).toContain(
      "apt-get install -y -q --no-install-recommends update-notifier-common psmisc >/dev/null"
    );
  });
});

describe("nothing in the kit removes or purges a package (HDK3)", () => {
  it("in the scripts' commands", () => {
    for (const file of [
      "deploy/au-host/server.sh",
      "deploy/au-host/host.sh",
      "deploy/au-host/preflight.sh",
      "scripts/deploy.sh",
    ]) {
      const commands = readFileSync(file, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "" && !line.startsWith("#"));
      expect({
        file,
        found: commands.filter((line) => removes.test(line)),
      }).toEqual({ file, found: [] });
    }
    // The pattern catches what it is for.
    for (const line of [
      "apt-get purge -y docker.io",
      "apt-get -y remove docker.io",
      "apt autoremove --purge",
      "dpkg -P containerd",
    ])
      expect(removes.test(line)).toBe(true);
    // A word in what the kit says is not a command.
    expect(
      removes.test(
        'say "docker.io: never purge it: docker.io\'s purge erases /var/lib/docker"'
      )
    ).toBe(false);
  });

  it("in what the engine's setup ran, on every host above", () => {
    for (const packages of [[], today]) {
      const at = engineHost(packages, packages.length > 0 ? names : []);
      if (packages.length > 0) trusted(at);
      const ran = engine(at, "docker_engine", { KEY: fingerprint });
      expect(ran.status).toBe(0);
      expect(ran.apt.filter((line) => removes.test(line))).toEqual([]);
    }
  }, 30_000);
});

describe("status says the engine and its pins (HDK7)", () => {
  it("on today's host: the versions, five of five held, the key, and Ubuntu's two never to purge", () => {
    const at = trusted(engineHost(today, names));
    const said = engine(at, "engine_status");
    expect(said.status).toBe(0);
    expect(said.stdout.split("\n")).toEqual([
      "engine: docker 29.10.1, containerd v2.4.2, runc 1.5.3, compose 5.8.1, buildx v0.39.1",
      "pins: 5 of 5 at their pins and held (docker_pins in server.sh)",
      `Docker's source: ${at.sources}, signed by ${at.keyring} (${fingerprint})`,
      "docker.io: removed, its files kept (rc); never purge it: docker.io's purge erases /var/lib/docker",
      "containerd: removed, its files kept (rc); never purge it: docker.io's purge erases /var/lib/docker",
      "",
    ]);
  }, 30_000);

  it("warns when Docker's source offers a newer build of a held package, and when a pin is off or not held", () => {
    const at = engineHost(
      today.map((line) =>
        line.replace(/^containerd\.io hi /u, "containerd.io ii ")
      ),
      names.filter((name) => name !== "containerd.io")
    );
    writeFileSync(at.keyring, "0000000000000000000000000000000000000000\n");
    const said = engine(at, "engine_status", {
      CANDIDATES:
        "docker-ce=5:29.11.0-1~ubuntu.24.04~noble docker-compose-plugin=5.7.0-1~ubuntu.24.04~noble",
    });
    expect(said.status).toBe(0);
    expect(said.stdout).toContain(
      "NEWER: Docker's source offers docker-ce 5:29.11.0-1~ubuntu.24.04~noble; 5:29.10.1-1~ubuntu.24.04~noble stays held here until the pins move"
    );
    // An older build on offer is no news.
    expect(said.stdout).not.toContain("docker-compose-plugin 5.7.0");
    expect(said.stdout).toContain(
      "WARNING: containerd.io is at its pin 2.4.2-4~ubuntu.24.04~noble but not held, so an upgrade may move it: server.sh runtime holds it again"
    );
    expect(said.stdout).toContain(
      "pins: 4 of 5 at their pins and held (docker_pins in server.sh)"
    );
    expect(said.stdout).toContain(
      `WARNING: ${at.keyring} holds 0000000000000000000000000000000000000000, not Docker's ${fingerprint}`
    );
  }, 30_000);

  it("is part of server.sh status", () => {
    expect(part("status")).toContain("\n  engine_status\n");
  });
});

describe("a host that already has the pins (the outside review's D4)", () => {
  it("still checks the key and the source, and refuses either changed with nothing changed", () => {
    const otherKey = trusted(engineHost(today, names));
    writeFileSync(
      otherKey.keyring,
      "0000000000000000000000000000000000000000\n"
    );
    const keyRun = engine(otherKey, "docker_engine");
    expect(keyRun.status).toBe(1);
    expect(keyRun.said).toContain(
      `Docker's engine is at its pins, but ${otherKey.keyring} holds 0000000000000000000000000000000000000000, not Docker's ${fingerprint} alone: nothing changed.`
    );
    expect(keyRun.apt).toEqual([]);

    const noSource = trusted(engineHost(today, names));
    rmSync(noSource.sources);
    const sourceRun = engine(noSource, "docker_engine");
    expect(sourceRun.status).toBe(1);
    expect(sourceRun.said).toContain(`${noSource.sources} is missing`);
    expect(sourceRun.apt).toEqual([]);

    const otherSource = trusted(engineHost(today, names));
    writeFileSync(
      otherSource.sources,
      sourceOf(otherSource).replace("download.docker.com", "mirror.example.com")
    );
    const otherRun = engine(otherSource, "docker_engine");
    expect(otherRun.status).toBe(1);
    expect(otherRun.said).toContain(
      `${otherSource.sources} is not the source this kit writes`
    );
  }, 30_000);

  it("refuses Ubuntu's runc beside the pins, and leaves Ubuntu's two in 'rc' alone", () => {
    const at = trusted(
      engineHost([...today, "runc ii 1.3.3-0ubuntu1~24.04.3"], names)
    );
    const refused = engine(at, "docker_engine");
    expect(refused.status).toBe(1);
    expect(refused.said).toContain(
      "Ubuntu's runc is installed here: Docker's packages replace it only by a hand step"
    );
    expect(refused.apt).toEqual([]);
  });

  it("does not count a pinned package that needs reinstalling as installed", () => {
    const at = trusted(
      engineHost(
        today.map((line) => line.replace(/^docker-ce hi /u, "docker-ce iiR ")),
        names
      )
    );
    const broken = engine(at, "docker_engine");
    expect(broken.status).toBe(1);
    expect(broken.said).toContain(
      "Docker's docker-ce is on this host but not whole (dpkg reads iiR): it is not counted as installed, and nothing changed."
    );
    expect(broken.apt).toEqual([]);
    // And status does not count it among the pins, and says what dpkg reads.
    const said = engine(at, "engine_status");
    expect(said.stdout).toContain("pins: 4 of 5 at their pins and held");
    expect(said.stdout).toContain(
      "WARNING: docker-ce is on this host but not whole (dpkg reads iiR), not its pin 5:29.10.1-1~ubuntu.24.04~noble"
    );
  }, 30_000);

  it("says a missing source in status, never that it is in use", () => {
    const at = trusted(engineHost(today, names));
    rmSync(at.sources);
    const said = engine(at, "engine_status");
    expect(said.stdout).toContain(`WARNING: ${at.sources} is missing`);
    expect(said.stdout).not.toContain("Docker's source: ");
  }, 30_000);

  it("reads daemon.json by what it says, so a file pretty-printed or in another order is the same", () => {
    const folder = mkdtempSync(join(scratch, "daemon-"));
    const file = join(folder, "daemon.json");
    const daemon = assignment("daemon_json");
    const differs = () =>
      run(
        "/usr/bin",
        [
          daemon,
          `daemon_file='${file}'`,
          part("daemon_json_differs"),
          "if daemon_json_differs; then echo differs; else echo same; fi",
        ].join("\n")
      ).stdout.trim();
    const text = /'([^']+)'/u.exec(daemon)?.[1] ?? "";
    expect(text).toContain('"live-restore": true, ');
    // The same settings, a key moved to the end and every item on a line of its own.
    const reordered = text
      .replace('"live-restore": true, ', "")
      .replace(/\}$/u, ', "live-restore": true}')
      .replaceAll(", ", ",\n  ");
    writeFileSync(file, `${reordered}\n`);
    expect(differs()).toBe("same");
    writeFileSync(file, text.replace('"json-file"', '"journald"'));
    expect(differs()).toBe("differs");
    writeFileSync(file, "not json");
    expect(differs()).toBe("differs");
    rmSync(file);
    expect(differs()).toBe("differs");
  });
});

/** Lines of a file the fakes write, or none. */
function logged(path: string) {
  return existsSync(path)
    ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean)
    : [];
}

describe("the weekly window waits for work in flight, and its hour (the outside review's D5)", () => {
  /** The guard on a host whose database says `counts` in turn (the last repeats), or fails. */
  const guarded = (counts: readonly string[] | "unreadable") => {
    const at = unitsHost();
    expect(units(at).status).toBe(0);
    const journal = join(at.folder, "journal");
    const asked = join(at.folder, "asked");
    const slept = join(at.folder, "slept");
    executable(join(at.bin, "pgrep"), "#!/bin/sh\nexit 1\n");
    executable(join(at.bin, "fuser"), "#!/bin/sh\nexit 1\n");
    executable(join(at.bin, "systemctl"), "#!/bin/sh\nexit 3\n");
    executable(
      join(at.bin, "logger"),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> "${journal}"\n`
    );
    executable(
      join(at.bin, "sleep"),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> "${slept}"\n`
    );
    executable(
      join(at.bin, "docker"),
      counts === "unreadable"
        ? `#!/bin/sh\nprintf '%s\\n' "$*" >> "${asked}"\nexit 1\n`
        : [
            "#!/bin/sh",
            `printf '%s\\n' "$*" >> "${asked}"`,
            `n=$(wc -l < "${asked}" | tr -d ' ')`,
            `set -- ${counts.join(" ")}`,
            'while [ "$n" -gt 1 ] && [ "$#" -gt 1 ]; do shift; n=$((n - 1)); done',
            'echo "$1"',
            "",
          ].join("\n")
    );
    const result = spawnSync("sh", [at.guard], {
      encoding: "utf8",
      env: { NODE_ENV: "test", PATH: `${at.bin}:/usr/bin:/bin` },
    });
    return {
      status: result.status,
      journal: logged(journal),
      asked: logged(asked),
      slept: logged(slept),
    };
  };

  it("reboots at once when no turn or job is in flight, having asked the database", () => {
    const quiet = guarded(["0"]);
    expect(quiet.status).toBe(0);
    expect(quiet.slept).toEqual([]);
    expect(quiet.asked).toHaveLength(1);
    expect(quiet.asked[0]).toContain(
      "conversation_turns WHERE outcome IS NULL AND created_at > now() - interval '15 minutes'"
    );
    expect(quiet.asked[0]).toContain(
      "background_tasks WHERE status IN ('running', 'judging')"
    );
  }, 30_000);

  it("waits a minute at a time while a turn or a job is in flight, then reboots once none is", () => {
    const waited = guarded(["2", "1", "0"]);
    expect(waited.status).toBe(0);
    expect(waited.slept).toEqual(["60", "60"]);
    expect(waited.journal.at(-1)).toContain("weekly window: rebooting");
  }, 30_000);

  it("gives up after ten minutes, with no reboot this week, and counts a database it cannot read as busy", () => {
    const busy = guarded(["3"]);
    expect(busy.status).toBe(1);
    expect(busy.slept).toHaveLength(10);
    expect(busy.journal).toEqual([
      "-t ultra-reboot weekly window: no reboot this time: a person's turn or a job was still in flight after 10 minutes",
    ]);
    const unreadable = guarded("unreadable");
    expect(unreadable.status).toBe(1);
    expect(unreadable.slept).toHaveLength(10);
  }, 30_000);

  it("fits its wait inside the reboot's own start timeout", () => {
    const service = heredocs(part("units")).find((body) =>
      body.includes("ExecStart=/usr/bin/systemctl reboot")
    );
    // Ten minutes of waiting and the stack's 60 s stop, inside fifteen.
    expect(service).toContain("TimeoutStartSec=15min\n");
  });

  it("sees a one-off container started with its compose files named first", () => {
    const line =
      heredocs(part("units"))
        .find((body) => body.startsWith("#!/bin/sh\n"))
        ?.split("\n")
        .find((text) => text.includes("a one-off container")) ?? "";
    const pattern = new RegExp(
      /pgrep -f '([^']+)'/u.exec(line)?.[1] ?? "^$",
      "u"
    );
    for (const ps of [
      "/usr/libexec/docker/cli-plugins/docker-compose compose run --rm ctl doctor",
      "/usr/libexec/docker/cli-plugins/docker-compose compose -f compose.yaml -f deploy/au-host/compose.tunnel.yaml run --rm ctl beta list",
      "/usr/libexec/docker/cli-plugins/docker-compose compose --project-directory /opt/agent build",
    ])
      expect({ ps, seen: pattern.test(ps) }).toEqual({ ps, seen: true });
    expect(
      pattern.test(
        "/usr/libexec/docker/cli-plugins/docker-compose compose up -d --no-build"
      )
    ).toBe(false);
  });
});
