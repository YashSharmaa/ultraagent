/**
 * The ingress serves the Caddyfile of the release in place (decision OPH56). v0.33.22's release on
 * the single host ran its migrations and started its services, and the ingress was never
 * recreated: compose leaves a container alone when only the bytes of a file it mounts change, and
 * /opt/agent there is a link each release moves, so the ingress kept reading the release before's
 * Caddyfile and the doctor's reach check failed six times. These run scripts/deploy.sh and
 * server.sh's release with a stand-in `docker` that keeps what a running ingress holds: a release
 * whose Caddyfile differs recreates the ingress alone, one whose file is the same does not, a file
 * that does not validate stops the release before anything moves, and the way back puts the
 * release before's own Caddyfile back.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { processEnvironment } from "@shared/environment/process";

const deploySh = readFileSync("scripts/deploy.sh", "utf8");
const serverSh = readFileSync("deploy/au-host/server.sh", "utf8");
const shared = [
  "caddyfile_valid",
  "caddyfile_source",
  "ingress_drift",
  "ingress_on_release",
] as const;

const scratch = mkdtempSync(join(tmpdir(), "ingress-caddyfile-"));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** One function of a shell file, as the file defines it, with the comment above it. */
function part(text: string, name: string) {
  const start = text.indexOf(`\n${name}() {`);
  if (start === -1) throw new Error(`No ${name} in the file.`);
  const end = text.indexOf("\n}\n", start);
  return text.slice(start + 1, end + 2);
}

/**
 * A `docker` that writes down what it was told and keeps one running ingress in `state`: the id it
 * runs as (`id`), the file it mounts (`mounted`) and the bytes it holds (`held`). Compose's
 * configuration names `<cwd>/<CADDYFILE>` at the ingress's /etc/caddy/Caddyfile, between two
 * services that mount other files there; a recreate takes that file, unless FAKE_STUCK is set, and
 * names it with the link resolved where FAKE_RESOLVES is set, as a Docker that resolves a bind's
 * source when the container starts would.
 */
const fakeDocker = `#!/bin/sh
printf '%s\\n' "$*" >> "$DOCKER_LOG"
state=$FAKE_STATE
case "$*" in
  "compose config --help") printf '      --no-env-resolution       Do not resolve service env files\\n' ;;
  "compose config --no-interpolate --no-env-resolution ingress")
    [ -n "$FAKE_NO_SOURCE" ] && exit 0
    printf 'name: agent\\nservices:\\n  agent:\\n    volumes:\\n      - type: bind\\n        source: /elsewhere/agent\\n        target: /etc/caddy/Caddyfile\\n'
    printf '  ingress:\\n    image: caddy:2-alpine\\n    ports:\\n      - mode: ingress\\n        target: 80\\n        published: "80"\\n'
    printf '    volumes:\\n      - type: bind\\n        source: %s/%s\\n        target: /etc/caddy/Caddyfile\\n        read_only: true\\n        bind: {}\\n      - type: volume\\n        source: caddy-data\\n        target: /data\\n' "$PWD" "$CADDYFILE"
    printf '  web:\\n    volumes:\\n      - type: bind\\n        source: /elsewhere/web\\n        target: /etc/caddy/Caddyfile\\nvolumes:\\n  caddy-data: {}\\n'
    ;;
  "compose run --rm --no-deps -T --entrypoint caddy ingress validate --config /etc/caddy/Caddyfile --adapter caddyfile")
    if [ -n "$FAKE_INVALID" ]; then echo "Error: adapting config using caddyfile: unrecognized directive" >&2; exit 1; fi
    echo "Valid configuration"
    ;;
  "compose ps -q ingress") cat "$state/id" ;;
  "inspect --format "*) cat "$state/mounted" ;;
  "compose exec -T ingress cat /etc/caddy/Caddyfile") cat "$state/held" ;;
  "compose up -d --no-deps --force-recreate ingress")
    if [ -z "$FAKE_STUCK" ]; then
      cp "$PWD/$CADDYFILE" "$state/held"
      if [ -n "$FAKE_RESOLVES" ]; then
        printf '%s/%s\\n' "$(pwd -P)" "$CADDYFILE" > "$state/mounted"
      else
        printf '%s/%s\\n' "$PWD" "$CADDYFILE" > "$state/mounted"
      fi
      printf 'f00d\\n' > "$state/id"
    fi
    ;;
  *"--format"*) printf 'healthy\\n' ;;
esac
case "$*" in *"$DOCKER_FAILS_ON"*) [ -n "$DOCKER_FAILS_ON" ] && exit 1 ;; esac
exit 0
`;

/** A folder of stand-ins on PATH, in front of the system's own programs. */
function standIns(folder: string) {
  const bin = join(folder, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "docker"), fakeDocker);
  writeFileSync(join(bin, "sleep"), "#!/bin/sh\nexit 0\n");
  // BSD mv has no -T; server.sh's link swap needs only its effect here.
  writeFileSync(
    join(bin, "mv"),
    '#!/bin/sh\nif [ "$1" = -T ]; then shift; /bin/rm -f "$2"; exec /bin/mv "$1" "$2"; fi\nexec /bin/mv "$@"\n'
  );
  for (const name of ["docker", "sleep", "mv"])
    chmodSync(join(bin, name), 0o755);
  return bin;
}

/** The ingress as it runs before the step: its id, the file it mounts, and the bytes it holds. */
function runningIngress(
  state: string,
  ingress: { id: string; mounted: string; held: string }
) {
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "id"), ingress.id === "" ? "" : `${ingress.id}\n`);
  writeFileSync(join(state, "mounted"), `${ingress.mounted}\n`);
  writeFileSync(join(state, "held"), ingress.held);
}

const oldCaddyfile = "http://{$PUBLIC_HOST} {\n\treverse_proxy web:3000\n}\n";
const newCaddyfile =
  'http://{$PUBLIC_HOST} {\n\theader ?Cache-Control "no-transform"\n\treverse_proxy web:3000\n}\n';

describe("scripts/deploy.sh: the ingress on this release's Caddyfile", () => {
  /**
   * A checkout holding this release's Caddyfile, and an ingress already running. `throughLink` runs
   * it from a link to the checkout, as the tunnelled host's /opt/agent is; `ingress` then gets the
   * link's path and the checkout's own.
   */
  function release(
    ingress: (
      tree: string,
      physical: string
    ) => { id: string; mounted: string; held: string },
    env: Readonly<Record<string, string>> = {},
    throughLink = false
  ) {
    const folder = mkdtempSync(join(scratch, "deploy-"));
    const tree = join(folder, "tree");
    mkdirSync(join(tree, "scripts"), { recursive: true });
    mkdirSync(join(tree, "deploy"));
    cpSync("scripts/deploy.sh", join(tree, "scripts/deploy.sh"));
    writeFileSync(join(tree, "deploy/Caddyfile"), newCaddyfile);
    writeFileSync(join(tree, ".env"), "PUBLIC_HOST=agent.example\n");
    const state = join(folder, "state");
    const where = throughLink ? join(folder, "agent") : tree;
    if (throughLink) symlinkSync(tree, where);
    const pwdOf: Record<string, string> = {};
    if (throughLink) pwdOf.PWD = where;
    // The path as the script will see it, from a shell started in the tree (or the link).
    const [pwd = "", physical = ""] = spawnSync(
      "/bin/sh",
      ["-c", "pwd; pwd -P"],
      { cwd: where, encoding: "utf8", env: { ...pwdOf, NODE_ENV: "test" } }
    )
      .stdout.trim()
      .split("\n");
    runningIngress(state, ingress(pwd, physical));
    const log = join(folder, "docker.log");
    const result = spawnSync("/bin/sh", ["scripts/deploy.sh", "--prebuilt"], {
      cwd: where,
      encoding: "utf8",
      env: {
        ...pwdOf,
        NODE_ENV: "test",
        PATH: `${standIns(folder)}:/usr/bin:/bin`,
        DOCKER_LOG: log,
        FAKE_STATE: state,
        CADDYFILE: "deploy/Caddyfile",
        ...env,
      },
    });
    return {
      ...result,
      commands: existsSync(log)
        ? readFileSync(log, "utf8").trim().split("\n")
        : [],
      held: readFileSync(join(state, "held"), "utf8"),
      source: `${pwd}/deploy/Caddyfile`,
    };
  }
  const recreate = "compose up -d --no-deps --force-recreate ingress";
  const doctor =
    "compose run --rm ctl doctor --public-url https://agent.example";

  it("recreates the ingress alone when it holds another Caddyfile, waits for it, and only then asks from outside", () => {
    const run = release((tree) => ({
      id: "abc123",
      mounted: `${tree}/deploy/Caddyfile`,
      held: oldCaddyfile,
    }));
    expect({ status: run.status, stderr: run.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    expect(run.held).toBe(newCaddyfile);
    expect(run.stdout).toContain(
      `ingress: recreated on this release's Caddyfile (${run.source}) and healthy; before, it held another Caddyfile`
    );
    const order = [
      "compose run --rm --no-deps -T --entrypoint caddy ingress validate --config /etc/caddy/Caddyfile --adapter caddyfile",
      "compose up -d --wait postgres",
      "compose run --rm migrate",
      "compose up -d --remove-orphans ingress web agent scheduler browser",
      "compose ps --format {{.Health}} browser",
      "compose config --no-interpolate --no-env-resolution ingress",
      "compose exec -T ingress cat /etc/caddy/Caddyfile",
      recreate,
      "compose ps --format {{.Health}} ingress",
      doctor,
    ].map((command) => run.commands.indexOf(command));
    expect(order.every((at) => at > -1)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    // Only the ingress moves, once, and it is read again before the doctor.
    expect(
      run.commands.filter((command) => command.includes("--force-recreate"))
    ).toEqual([recreate]);
    expect(
      run.commands.lastIndexOf(
        "compose exec -T ingress cat /etc/caddy/Caddyfile"
      )
    ).toBeGreaterThan(run.commands.indexOf(recreate));
  });

  it("leaves the ingress running when it already holds this release's file", () => {
    const run = release((tree) => ({
      id: "abc123",
      mounted: `${tree}/deploy/Caddyfile`,
      held: newCaddyfile,
    }));
    expect(run.status).toBe(0);
    expect(run.commands).not.toContain(recreate);
    expect(run.stdout).toContain(
      `ingress: already on this release's Caddyfile (${run.source})`
    );
    expect(run.commands.at(-1)).toBe(doctor);
  });

  it("recreates it when it mounts another file, even one with the same bytes", () => {
    const run = release(() => ({
      id: "abc123",
      mounted: "/opt/agent-releases/before/deploy/Caddyfile",
      held: newCaddyfile,
    }));
    expect(run.status).toBe(0);
    expect(run.commands).toContain(recreate);
    expect(run.stdout).toContain(
      "before, it mounted /opt/agent-releases/before/deploy/Caddyfile there"
    );
  });

  it("leaves it running when Docker names this release's file with the link resolved", () => {
    const run = release(
      (_tree, physical) => ({
        id: "abc123",
        mounted: `${physical}/deploy/Caddyfile`,
        held: newCaddyfile,
      }),
      {},
      true
    );
    expect(run.source).toMatch(/\/agent\/deploy\/Caddyfile$/u);
    expect(run.status).toBe(0);
    expect(run.commands).not.toContain(recreate);
    expect(run.stdout).toContain(
      `ingress: already on this release's Caddyfile (${run.source})`
    );
  });

  it("recreates it once, and goes on, when Docker resolves the link to the release before's folder", () => {
    const run = release(
      () => ({
        id: "abc123",
        mounted: "/opt/agent-releases/before/deploy/Caddyfile",
        held: oldCaddyfile,
      }),
      { FAKE_RESOLVES: "1" },
      true
    );
    expect({ status: run.status, stderr: run.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    expect(run.held).toBe(newCaddyfile);
    expect(
      run.commands.filter((command) => command.includes("--force-recreate"))
    ).toEqual([recreate]);
    expect(run.stdout).toContain(
      `ingress: recreated on this release's Caddyfile (${run.source}) and healthy; before, it mounted /opt/agent-releases/before/deploy/Caddyfile there`
    );
    expect(run.commands.at(-1)).toBe(doctor);
  });

  it("starts it when none runs", () => {
    const run = release(() => ({ id: "", mounted: "", held: "" }));
    expect(run.status).toBe(0);
    expect(run.commands).toContain(recreate);
    expect(run.stdout).toContain("before, none was running");
  });

  it("stops before anything moves when this release's Caddyfile does not validate", () => {
    const run = release(
      (tree) => ({
        id: "abc123",
        mounted: `${tree}/deploy/Caddyfile`,
        held: oldCaddyfile,
      }),
      { FAKE_INVALID: "1" }
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("unrecognized directive");
    expect(run.stderr).toContain(
      "This release's Caddyfile does not validate in the ingress's own image"
    );
    expect(run.commands.at(-1)).toBe(
      "compose run --rm --no-deps -T --entrypoint caddy ingress validate --config /etc/caddy/Caddyfile --adapter caddyfile"
    );
    expect(
      run.commands.some((command) => command.startsWith("compose up"))
    ).toBe(false);
    expect(run.held).toBe(oldCaddyfile);
  });

  it("fails, and never asks from outside, when the recreated ingress still holds another file", () => {
    const run = release(
      (tree) => ({
        id: "abc123",
        mounted: `${tree}/deploy/Caddyfile`,
        held: oldCaddyfile,
      }),
      { FAKE_STUCK: "1" }
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      "The ingress was recreated and is still not on this release's Caddyfile: it held another Caddyfile."
    );
    expect(run.commands).not.toContain(doctor);
  });

  it("fails closed when compose's configuration names no file for the ingress's Caddyfile", () => {
    const run = release(
      (tree) => ({
        id: "abc123",
        mounted: `${tree}/deploy/Caddyfile`,
        held: newCaddyfile,
      }),
      { FAKE_NO_SOURCE: "1" }
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      "names no file for the ingress's /etc/caddy/Caddyfile"
    );
    expect(run.commands).not.toContain(recreate);
    expect(run.commands).not.toContain(doctor);
  });
});

describe("compose's own configuration, read for the ingress's Caddyfile", () => {
  /** caddyfile_source on what a `docker compose config` printed. */
  function sourceOf(printed: string) {
    const folder = mkdtempSync(join(scratch, "source-"));
    const bin = join(folder, "bin");
    mkdirSync(bin);
    writeFileSync(join(folder, "printed.yaml"), printed);
    writeFileSync(
      join(bin, "docker"),
      `#!/bin/sh\ncase "$*" in "compose config --help") exit 0 ;; "compose config --no-interpolate  ingress"|"compose config --no-interpolate ingress") cat "${join(folder, "printed.yaml")}" ;; *) exit 9 ;; esac\n`
    );
    chmodSync(join(bin, "docker"), 0o755);
    return spawnSync(
      "/bin/sh",
      ["-eu", "-c", `${part(deploySh, "caddyfile_source")}\ncaddyfile_source`],
      {
        encoding: "utf8",
        env: { NODE_ENV: "test", PATH: `${bin}:/usr/bin:/bin` },
      }
    ).stdout;
  }

  it("takes the ingress's own bind at /etc/caddy/Caddyfile, whatever order compose prints its keys in", () => {
    expect(
      sourceOf(
        "services:\n  ingress:\n    volumes:\n      - read_only: true\n        target: /etc/caddy/Caddyfile\n        source: /opt/agent/deploy/au-host/Caddyfile\n        type: bind\n"
      )
    ).toBe("/opt/agent/deploy/au-host/Caddyfile\n");
  });

  it("never takes another service's file, a port's target or a volume at another place", () => {
    expect(
      sourceOf(
        [
          "services:",
          "  edge:",
          "    volumes:",
          "      - type: bind",
          "        source: /edge/Caddyfile",
          "        target: /etc/caddy/Caddyfile",
          "  ingress:",
          "    ports:",
          "      - mode: ingress",
          "        target: 80",
          "    volumes:",
          "      - type: volume",
          "        source: caddy-config",
          "        target: /config",
          '      - type: bind\n        source: "/opt/agent/deploy/Caddyfile"\n        target: "/etc/caddy/Caddyfile"',
          "x-elsewhere:",
          "  source: /nowhere",
          "  target: /etc/caddy/Caddyfile",
          "",
        ].join("\n")
      )
    ).toBe("/opt/agent/deploy/Caddyfile\n");
  });

  it("asks without the env file's values when this compose can leave them out", () => {
    // tests/deploy/ingress-caddyfile.test.ts's stand-in above answers only the call with the flag.
    expect(part(deploySh, "caddyfile_source")).toContain(
      "docker compose config --no-interpolate $resolution ingress"
    );
    expect(part(deploySh, "caddyfile_source")).toContain(
      "grep -q -e --no-env-resolution"
    );
  });

  // Where this machine has Docker Compose, its own output on compose.yaml alone and with the
  // tunnelled host's override, read through a link as /opt/agent is.
  const compose = ["docker", "docker-compose"].find(
    (program) =>
      spawnSync(
        program,
        program === "docker" ? ["compose", "version"] : ["version"],
        { encoding: "utf8" }
      ).status === 0
  );
  it.skipIf(compose === undefined)(
    "names deploy/Caddyfile, or deploy/au-host/Caddyfile on the tunnelled host, under the link's own path",
    () => {
      const folder = mkdtempSync(join(scratch, "compose-"));
      const tree = join(folder, "release");
      mkdirSync(join(tree, "deploy/au-host"), { recursive: true });
      cpSync("compose.yaml", join(tree, "compose.yaml"));
      cpSync(
        "deploy/au-host/compose.tunnel.yaml",
        join(tree, "deploy/au-host/compose.tunnel.yaml")
      );
      cpSync("deploy/Caddyfile", join(tree, "deploy/Caddyfile"));
      cpSync(
        "deploy/au-host/Caddyfile",
        join(tree, "deploy/au-host/Caddyfile")
      );
      writeFileSync(
        join(tree, ".env"),
        "PUBLIC_HOST=agent.example\nPOSTGRES_PASSWORD=made-up\n"
      );
      const link = join(folder, "agent");
      symlinkSync(tree, link);
      const bin = join(folder, "bin");
      mkdirSync(bin);
      if (compose === "docker-compose") {
        writeFileSync(
          join(bin, "docker"),
          '#!/bin/sh\n[ "$1" = compose ] && shift && exec docker-compose "$@"\nexit 9\n'
        );
        chmodSync(join(bin, "docker"), 0o755);
      }
      const read = (files: string) =>
        spawnSync(
          "/bin/sh",
          [
            "-eu",
            "-c",
            `cd '${link}'\nexport COMPOSE_FILE='${files}'\n${part(deploySh, "caddyfile_source")}\ncaddyfile_source`,
          ],
          {
            encoding: "utf8",
            env: {
              NODE_ENV: "test",
              PATH: `${bin}:${processEnvironment().PATH ?? ""}`,
            },
          }
        );
      const plain = read("compose.yaml");
      expect(plain.stdout).toMatch(/\/agent\/deploy\/Caddyfile\n$/u);
      const tunnelled = read("compose.yaml:deploy/au-host/compose.tunnel.yaml");
      expect(tunnelled.stdout).toMatch(
        /\/agent\/deploy\/au-host\/Caddyfile\n$/u
      );
      expect(`${plain.stdout}${tunnelled.stdout}`).not.toContain("made-up");
    }
  );
});

describe("deploy/au-host/server.sh's way back", () => {
  it("has the four steps word for word as scripts/deploy.sh has them", () => {
    for (const name of shared) {
      expect({
        name,
        same: part(serverSh, name) === part(deploySh, name),
      }).toEqual({ name, same: true });
    }
  });

  const newCommit = "a".repeat(40);
  const oldCommit = "b".repeat(40);

  /**
   * server.sh's release, on folders of the test's own: this release's deploy.sh stands in for one
   * that may or may not have moved the ingress onto its file before it failed, and the release
   * before's for one from before OPH56, which never moves it.
   */
  function failedRelease(newMovedTheIngress: boolean) {
    const folder = mkdtempSync(join(scratch, "rollback-"));
    const releases = join(folder, "releases");
    const link = join(folder, "agent");
    const state = join(folder, "state");
    const ingress = join(folder, "ingress");
    const cloudflared = join(folder, "cloudflared");
    const envfile = join(folder, "agent.env");
    const log = join(folder, "docker.log");
    for (const [commit, caddyfile, outcome] of [
      [newCommit, newCaddyfile, "new"],
      [oldCommit, oldCaddyfile, "before"],
    ] as const) {
      const tree = join(releases, commit);
      mkdirSync(join(tree, "scripts"), { recursive: true });
      mkdirSync(join(tree, "deploy/au-host"), { recursive: true });
      mkdirSync(join(tree, "db/sealing"), { recursive: true });
      writeFileSync(join(tree, "db/sealing/cipher.ts"), "");
      writeFileSync(join(tree, ".release"), `${commit}\n`);
      writeFileSync(join(tree, "deploy/au-host/Caddyfile"), caddyfile);
      const moves =
        outcome === "new" && newMovedTheIngress
          ? `cp deploy/au-host/Caddyfile "$FAKE_STATE/held"\n`
          : "";
      writeFileSync(
        join(tree, "scripts/deploy.sh"),
        `#!/bin/sh\necho "deploy.sh of the ${outcome} release $*" >> "$DOCKER_LOG"\n${moves}exit ${outcome === "new" ? "1" : "0"}\n`
      );
      chmodSync(join(tree, "scripts/deploy.sh"), 0o755);
    }
    symlinkSync(join(releases, oldCommit), link);
    mkdirSync(state);
    mkdirSync(cloudflared);
    writeFileSync(join(cloudflared, "config.yml"), "tunnel: t\n");
    writeFileSync(envfile, "PUBLIC_HOST=app.example\n");
    // The ingress the release before started: through the link, holding its file.
    runningIngress(ingress, {
      id: "abc123",
      mounted: `${link}/deploy/au-host/Caddyfile`,
      held: oldCaddyfile,
    });
    const variables = {
      envfile,
      releases,
      link,
      state,
      attempts: join(state, "releases"),
      cloudflared_dir: cloudflared,
      compose_files: "compose.yaml:deploy/au-host/compose.tunnel.yaml",
    };
    const result = spawnSync(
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
          "session_words_key() { :; }",
          "one_tunnel() { :; }",
          "anchor_store() { :; }",
          'alert() { say "ALERT: $*"; }',
          "unseal_for_rollback() { say unsealed; }",
          ...[
            "commit_arg",
            "short_of",
            "in_release",
            "env_value",
            "files_host_name",
            "reads_sealed_fields",
            ...shared,
            // A release's phases, its ledger and its outcome (tests/deploy/release-story.test.ts).
            "attempt_open",
            "ledger",
            "phase_begin",
            "phase_done",
            "stopping_block",
            "check_run",
            "unmoved",
            "mark_bad",
            "serves",
            "release_exit",
            "release",
          ].map((name) => part(serverSh, name)),
          `release ${newCommit}`,
        ].join("\n"),
      ],
      {
        encoding: "utf8",
        env: {
          NODE_ENV: "test",
          PATH: `${standIns(folder)}:/usr/bin:/bin`,
          DOCKER_LOG: log,
          FAKE_STATE: ingress,
          CADDYFILE: "deploy/au-host/Caddyfile",
        },
      }
    );
    return {
      ...result,
      commands: readFileSync(log, "utf8").trim().split("\n"),
      held: readFileSync(join(ingress, "held"), "utf8"),
    };
  }

  it("puts the release before's own Caddyfile back in the ingress before its deploy.sh asks from outside", () => {
    const run = failedRelease(true);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain(`rolled back: ${"b".repeat(12)} is running`);
    expect(run.stdout).toContain(
      "ingress: recreated on this release's Caddyfile ("
    );
    expect(run.held).toBe(oldCaddyfile);
    const order = [
      "deploy.sh of the new release --prebuilt",
      "compose run --rm --no-deps -T --entrypoint caddy ingress validate --config /etc/caddy/Caddyfile --adapter caddyfile",
      "compose up -d --no-deps --force-recreate ingress",
      "deploy.sh of the before release --prebuilt",
    ].map((command) => run.commands.indexOf(command));
    expect(order.every((at) => at > -1)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
  });

  it("leaves the ingress alone on the way back when it never left the release before's file", () => {
    const run = failedRelease(false);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain(`rolled back: ${"b".repeat(12)} is running`);
    expect(run.stdout).toContain(
      "ingress: already on this release's Caddyfile ("
    );
    expect(run.commands).not.toContain(
      "compose up -d --no-deps --force-recreate ingress"
    );
    expect(run.held).toBe(oldCaddyfile);
  });
});
