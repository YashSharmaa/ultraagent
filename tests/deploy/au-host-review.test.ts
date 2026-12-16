/**
 * The single-host kit after the outside review of 7 December 2026, Part D (decisions ORD1 to
 * ORD7), proved on folders of the test's own with server.sh's own functions and a `docker`,
 * `systemctl`, `stat` and `curl` that write down what they were told, as
 * tests/deploy/host-engine.test.ts drives `units` and the engine:
 *
 * - `runner` takes provision.sh's runner half alone, never writes the app engine's daemon.json or
 *   restarts it, and makes nothing again when nothing it wires changed (D1);
 * - the one-off compose services keep no log on any host (D2);
 * - a restore keeps none of pg_restore's words, and the live database is restored only while
 *   stop-app holds the stack (D3, D6);
 * - the health timer brings the compute service back where the runner's profile is on, and
 *   deploy.sh's switch brings it with the agents (D5);
 * - a release folder left part way is removed alone, and never untags the running release's image
 *   (D6);
 * - what the server keeps is the kit's own lines alone: no webhook address in the alerts, which
 *   keep their newest 200 lines, no env layer or limits file, no build log (D7).
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const server = readFileSync("deploy/au-host/server.sh", "utf8");
const provision = readFileSync("deploy/local-host/provision.sh", "utf8");
const compose = readFileSync("compose.yaml", "utf8");
const tunnel = readFileSync("deploy/au-host/compose.tunnel.yaml", "utf8");
const deploy = readFileSync("scripts/deploy.sh", "utf8");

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

/** One service's block of a compose file, up to the next one at the same depth. */
function service(file: string, name: string) {
  const start = file.indexOf(`\n  ${name}:\n`);
  if (start === -1) throw new Error(`No service ${name}.`);
  const rest = file.slice(start + 1);
  const next = /\n {2}[a-z][a-z-]*:\n|\n[a-z]/u.exec(rest.slice(1));
  return next === null ? rest : rest.slice(0, next.index + 1);
}

const scratch = mkdtempSync(join(tmpdir(), "au-host-review-"));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function executable(path: string, text: string) {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** A script run with these fakes first on its PATH, on standard input `input`. */
function run(bin: string, script: string, input: Buffer | string = "") {
  const result = spawnSync("/bin/sh", ["-eu", "-c", script], {
    encoding: "utf8",
    env: { NODE_ENV: "test", PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin` },
    input,
  });
  return { ...result, said: `${result.stdout}${result.stderr}` };
}

const prelude = [
  "say() { printf '%s\\n' \"$*\"; }",
  "fail() { printf '%s\\n' \"$*\" >&2; exit 1; }",
];

/** Lines of a file the fakes write, or none. */
function lines(path: string) {
  return existsSync(path)
    ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean)
    : [];
}

interface Host {
  readonly folder: string;
  readonly link: string;
  readonly state: string;
  readonly envfile: string;
  readonly bin: string;
  readonly docker: string;
  readonly systemctl: string;
}

/** A host with a release in place, its state folder, its env file and fakes that log. */
function host(name: string, env: string, dockerCase = ""): Host {
  const folder = mkdtempSync(join(scratch, `${name}-`));
  const link = join(folder, "agent");
  const state = join(folder, "state");
  const bin = join(folder, "bin");
  for (const path of [link, state, bin, join(folder, "systemd")])
    mkdirSync(path, { recursive: true });
  const envfile = join(folder, "agent.env");
  writeFileSync(envfile, env);
  const docker = join(folder, "docker.log");
  const systemctl = join(folder, "systemctl.log");
  executable(
    join(bin, "docker"),
    [
      "#!/bin/sh",
      `printf '%s\\n' "$*" >> "${docker}"`,
      'case "$*" in',
      dockerCase,
      "  *' run '*alpine*) echo 4.4.0-gvisor ;;",
      "  *' info '*) echo 'default runtime runsc' ;;",
      '  *" image inspect "*) for last in "$@"; do :; done; echo "$last" ;;',
      "  *'{{.State.Health.Status}}'*) echo healthy ;;",
      "esac",
      "exit 0",
      "",
    ].join("\n")
  );
  executable(
    join(bin, "systemctl"),
    `#!/bin/sh\nprintf 'systemctl %s\\n' "$*" >> "${systemctl}"\n`
  );
  executable(join(bin, "stat"), "#!/bin/sh\necho 989\n");
  executable(join(bin, "logger"), "#!/bin/sh\nexit 0\n");
  return { folder, link, state, envfile, bin, docker, systemctl };
}

describe("runner restarts nothing that is already as it should be (D1)", () => {
  const imageId = "a".repeat(64);
  const wired = [
    "RUNNER_SOCKET_GID=989",
    "COMPUTE_POD_SECRET=made-here",
    "COMPUTE_POD_URL=http://compute:3300",
    "COMPOSE_PROFILES=runner",
    `COMPUTE_TEMPLATE=sha256:${imageId}`,
  ];
  /** `runner` on a host whose engine is as runtime left it, with a fake provision.sh. */
  const runner = (at: Host) => {
    const daemonFile = join(at.folder, "daemon.json");
    const daemon = assignment("daemon_json");
    writeFileSync(
      daemonFile,
      `${/'([^']+)'/u.exec(daemon)?.[1] ?? ""}\n`.replaceAll(", ", ",\n  ")
    );
    const provisioned = join(at.folder, "provision.log");
    mkdirSync(join(at.link, "deploy/local-host"), { recursive: true });
    writeFileSync(
      join(at.link, "deploy/local-host/provision.sh"),
      `printf '%s\\n' "$*" >> "${provisioned}"\n`
    );
    mkdirSync(join(at.state, "sandbox-image"), { recursive: true });
    writeFileSync(
      join(at.state, "sandbox-image/image.lock.json"),
      JSON.stringify({
        platforms: {
          "linux/amd64": { state: "built", imageId: `sha256:${imageId}` },
        },
      })
    );
    const script = [
      `link='${at.link}'`,
      `state='${at.state}'`,
      `envfile='${at.envfile}'`,
      `units_dir='${join(at.folder, "systemd")}'`,
      `daemon_file='${daemonFile}'`,
      daemon,
      "compose_files=compose.yaml:deploy/au-host/compose.tunnel.yaml",
      ...prelude,
      'docker_engine() { say "Docker\'s engine is here at its pins and held: left as it is"; }',
      part("in_release"),
      part("env_value"),
      part("set_env"),
      part("daemon_json_differs"),
      part("runner"),
      "runner",
    ].join("\n");
    const before = {
      docker: lines(at.docker).length,
      systemctl: lines(at.systemctl).length,
    };
    const result = run(at.bin, script);
    return {
      ...result,
      provisioned: lines(provisioned),
      docker: lines(at.docker).slice(before.docker),
      systemctl: lines(at.systemctl).slice(before.systemctl),
      daemon: readFileSync(daemonFile, "utf8"),
    };
  };

  it("on a host already wired, takes the runner's half alone and makes nothing again", () => {
    const at = host(
      "wired",
      `PUBLIC_HOST=au.example.com\n${wired.join("\n")}\n`
    );
    const first = runner(at);
    expect(first.said).not.toContain("not this host's own");
    expect(first.status).toBe(0);
    expect(first.provisioned).toEqual([`${at.link} runner`]);
    // The app's engine is never restarted, and its daemon.json, pretty-printed here, never written.
    expect(
      first.systemctl.filter((line) => /restart docker\b/u.test(line))
    ).toEqual([]);
    expect(first.daemon).toContain(",\n  ");
    // No container made again: the compute service only started where it is not running.
    expect(
      first.docker.filter((line) => line.includes("--force-recreate"))
    ).toEqual([]);
    expect(first.docker).toContain("compose up -d --no-deps compute");
    expect(
      first.docker.some((line) => /up .*\b(agent|scheduler)\b/u.test(line))
    ).toBe(false);
    expect(first.stdout).toContain(
      "nothing of the runner's settings changed: agent and scheduler left running"
    );
    // A second run writes no slice and reloads nothing.
    const again = runner(at);
    expect(again.status).toBe(0);
    expect(again.systemctl).toEqual([]);
    expect(readFileSync(at.envfile, "utf8")).toBe(
      `PUBLIC_HOST=au.example.com\n${wired.join("\n")}\n`
    );
  });

  it("makes the compute service, the agents and the scheduler again when what they read of the runner changed", () => {
    const at = host(
      "new-template",
      `PUBLIC_HOST=au.example.com\n${wired.filter((line) => !line.startsWith("COMPUTE_TEMPLATE=")).join("\n")}\n`
    );
    const changed = runner(at);
    expect(changed.status).toBe(0);
    expect(changed.docker).toContain(
      "compose up -d --no-deps --force-recreate compute"
    );
    expect(changed.docker).toContain(
      "compose up -d --no-deps --force-recreate agent scheduler"
    );
    expect(readFileSync(at.envfile, "utf8")).toContain(
      `COMPUTE_TEMPLATE=sha256:${imageId}\n`
    );
  });

  it("refuses, with nothing changed, an app engine whose daemon.json is not this host's own", () => {
    const at = host("journald", `${wired.join("\n")}\n`);
    const script = [
      `daemon_file='${join(at.folder, "daemon.json")}'`,
      assignment("daemon_json"),
      part("daemon_json_differs"),
    ].join("\n");
    writeFileSync(
      join(at.folder, "daemon.json"),
      '{"log-driver": "journald"}\n'
    );
    expect(
      run(at.bin, `${script}\ndaemon_json_differs && echo differs`).stdout
    ).toBe("differs\n");
    expect(part("runner")).toContain(
      "! daemon_json_differs || fail \"Docker's daemon.json is not this host's own: run host.sh runtime first. Nothing changed.\""
    );
  });

  it("provision.sh's runner half never touches the app's engine, and restarts the runner's only for what changed", () => {
    const appHalf = provision.slice(
      provision.indexOf('if [ "$half" = both ]; then'),
      provision.indexOf(
        "\nfi\n",
        provision.indexOf('if [ "$half" = both ]; then')
      )
    );
    for (const step of [
      "droplet_daemon=",
      "systemctl restart docker",
      "systemctl restart systemd-journald",
      "apt-get install -y -q docker.io",
    ])
      expect({ step, inAppHalf: appHalf.includes(step) }).toEqual({
        step,
        inAppHalf: true,
      });
    const outside = provision.replace(appHalf, "");
    expect(outside).toContain(
      '[ "$half" = runner ] || ip link show docker0 >/dev/null 2>&1 || systemctl restart docker'
    );
    expect(
      outside
        .split("\n")
        .filter((line) => line.includes("systemctl restart docker"))
    ).toEqual([
      '[ "$half" = runner ] || ip link show docker0 >/dev/null 2>&1 || systemctl restart docker',
    ]);
    expect(provision).toContain(
      'if [ "$runner_changed" = 1 ]; then\n\tsystemctl restart oi-compute-docker.service'
    );
    for (const file of [
      "/etc/oi-compute/daemon.json",
      "/etc/systemd/system/oi-compute-docker.service",
      '"/etc/systemd/system/$slice"',
    ])
      expect(provision).toContain(`put_runner_file ${file}`);
  });
});

describe("the one-off services keep no log on any host (D2)", () => {
  it("turns logging off for migrate, preflight and ctl in compose.yaml itself", () => {
    for (const name of ["migrate", "preflight", "ctl"])
      expect({
        name,
        logging: service(compose, name).includes("logging: { driver: none }"),
      }).toEqual({ name, logging: true });
  });
});

describe("a restore keeps nothing of pg_restore's words, and the live one waits for the hold (D3, D6)", () => {
  /** `restore <db>` whose pg_restore fails on a row, with a log an earlier restore kept. */
  const restore = (db: string, held: boolean) => {
    const at = host(
      `restore-${db}`,
      "PUBLIC_HOST=au.example.com\n",
      [
        "  *pg_restore*) cat >/dev/null; echo \"pg_restore: error: COPY failed for table messages: ERROR:  invalid input syntax, CONTEXT:  COPY messages, line 1: 'my words to my doctor'\" >&2; exit 1 ;;",
        "  *'ps --status running'*) exit 0 ;;",
      ].join("\n")
    );
    writeFileSync(join(at.state, "restore-agent.log"), "a row kept before\n");
    if (held) writeFileSync(join(at.state, "hold"), "");
    const script = [
      `link='${at.link}'`,
      `state='${at.state}'`,
      "compose_files=compose.yaml:deploy/au-host/compose.tunnel.yaml",
      ...prelude,
      'ops_grants() { say "the /ops roles\' grants applied in $1"; }',
      part("database_arg"),
      part("in_release"),
      part("restore"),
      `restore ${db}`,
    ].join("\n");
    return { at, result: run(at.bin, script, "the dump") };
  };

  it("counts the errors for the terminal, keeps no file of them, and removes one an earlier restore kept", () => {
    const { at, result } = restore("agent_drill", false);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "restored into agent_drill; pg_restore reported 1 errors and ended 1, above on this terminal and kept nowhere"
    );
    // The row reaches the operator's terminal alone.
    expect(result.stderr).toContain("my words to my doctor");
    expect(result.stdout).not.toContain("my words to my doctor");
    expect(
      readdirSync(at.state).filter((name) => name.startsWith("restore-"))
    ).toEqual([]);
  });

  it("refuses to restore the live database unless stop-app holds the stack, with nothing dropped", () => {
    const { at, result } = restore("agent", false);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "The stack is not held: run stop-app first. Nothing changed."
    );
    expect(
      lines(at.docker).some((line) => line.includes("DROP DATABASE"))
    ).toBe(false);
    const heldRun = restore("agent", true);
    expect(heldRun.result.status).toBe(0);
    expect(
      lines(heldRun.at.docker).some((line) =>
        line.includes("DROP DATABASE IF EXISTS agent")
      )
    ).toBe(true);
  });
});

describe("the compute service comes back (D5)", () => {
  /** `health` three times, with every service healthy but compute, which is stopped. */
  const health = (profiles: string) => {
    const at = host(
      `health-${profiles || "none"}`,
      `COMPOSE_PROFILES=${profiles}\n`,
      [
        "  *'ps --all'*compute) echo 'exited ' ;;",
        "  *'ps --all'*) echo 'running healthy' ;;",
      ].join("\n")
    );
    const script = [
      `link='${at.link}'`,
      `state='${at.state}'`,
      `envfile='${at.envfile}'`,
      "compose_files=compose.yaml:deploy/au-host/compose.tunnel.yaml",
      ...prelude,
      part("in_release"),
      part("env_value"),
      part("health"),
      "health; health; health",
    ].join("\n");
    const result = run(at.bin, script);
    return { result, docker: lines(at.docker) };
  };

  it("is started again by the health timer where the runner's profile is on", () => {
    const on = health("runner");
    expect(on.result.status).toBe(0);
    expect(on.docker).toContain("compose up -d compute");
    const off = health("");
    expect(off.result.status).toBe(0);
    expect(off.docker.some((line) => line.includes("compute"))).toBe(false);
  });

  it("comes up with the agents and the scheduler at deploy.sh's switch, as their dependency", () => {
    for (const name of ["agent", "scheduler"])
      expect({
        name,
        needs: service(tunnel, name).includes(
          "compute: { condition: service_started, required: false }"
        ),
      }).toEqual({ name, needs: true });
    const up = deploy
      .split("\n")
      .find((line) =>
        line.trim().startsWith("docker compose up -d --remove-orphans")
      );
    expect(up).toContain(" agent scheduler ");
    expect(up).not.toContain("--no-deps");
  });
});

/** A commit's name, 40 of one character. */
function commit(letter: string) {
  return letter.repeat(40);
}

describe("a release folder left part way never untags the running image (D6)", () => {
  it("removes the part-way folder alone, and keeps the running release's image", () => {
    const at = host("receive", "PUBLIC_HOST=au.example.com\n");
    const releases = join(at.folder, "releases");
    mkdirSync(releases);
    const running = commit("c");
    // Three older releases, the running one, and what a receive of it left part way, oldest first.
    const folders = [
      `${running}.partial`,
      commit("1"),
      commit("2"),
      commit("3"),
      running,
    ];
    folders.forEach((name, index) => {
      mkdirSync(join(releases, name));
      const when = new Date(Date.UTC(2020, 0, 1, index));
      utimesSync(join(releases, name), when, when);
    });
    symlinkSync(join(releases, running), at.link.replace(/agent$/u, "link"));
    const tar = spawnSync("tar", [
      "-c",
      "-f",
      "-",
      "-C",
      at.folder,
      "bin/stat",
    ]);
    const script = [
      `releases='${releases}'`,
      `link='${join(at.folder, "link")}'`,
      `envfile='${at.envfile}'`,
      ...prelude,
      part("commit_arg"),
      part("short_of"),
      part("receive"),
      `receive ${commit("d")}`,
    ].join("\n");
    const result = run(at.bin, script, tar.stdout);
    expect(result.said).toContain(
      `release ${commit("d").slice(0, 12)} received`
    );
    expect(result.status).toBe(0);
    const removed = lines(at.docker).filter((line) =>
      line.startsWith("image rm")
    );
    expect(removed).not.toContain(`image rm agent:${running.slice(0, 12)}`);
    // The newest three are kept: the new one, the running one and the one before it.
    expect(readdirSync(releases).toSorted()).toEqual(
      [commit("3"), running, commit("d")].toSorted()
    );
    expect(removed).toEqual([
      `image rm agent:${commit("2").slice(0, 12)}`,
      `image rm agent:${commit("1").slice(0, 12)}`,
    ]);
  });
});

describe("what the server keeps is the kit's own lines alone (D7)", () => {
  it("keeps no webhook address in the alerts, and only their newest 200 lines", () => {
    const at = host(
      "webhook",
      "TELEGRAM_BOT_TOKEN=made-up\n",
      "  *'ps --all'*) echo 'running healthy' ;;"
    );
    writeFileSync(
      join(at.state, "webhook-owned"),
      "https://au.example.com/webhooks/telegram\n"
    );
    executable(
      join(at.bin, "curl"),
      '#!/bin/sh\ncat >/dev/null\necho \'{"ok":true,"result":{"url":"https://elsewhere.example/hook?key=abc","pending_update_count":0}}\'\n'
    );
    const script = [
      `link='${at.link}'`,
      `state='${at.state}'`,
      `envfile='${at.envfile}'`,
      "compose_files=compose.yaml:deploy/au-host/compose.tunnel.yaml",
      ...prelude,
      part("in_release"),
      part("env_value"),
      part("webhook_json"),
      part("alert"),
      part("health"),
      "health",
    ].join("\n");
    const result = run(at.bin, script);
    expect(result.status).toBe(0);
    const alerts = readFileSync(join(at.state, "alerts"), "utf8");
    expect(alerts).toContain(
      "Telegram's webhook is not this host's (it points somewhere else)."
    );
    expect(alerts).not.toContain("elsewhere.example");
    // Two hundred lines at most: 240 alerts already kept, ten more through `alert` itself, and only
    // the newest 200 of the 250 stay, in order. The 240 are written here, since each `alert` forks
    // half a dozen processes and 250 of them ran past the test's 5 s on a loaded machine (a full
    // check's, never alone).
    writeFileSync(
      join(at.state, "alerts"),
      Array.from(
        { length: 240 },
        (_, index) => `2026-12-07T00:00:00Z line ${String(index)}\n`
      ).join("")
    );
    const many = run(
      at.bin,
      [
        `state='${at.state}'`,
        part("alert"),
        'i=240; while [ "$i" -lt 250 ]; do alert "line $i"; i=$((i + 1)); done',
      ].join("\n")
    );
    expect(many.status).toBe(0);
    const kept = lines(join(at.state, "alerts"));
    expect(kept).toHaveLength(200);
    expect(kept[0]).toMatch(/ line 50$/u);
    expect(kept.at(-1)).toMatch(/ line 249$/u);
    expect(kept.filter((line) => / line 24\d$/u.test(line))).toHaveLength(10);
  });

  it("writes no file of the env layer's values or of the limits, and no build log", () => {
    for (const path of [
      '"$state/env-layer.lines"',
      '>"$lines"',
      '"$envfile.incoming"',
      '>"$state/limits.env"',
      'log="$state/sandbox-image/build-',
      '>"$log"',
      '2>"$state/restore-',
    ])
      expect({ path, written: server.includes(path) }).toEqual({
        path,
        written: false,
      });
    // What earlier runs kept is removed by the next.
    expect(part("derive")).toContain('rm -f "$state/limits.env"');
    expect(part("sandbox_image")).toContain(
      'rm -f "$state"/sandbox-image/build-*.log'
    );
  });
});
