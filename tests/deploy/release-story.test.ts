/**
 * A release on the single host tells its own story (decisions RLG1 to RLG15), proved on folders of
 * the test's own with server.sh's own functions, the real scripts/deploy.sh for the release coming
 * in, and a `docker` that writes down what it was told:
 *
 * - a refusal at the check, before anything changed, says so, rolls nothing back, marks nothing, and
 *   once the settings are put right the same release simply runs (7 December 2026: the check met a
 *   market's data policy after a ten-minute build, "rolled back" what it never stopped, said
 *   "ROLLBACK ALSO FAILED" over a release that served throughout, and marked the commit bad);
 * - only that refusal is said as nothing changed: a failed backup says what it is;
 * - a failure inside deploy.sh, from its first phase on (its postgres phase runs compose from the
 *   new tree, and its migrations may run), takes the way back a release took before RLG9: the
 *   commit marked with its phase, the sealed fields first, the release before's own deploy.sh;
 * - a failure after the switch marks the commit with its phase and its ledger, rolls back, and a
 *   later attempt prints the mark and the verb that clears it, which clears it;
 * - a roll-back that leaves nothing serving says so and shows what runs, and one whose own deploy.sh
 *   stops while the release before serves says that instead;
 * - each attempt's ledger on the server: its phases with exit codes, root's alone, twenty kept;
 * - a release that loses its terminal runs to its end, its outcome in its ledger, its lock gone
 *   (RLG10);
 * - the check alone and a release's check each keep an override file of their own (RLG11);
 * - the server keeps a ledger, not a transcript (RLG15): every command printing a planted value on
 *   both streams, in a release that runs and in a stop or failure at each phase, the value is on the
 *   terminal and in no file the server keeps, and each line of the ledger is one of the kit's own;
 * - a release stopped in its place phase before the link moves says what one_tunnel did, and names
 *   agent:local the running release's image again (RLG13); the check alone says when the commit's
 *   compose files are not the ones it runs with (RLG14);
 * - the operators' alert, with what stopped it; the laptop's verbs, and host.sh check's words.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import type { ControlPlane } from "@core/control-plane/types";
import { regionItems } from "../../scripts/ctl/observability-checks";
import { ledgerLines, preflightLines } from "../../scripts/ctl/preflight";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const server = readFileSync("deploy/au-host/server.sh", "utf8");

/** One function of server.sh, as the file defines it. */
function part(name: string) {
  const start = server.indexOf(`\n${name}() {`);
  if (start === -1) throw new Error(`server.sh defines no ${name}.`);
  const end = server.indexOf("\n}\n", start);
  return server.slice(start + 1, end + 2);
}

const scratch = mkdtempSync(join(tmpdir(), "release-story-"));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const newCommit = "a".repeat(40);
const oldCommit = "b".repeat(40);
const newShort = newCommit.slice(0, 12);
const oldShort = oldCommit.slice(0, 12);

/**
 * What the check printed that evening, made by the check's own code: the file's plane with et at
 * internal, as the database row put it, and the cell's backups in India, on a host no metadata
 * service places.
 */
let tonight = "";
/** What the doctor's `--ledger` printed on its standard output that evening: what stops it alone. */
let tonightBlock = "";
beforeAll(async () => {
  const et = controlPlane.markets.et;
  if (!et) throw new Error("the plane has no et market");
  const plane = {
    ...controlPlane,
    cell: {
      ...controlPlane.cell,
      backups: [{ id: "backup-machine", atRest: "country:IN" }],
    },
    markets: { ...controlPlane.markets, et: { ...et, status: "internal" } },
  } satisfies ControlPlane;
  const items = await regionItems({
    plane,
    fetch: () => Promise.reject(new Error("no metadata service")),
    now: Date.parse("2026-12-07T12:00:00Z"),
    backups: plane.cell.backups,
  });
  tonight = `${preflightLines(items).join("\n")}\n`;
  tonightBlock = `${ledgerLines(items).join("\n")}\n`;
});

/**
 * A `docker` for a host whose release before runs: it writes down what it is told; the check alone
 * (`--before-migrate --ledger`) prints CHECK_SAYS, the report, on standard error and CHECK_BLOCK,
 * what stops it, on standard output, as the doctor's `--ledger` does, and ends CHECK_EXIT; deploy.sh's
 * own preflight does the same with PREFLIGHT_SAYS and PREFLIGHT_BLOCK, and fails when
 * DOCKER_FAILS_ON names it; a service is healthy unless UNHEALTHY is set; and web and agent run
 * SERVING (`<image id> <state> <health>`), each image's id its tag's. Where PLANTED is set, every
 * command prints it on standard error, and on standard output too wherever its caller does not read
 * that as a value (an inspect, a ps, a config, a file it reads back): before and after the check's
 * block on its standard output, as anything printed beside the doctor's own would be (RLG15).
 */
const fakeDocker = `#!/bin/sh
printf '%s\\n' "$*" >> "$DOCKER_LOG"
all="$*"
if [ -n "$PLANTED" ]; then
  printf '%s\\n' "$PLANTED" >&2
  case "$*" in
    *inspect* | "compose ps"* | "compose config"* | "compose exec"*) ;;
    *) printf '%s\\n' "$PLANTED" ;;
  esac
fi
# DOCKER_WAITS_ON: that one command waits until the file DOCKER_GO exists (a release held mid-run).
if [ -n "$DOCKER_WAITS_ON" ] && [ "$*" = "$DOCKER_WAITS_ON" ]; then
  n=0
  until [ -e "$DOCKER_GO" ] || [ "$n" -ge 600 ]; do /bin/sleep 0.05; n=$((n + 1)); done
fi
case "$*" in
  *"preflight node_modules/.bin/tsx scripts/ctl.ts doctor --production --before-migrate --ledger")
    file=\${COMPOSE_FILE##*:}
    sed -n 's/^ *image: /checked with image: /p' "$file" >> "$DOCKER_LOG"
    printf 'checked in: %s\\n' "$PWD" >> "$DOCKER_LOG"
    # CHECK_BARRIER: two checks at once each wait for the other, then say whether the file their
    # image came from is still theirs.
    if [ -n "$CHECK_BARRIER" ]; then
      before=$(cat "$file")
      : > "$CHECK_BARRIER/$$"
      n=0
      until [ "$(ls "$CHECK_BARRIER" | wc -l)" -ge 2 ] || [ "$n" -ge 400 ]; do /bin/sleep 0.05; n=$((n + 1)); done
      /bin/sleep 0.3
      if [ "$(cat "$file" 2>/dev/null)" = "$before" ]; then
        printf 'kept its own file %s: %s\\n' "$file" "$(sed -n 's/^ *image: //p' "$file")" >> "$DOCKER_LOG"
      else
        printf 'its file changed under it: %s\\n' "$file" >> "$DOCKER_LOG"
      fi
    fi
    [ -n "$CHECK_SAYS" ] && cat "$CHECK_SAYS" >&2
    [ -n "$CHECK_BLOCK" ] && cat "$CHECK_BLOCK"
    [ -n "$PLANTED" ] && printf '%s\\n' "$PLANTED"
    exit "\${CHECK_EXIT:-0}"
    ;;
  "compose run --rm -T preflight node_modules/.bin/tsx scripts/ctl.ts doctor --production --ledger")
    [ -n "$PREFLIGHT_SAYS" ] && cat "$PREFLIGHT_SAYS" >&2
    [ -n "$PREFLIGHT_BLOCK" ] && cat "$PREFLIGHT_BLOCK"
    [ -n "$PLANTED" ] && printf '%s\\n' "$PLANTED"
    ;;
  "image inspect --format {{.Id}} agent:"*) printf 'sha256:%s\\n' "\${all##*agent:}" ;;
  "compose ps -q web" | "compose ps -q agent") [ -n "$SERVING" ] && printf 'c-%s\\n' "\${all##* }" ;;
  "inspect --format {{.Image}}"*) printf '%s\\n' "$SERVING" ;;
  "compose ps --format table"*) printf 'SERVICE   STATE     HEALTH\\nweb       exited\\nagent     exited\\n' ;;
  "compose config --no-interpolate ingress") printf 'services:\\n  ingress:\\n    volumes:\\n      - type: bind\\n        source: %s/deploy/Caddyfile\\n        target: /etc/caddy/Caddyfile\\n' "$PWD" ;;
  "compose ps -q ingress") printf 'abc123\\n' ;;
  "inspect --format "*) printf '%s/deploy/Caddyfile\\n' "$PWD" ;;
  "compose exec -T ingress cat /etc/caddy/Caddyfile") cat deploy/Caddyfile ;;
  *"--format {{.Health}}"*) if [ -n "$UNHEALTHY" ]; then printf 'starting\\n'; else printf 'healthy\\n'; fi ;;
esac
case "$*" in *"$DOCKER_FAILS_ON"*) [ -n "$DOCKER_FAILS_ON" ] && exit 1 ;; esac
exit 0
`;

/** A line of shell that prints PLANTED, where it is set, on standard output and on standard error. */
const plantedLine = `[ -z "$PLANTED" ] || { printf '%s\\n' "$PLANTED"; printf '%s\\n' "$PLANTED" >&2; }`;

interface Host {
  readonly folder: string;
  readonly releases: string;
  readonly link: string;
  readonly state: string;
  readonly log: string;
}

/** A host with the release before running and this release's tree and image already here. */
function host(): Host {
  const folder = mkdtempSync(join(scratch, "host-"));
  const releases = join(folder, "releases");
  const link = join(folder, "agent");
  const state = join(folder, "state");
  for (const commit of [newCommit, oldCommit]) {
    const tree = join(releases, commit);
    mkdirSync(join(tree, "scripts"), { recursive: true });
    mkdirSync(join(tree, "deploy/au-host"), { recursive: true });
    mkdirSync(join(tree, "db/sealing"), { recursive: true });
    writeFileSync(join(tree, "db/sealing/cipher.ts"), "");
    writeFileSync(join(tree, ".release"), `${commit}\n`);
    writeFileSync(join(tree, ".env"), "PUBLIC_HOST=app.example\n");
    writeFileSync(join(tree, "deploy/au-host/server.sh"), "# server.sh\n");
    cpSync("deploy/Caddyfile", join(tree, "deploy/Caddyfile"));
  }
  // This release's deploy.sh is the real one; the release before's says it ran, and how it ends.
  cpSync("scripts/deploy.sh", join(releases, newCommit, "scripts/deploy.sh"));
  writeFileSync(
    join(releases, oldCommit, "scripts/deploy.sh"),
    `#!/bin/sh\necho "deploy.sh of the release before $*" >> "$DOCKER_LOG"\n${plantedLine}\n[ -z "$STOPPING_SEEN" ] || cp "$STOPPING_FILE" "$STOPPING_SEEN"\nexit "\${OLD_DEPLOY_EXIT:-0}"\n`
  );
  chmodSync(join(releases, oldCommit, "scripts/deploy.sh"), 0o755);
  symlinkSync(join(releases, oldCommit), link);
  mkdirSync(state);
  mkdirSync(join(folder, "cloudflared"));
  writeFileSync(join(folder, "cloudflared/config.yml"), "tunnel: t\n");
  writeFileSync(join(folder, "agent.env"), "PUBLIC_HOST=app.example\n");
  const bin = join(folder, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "docker"), fakeDocker);
  writeFileSync(join(bin, "sleep"), `#!/bin/sh\n${plantedLine}\nexit 0\n`);
  // The journal's copy of an alert, which leaves this server's files the way the alert does.
  writeFileSync(
    join(bin, "logger"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "${join(folder, "journal")}"\n${plantedLine}\nexit 0\n`
  );
  // The backup unit before a release: it says it ran, and ends SYSTEMCTL_EXIT.
  // The host's own cloudflared.service runs where HOST_TUNNEL_ON names a file to mark it stopped,
  // its mask fails where MASK_FAILS is set (a unit in /etc/systemd/system), and its updater timer
  // stays on where TIMER_STAYS is set (one_tunnel's refusal).
  writeFileSync(
    join(bin, "systemctl"),
    [
      "#!/bin/sh",
      `printf 'systemctl %s\\n' "$*" >> "$DOCKER_LOG"`,
      plantedLine,
      'case "$*" in',
      '  "is-enabled cloudflared.service" | "is-active cloudflared.service") [ -n "$HOST_TUNNEL_ON" ] && [ ! -e "$HOST_TUNNEL_ON" ] && exit 0; exit 1 ;;',
      '  "disable --now cloudflared.service") [ -n "$HOST_TUNNEL_ON" ] && : > "$HOST_TUNNEL_ON"; exit 0 ;;',
      '  "mask cloudflared.service") [ -n "$MASK_FAILS" ] && exit 1; exit 0 ;;',
      '  "is-enabled cloudflared-update.timer") [ -n "$TIMER_STAYS" ] && exit 0; exit 1 ;;',
      "esac",
      'exit "${SYSTEMCTL_EXIT:-0}"',
      "",
    ].join("\n")
  );
  // BSD mv has no -T; server.sh's link swap needs only its effect here.
  writeFileSync(
    join(bin, "mv"),
    `#!/bin/sh\n${plantedLine}\nif [ "$1" = -T ]; then shift; /bin/rm -f "$2"; exec /bin/mv "$1" "$2"; fi\nexec /bin/mv "$@"\n`
  );
  for (const name of ["docker", "sleep", "logger", "systemctl", "mv"])
    chmodSync(join(bin, name), 0o755);
  return { folder, releases, link, state, log: join(folder, "docker.log") };
}

/**
 * server.sh's release on that host, its other parts stood in for where they reach a real one, and
 * the backup unit's file looked for in the host's own folder (`ultra-backup.service` there).
 */
function releaseRun(
  at: Host,
  args: readonly string[],
  env: Readonly<Record<string, string>>
) {
  const variables = {
    envfile: join(at.folder, "agent.env"),
    releases: at.releases,
    link: at.link,
    state: at.state,
    attempts: join(at.state, "releases"),
    cloudflared_dir: join(at.folder, "cloudflared"),
    compose_files: "compose.yaml:deploy/au-host/compose.tunnel.yaml",
  };
  const script = [
    ...Object.entries(variables).map(([name, value]) => `${name}='${value}'`),
    "say() { printf '%s\\n' \"$*\"; }",
    "fail() { printf '%s\\n' \"$*\" >&2; exit 1; }",
    // Each stand-in prints PLANTED where it is set, as every command here does (RLG15).
    'planted() { [ -z "${PLANTED:-}" ] || { printf \'%s\\n\' "$PLANTED"; printf \'%s\\n\' "$PLANTED" >&2; }; }',
    "session_words_key() { planted; }",
    'anchor_store() { planted; [ -z "${ANCHOR_FAILS:-}" ] || fail "The image\'s user is not a plain account (0:0): the checkpoint copies\' folder is not made for root."; }',
    'unseal_for_rollback() { say unsealed; planted; [ -z "${UNSEAL_FAILS:-}" ]; }',
    // The ingress on the way back has its own proof (tests/deploy/ingress-caddyfile.test.ts).
    "caddyfile_valid() { planted; }",
    'ingress_on_release() { planted; [ -z "${INGRESS_BACK_FAILS:-}" ]; }',
    ...[
      "commit_arg",
      "short_of",
      "in_release",
      "env_value",
      "files_host_name",
      "reads_sealed_fields",
      "one_tunnel",
      "alert",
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
    ].map((name) =>
      name === "release"
        ? part(name).replace(
            "/etc/systemd/system/ultra-backup.service",
            join(at.folder, "ultra-backup.service")
          )
        : part(name)
    ),
    `release ${newCommit} ${args.join(" ")}`,
  ].join("\n");
  return {
    args: ["-eu", "-c", script],
    env: {
      NODE_ENV: "test" as const,
      PATH: `${join(at.folder, "bin")}:/usr/bin:/bin`,
      DOCKER_LOG: at.log,
      ...env,
    },
  };
}

function release(
  at: Host,
  args: readonly string[] = [],
  env: Readonly<Record<string, string>> = {}
) {
  const run = releaseRun(at, args, env);
  return outcomeOf(
    at,
    spawnSync("sh", run.args, { encoding: "utf8", env: run.env })
  );
}

/** What a release left on its host, beside what it printed. */
function outcomeOf(
  at: Host,
  result: {
    readonly status: number | null;
    readonly stdout: string;
    readonly stderr: string;
  }
) {
  const attempts = join(at.state, "releases");
  const logs = existsSync(attempts) ? readdirSync(attempts).toSorted() : [];
  const newest = logs.at(-1);
  return {
    ...result,
    said: `${result.stdout}${result.stderr}`,
    commands: existsSync(at.log)
      ? readFileSync(at.log, "utf8").trim().split("\n")
      : [],
    running: readlinkSync(at.link),
    marked: existsSync(join(at.state, "bad-release"))
      ? readFileSync(join(at.state, "bad-release"), "utf8")
      : undefined,
    alerts: existsSync(join(at.state, "alerts"))
      ? readFileSync(join(at.state, "alerts"), "utf8")
      : "",
    logs,
    log:
      newest === undefined ? "" : readFileSync(join(attempts, newest), "utf8"),
    logMode:
      newest === undefined
        ? undefined
        : (statSync(join(attempts, newest)).mode & 0o777).toString(8),
    folderMode: existsSync(attempts)
      ? (statSync(attempts).mode & 0o777).toString(8)
      : undefined,
  };
}

/** A file holding what a check printed, for the `docker` to print. */
function said(at: Host, name: string, text: string) {
  const path = join(at.folder, name);
  writeFileSync(path, text);
  return path;
}

describe("a release refused at the check (RLG3)", () => {
  it("is checked from this release's own image and tree before the backup, and before anything moves", () => {
    const body = part("release");
    const order = [
      "phase_begin check",
      'check_run "$check_file" "agent:$short"',
      "phase_begin backup",
      "systemctl start ultra-backup.service",
      "phase_begin place",
      'ln -sfn "$tree" "$link.next"',
      "./scripts/deploy.sh --prebuilt",
    ].map((step) => body.indexOf(step));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(body).toContain('checked=$(cd "$tree" && check_run');
  });

  it("says nothing changed, names the market and the remedy, rolls nothing back and marks nothing", () => {
    const at = host();
    const run = release(at, [], {
      CHECK_SAYS: said(at, "check.txt", tonight),
      CHECK_BLOCK: said(at, "block.txt", tonightBlock),
      CHECK_EXIT: "1",
    });
    expect(run.status).toBe(1);
    expect(run.said).toContain(
      `== outcome: REFUSED BEFORE ANYTHING CHANGED: release ${oldShort} is still running and was not touched`
    );
    // What stopped it, at the end, as the check said it: the market, the decision, the remedy.
    const tail = run.stdout.slice(run.stdout.lastIndexOf("== outcome:"));
    expect(tail).toContain("What stopped it, as the check said:");
    expect(tail).toContain(
      '1. host, market et, decision RBB3: Backup target "backup-machine" keeps copies in country:IN'
    );
    expect(tail).toContain("pnpm ctl set markets.et.status waitlist");
    expect(tail).toContain("== this attempt's ledger on the server: ");
    // Nothing moved, nothing ran, nothing was marked or rolled back.
    expect(run.running).toBe(join(at.releases, oldCommit));
    expect(run.marked).toBeUndefined();
    expect(run.said).not.toContain("ROLLBACK");
    expect(run.said).not.toContain("did not come up");
    expect(run.commands.some((command) => command.includes("deploy.sh"))).toBe(
      false
    );
    expect(run.commands).not.toContain(`tag agent:${newShort} agent:local`);
    // agent:local names the running release's image, whatever `image --build` left it on.
    expect(run.commands).toContain(`tag agent:${oldShort} agent:local`);
    // The check ran from this release's own image, alone, in its own tree.
    expect(run.commands).toContain(
      "compose run --rm -T --no-deps preflight node_modules/.bin/tsx scripts/ctl.ts doctor --production --before-migrate --ledger"
    );
    expect(run.commands).toContain(`checked with image: agent:${newShort}`);
    expect(run.commands).toContain(
      `checked in: ${join(at.releases, newCommit)}`
    );
    // Nothing ran but the read-only check: past the image's presence, docker was asked for the
    // check alone, then to name agent:local the running release's image again; no backup unit.
    expect(run.commands).toEqual([
      `image inspect agent:${newShort}`,
      "compose run --rm -T --no-deps preflight node_modules/.bin/tsx scripts/ctl.ts doctor --production --before-migrate --ledger",
      `checked with image: agent:${newShort}`,
      `checked in: ${join(at.releases, newCommit)}`,
      `tag agent:${oldShort} agent:local`,
    ]);
  });

  it("is said as nothing changed only there: a failed backup before the release says what it is", () => {
    const at = host();
    writeFileSync(join(at.folder, "ultra-backup.service"), "");
    const run = release(at, [], { SYSTEMCTL_EXIT: "1" });
    expect(run.status).toBe(1);
    expect(run.commands).toContain("systemctl start ultra-backup.service");
    expect(run.said).not.toContain("REFUSED BEFORE ANYTHING CHANGED");
    expect(run.said).not.toContain("not touched");
    expect(run.said).toContain(
      `== outcome: STOPPED AT THE BACKUP: the backup before the release failed (journalctl -u ultra-backup says why), so nothing moved: release ${oldShort} runs as it did, and nothing of it was stopped.`
    );
    expect(run.running).toBe(join(at.releases, oldCommit));
    expect(run.marked).toBeUndefined();
    expect(run.commands.some((command) => command.includes("deploy.sh"))).toBe(
      false
    );
    expect(run.commands).toContain(`tag agent:${oldShort} agent:local`);
    expect(run.alerts).toContain(`Release ${newShort}: STOPPED AT THE BACKUP`);
  });

  it("reaches the operators by the alert, with what stopped it", () => {
    const at = host();
    const run = release(at, [], {
      CHECK_SAYS: said(at, "check.txt", tonight),
      CHECK_BLOCK: said(at, "block.txt", tonightBlock),
      CHECK_EXIT: "1",
    });
    const lines = run.alerts.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      `Release ${newShort}: REFUSED BEFORE ANYTHING CHANGED`
    );
    expect(lines[0]).toContain("market et, decision RBB3");
    expect(lines[0]).toContain("remedy:");
  });

  it("runs once the settings are put right, with nothing to clear first", () => {
    const at = host();
    expect(
      release(at, [], {
        CHECK_SAYS: said(at, "check.txt", tonight),
        CHECK_BLOCK: said(at, "block.txt", tonightBlock),
        CHECK_EXIT: "1",
      }).status
    ).toBe(1);
    const again = release(at);
    expect(again.status).toBe(0);
    expect(again.said).toContain(`release ${newShort} is running`);
    expect(again.said).toContain(
      `== outcome: RUNNING: release ${newShort} is running.`
    );
    expect(again.running).toBe(join(at.releases, newCommit));
  });

  it("goes on, and lets deploy.sh's check decide, when the check could not run before the migrations", () => {
    const at = host();
    const run = release(at, [], {
      CHECK_SAYS: said(at, "crash.txt", "Error: Cannot find module 'x'\n"),
      CHECK_EXIT: "1",
    });
    expect(run.status).toBe(0);
    expect(run.said).toContain(
      "The check could not run before the migrations (its own lines above), so it decides nothing"
    );
    expect(run.said).toContain("== phase check: end, exit 1");
  });
});

describe("a failure inside deploy.sh, from its first phase on, takes the way back a release always took (RLG9)", () => {
  /** The roll-back's own steps, each started and ended. */
  function rolledBack(run: ReturnType<typeof release>, where: Host) {
    for (const phase of [
      "rollback-place",
      "rollback-ingress",
      "rollback-deploy",
    ]) {
      expect(run.said).toContain(`== phase ${phase}: start`);
      expect(run.said).toContain(`== phase ${phase}: end, exit 0`);
    }
    expect(run.commands).toContain(
      "deploy.sh of the release before --prebuilt"
    );
    expect(run.commands.at(-1)).toBe(
      "deploy.sh of the release before --prebuilt"
    );
    expect(run.commands).toContain(`tag agent:${oldShort} agent:local`);
    expect(run.running).toBe(join(where.releases, oldCommit));
  }

  it("in its postgres phase, which compose ran from this release's files: the release before's deploy.sh runs again, the commit is marked, and nothing says untouched", () => {
    const where = host();
    const run = release(where, [], {
      DOCKER_FAILS_ON: "compose up -d --wait postgres",
    });
    expect(run.status).toBe(1);
    expect(run.commands).toContain("compose up -d --wait postgres");
    rolledBack(run, where);
    expect(run.marked?.split("\n")[0]).toBe(newCommit);
    expect(run.marked).toContain("phase: postgres, exit 1\n");
    expect(run.said).not.toContain("not touched");
    expect(run.said).not.toContain("REFUSED BEFORE");
    expect(run.said).toContain(
      `== outcome: ROLLED BACK: release ${newShort} did not come up (deploy.sh's phase postgres, exit 1; marked bad), and ${oldShort} is running. deploy.sh stopped before its switch, after compose's up for postgres from this release's own compose files, which recreates the database's container wherever this release changed its definition.`
    );
    expect(run.alerts).toContain(`Release ${newShort}: ROLLED BACK`);
  });

  it("in its preflight, after the migrations: the same way back, and the migrations said to stay applied", () => {
    const where = host();
    const run = release(where, [], {
      DOCKER_FAILS_ON: "doctor --production --ledger",
      PREFLIGHT_SAYS: said(where, "preflight.txt", tonight),
      PREFLIGHT_BLOCK: said(where, "preflight-block.txt", tonightBlock),
    });
    expect(run.status).toBe(1);
    rolledBack(run, where);
    expect(run.marked).toContain("phase: preflight, exit 1\n");
    expect(run.said).not.toContain("not touched");
    expect(run.said).toContain(
      "This release's migrations ran (deploy.sh's phase migrate ended 0) and stay applied: a roll-back undoes none."
    );
    // What the check after the migrations said stops it, at the end, in the ledger and the alert.
    const tail = run.stdout.slice(run.stdout.lastIndexOf("== outcome:"));
    expect(tail).toContain("market et, decision RBB3");
    expect(run.log).toContain(
      "What stopped it, as the check said:\nWhat stops this deployment (1):"
    );
    expect(run.alerts).toContain("market et, decision RBB3");
  });

  it("keeps every safety the way back had: the sealed fields first, and nothing started when they stay sealed", () => {
    const where = host();
    // The release before reads no sealed field, as one from before the data-at-rest release.
    rmSync(join(where.releases, oldCommit, "db/sealing/cipher.ts"));
    const run = release(where, [], {
      DOCKER_FAILS_ON: "compose up -d --wait postgres",
    });
    expect(run.said).toContain("== phase rollback-unseal: end, exit 0");
    expect(run.said.indexOf("unsealed")).toBeLessThan(
      run.said.indexOf("== phase rollback-place: start")
    );
    rolledBack(run, where);

    const held = host();
    rmSync(join(held.releases, oldCommit, "db/sealing/cipher.ts"));
    const stopped = release(held, [], {
      DOCKER_FAILS_ON: "compose up -d --wait postgres",
      UNSEAL_FAILS: "1",
    });
    expect(stopped.status).toBe(1);
    expect(stopped.said).toContain("== outcome: NOT ROLLED BACK:");
    expect(stopped.commands).not.toContain(
      "deploy.sh of the release before --prebuilt"
    );
    expect(stopped.marked).toContain("phase: postgres, exit 1\n");
    expect(stopped.alerts).toContain("was NOT started and nothing serves");
  });

  it("marks the commit and says so when no release ran before it", () => {
    const where = host();
    rmSync(where.link);
    const run = release(where, [], {
      DOCKER_FAILS_ON: "compose up -d --wait postgres",
    });
    expect(run.status).toBe(1);
    expect(run.marked).toContain("phase: postgres, exit 1\n");
    expect(run.said).toContain(
      `== outcome: DID NOT COME UP: release ${newShort} stopped in deploy.sh's phase postgres, exit 1, and no release ran before it to go back to (marked bad). deploy.sh stopped before its switch, after compose's up for postgres`
    );
  });
});

describe("a failure after deploy.sh's switch (RLG6)", () => {
  it("marks the commit with its phase and its ledger, rolls back, and says each step", () => {
    const at = host();
    const run = release(at, [], { UNHEALTHY: "1" });
    expect(run.status).toBe(1);
    expect(run.marked?.split("\n")[0]).toBe(newCommit);
    expect(run.marked).toMatch(/^when: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/mu);
    expect(run.marked).toContain("phase: health, exit 1\n");
    // Its ledger, and nothing a command printed (RLG15).
    expect(run.marked).toMatch(/^ledger: \S+\.log$/mu);
    expect(run.marked).not.toContain("web did not become healthy");
    expect(run.marked).toContain(
      "clear it once that is fixed: sh deploy/au-host/host.sh release --retry"
    );
    for (const phase of [
      "rollback-place",
      "rollback-ingress",
      "rollback-deploy",
    ]) {
      expect(run.said).toContain(`== phase ${phase}: start`);
      expect(run.said).toContain(`== phase ${phase}: end, exit 0`);
    }
    expect(run.said).toContain(`rolled back: ${oldShort} is running`);
    expect(run.said).toContain(
      `== outcome: ROLLED BACK: release ${newShort} did not come up (deploy.sh's phase health, exit 1; marked bad), and ${oldShort} is running.`
    );
    expect(run.running).toBe(join(at.releases, oldCommit));
    expect(run.alerts).toContain(`Release ${newShort}: ROLLED BACK`);
  });

  it("is refused on a later attempt with the mark and the verb that clears it, which clears it", () => {
    const at = host();
    const first = release(at, [], { UNHEALTHY: "1" });
    expect(first.status).toBe(1);
    const firstCount = first.commands.length;
    const later = release(at);
    expect(later.status).toBe(1);
    expect(later.said).toContain(
      "This commit was started before and failed to come up:"
    );
    expect(later.said).toContain("  phase: health, exit 1");
    expect(later.said).toContain(
      "Once what its phase says is fixed: sh deploy/au-host/host.sh release --retry"
    );
    // Nothing was tried: past the image's presence, docker was asked nothing.
    expect(later.commands.slice(firstCount)).toEqual([
      `image inspect agent:${newShort}`,
    ]);
    expect(later.running).toBe(join(at.releases, oldCommit));
    const retried = release(at, ["--retry"]);
    expect(retried.status).toBe(0);
    expect(retried.said).toContain(
      `--retry: the mark on ${newShort} goes, and it is tried again`
    );
    expect(retried.marked).toBeUndefined();
    expect(retried.running).toBe(join(at.releases, newCommit));
  });

  it("says plainly when the roll-back leaves nothing serving, and shows what runs", () => {
    const at = host();
    const run = release(at, [], { UNHEALTHY: "1", OLD_DEPLOY_EXIT: "1" });
    expect(run.status).toBe(1);
    expect(run.said).toContain("== outcome: ROLLBACK ALSO FAILED:");
    expect(run.said).toContain("SERVICE   STATE     HEALTH");
    expect(run.said).not.toContain("docker compose ps says what runs");
  });

  it("says the release before serves when it does, though its own deploy.sh stopped", () => {
    const at = host();
    const run = release(at, [], {
      UNHEALTHY: "1",
      OLD_DEPLOY_EXIT: "1",
      SERVING: `sha256:${oldShort} running healthy`,
    });
    expect(run.status).toBe(1);
    expect(run.said).toContain(
      `== outcome: ROLLED BACK, BUT ITS OWN DEPLOY STOPPED: release ${oldShort} serves (web and agent running and healthy on its image)`
    );
    expect(run.said).not.toContain("ROLLBACK ALSO FAILED");
  });
});

describe("each attempt's ledger on the server (RLG4, RLG15)", () => {
  it("holds every phase's start and end, with its exit code and seconds, root's alone", () => {
    const at = host();
    const run = release(at);
    expect(run.status).toBe(0);
    expect(run.logs).toHaveLength(1);
    expect(run.logs[0]).toMatch(
      new RegExp(`^\\d{8}T\\d{6}Z-${newShort}\\.log$`, "u")
    );
    expect(run.logMode).toBe("600");
    expect(run.folderMode).toBe("700");
    expect(run.log).toMatch(
      new RegExp(
        `^== release ${newShort} \\(${newCommit}\\), \\S+, run by nobody named; running before it: ${oldCommit}$`,
        "mu"
      )
    );
    for (const phase of ["check", "backup", "place", "deploy"]) {
      expect(run.log).toMatch(
        new RegExp(`^== phase ${phase}: start, \\d\\d:\\d\\d:\\d\\dZ$`, "mu")
      );
      expect(run.log).toMatch(
        new RegExp(`^== phase ${phase}: end, exit 0, \\d+s$`, "mu")
      );
    }
    // deploy.sh's own phases, inside the deploy phase, in its order.
    const inner = [
      "image",
      "caddyfile",
      "postgres",
      "migrate",
      "preflight",
      "switch",
      "health",
      "ingress",
      "reach",
    ].map((phase) => {
      expect(run.log).toMatch(
        new RegExp(`^-- phase ${phase}: end, exit 0, \\d+s$`, "mu")
      );
      return run.log.indexOf(`-- phase ${phase}: start`);
    });
    expect(inner).toEqual(inner.toSorted((a, b) => a - b));
    expect(run.log.trimEnd().split("\n").at(-1)).toMatch(
      /^== this attempt's ledger on the server: \S+\.log \(host\.sh release-log\)$/u
    );
    // The terminal was shown every line the ledger keeps, in its order (RLG15).
    const shown = run.stdout.split("\n");
    let from = 0;
    const unshown: string[] = [];
    for (const line of run.log.trimEnd().split("\n")) {
      const found = shown.indexOf(line, from);
      if (found === -1) unshown.push(line);
      else from = found + 1;
    }
    expect(unshown).toEqual([]);
  });

  it("names the phase it ended in, with its exit code", () => {
    const at = host();
    const run = release(at, [], { UNHEALTHY: "1" });
    expect(run.log).toMatch(/^-- phase health: end, exit 1, \d+s$/mu);
    expect(run.log).toMatch(/^== phase deploy: end, exit 1, \d+s$/mu);
    expect(run.log).toContain("== outcome: ROLLED BACK");
  });

  it("keeps the newest twenty", () => {
    const at = host();
    const attempts = join(at.state, "releases");
    mkdirSync(attempts, { mode: 0o700 });
    for (let day = 1; day <= 25; day += 1) {
      writeFileSync(
        join(
          attempts,
          `202611${String(day).padStart(2, "0")}T000000Z-${oldShort}.log`
        ),
        "== outcome: RUNNING\n"
      );
    }
    const run = release(at);
    expect(run.status).toBe(0);
    expect(run.logs).toHaveLength(20);
    expect(run.logs.at(-1)).toMatch(new RegExp(`-${newShort}\\.log$`, "u"));
    expect(run.logs[0]).toBe(`20261107T000000Z-${oldShort}.log`);
  });

  it("is read back by release-log: the outcomes, newest first, then one attempt whole", () => {
    const attempts = join(mkdtempSync(join(scratch, "log-")), "releases");
    mkdirSync(attempts);
    writeFileSync(
      join(attempts, `20261207T101500Z-${newShort}.log`),
      "== release one\n== outcome: REFUSED BEFORE ANYTHING CHANGED: release b is still running\n"
    );
    writeFileSync(
      join(attempts, `20261207T113000Z-${newShort}.log`),
      "== release two\n== outcome: RUNNING: release a is running.\n"
    );
    const run = spawnSync(
      "sh",
      [
        "-eu",
        "-c",
        [
          `attempts='${attempts}'`,
          "say() { printf '%s\\n' \"$*\"; }",
          "fail() { printf '%s\\n' \"$*\" >&2; exit 1; }",
          part("release_log"),
          "release_log 2",
        ].join("\n"),
      ],
      { encoding: "utf8" }
    );
    expect(run.status).toBe(0);
    expect(run.stdout.split("\n").slice(0, 3)).toEqual([
      "release attempts on this server, newest first:",
      `  1. 20261207T113000Z-${newShort}.log: RUNNING: release a is running.`,
      `  2. 20261207T101500Z-${newShort}.log: REFUSED BEFORE ANYTHING CHANGED: release b is still running`,
    ]);
    expect(run.stdout).toContain(
      `attempt 2, ${attempts}/20261207T101500Z-${newShort}.log:\n== release one\n`
    );
  });
});

/** A release started and left running, its exit awaited, its output read as it comes. */
function startRelease(at: Host, env: Readonly<Record<string, string>>) {
  const run = releaseRun(at, [], env);
  const child = spawn("sh", run.args, {
    env: run.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const ended = new Promise<{ code: number | null; signal: string | null }>(
    (resolve) => {
      child.on("exit", (code, signal) => {
        resolve({ code, signal });
      });
    }
  );
  return {
    child,
    ended,
    output: () => ({ stdout, stderr }),
  };
}

/** Until the docker log names that command, or 20 seconds. */
async function reached(at: Host, command: string) {
  await vi.waitFor(
    () => {
      expect(
        existsSync(at.log) &&
          readFileSync(at.log, "utf8").split("\n").includes(command)
      ).toBe(true);
    },
    { timeout: 20_000, interval: 50 }
  );
}

describe("a release that loses its terminal runs to its end (RLG10)", () => {
  const held = "compose run --rm migrate";

  it("when the laptop's end is closed mid-run: the release ends, its log has every phase and the outcome, and the lock is gone", async () => {
    const at = host();
    const go = join(at.folder, "go");
    const run = startRelease(at, { DOCKER_WAITS_ON: held, DOCKER_GO: go });
    await reached(at, held);
    // The ssh session goes: whatever reads the release's output is gone.
    run.child.stdout.destroy();
    run.child.stderr.destroy();
    writeFileSync(go, "");
    const { code, signal } = await run.ended;
    expect(signal).toBeNull();
    expect(code).toBe(0);
    const attempts = join(at.state, "releases");
    const [only] = readdirSync(attempts);
    const log = readFileSync(join(attempts, only ?? ""), "utf8");
    expect(log).toMatch(/^-- phase reach: end, exit 0, \d+s$/mu);
    expect(log).toContain(
      `== outcome: RUNNING: release ${newShort} is running.`
    );
    expect(log.trimEnd().split("\n").at(-1)).toMatch(
      /^== this attempt's ledger on the server: /u
    );
    expect(existsSync(join(at.state, "release.lock"))).toBe(false);
    expect(readlinkSync(at.link)).toBe(join(at.releases, newCommit));
  }, 30_000);

  it("when the session hangs up mid-run: the same", async () => {
    const at = host();
    const go = join(at.folder, "go");
    const run = startRelease(at, { DOCKER_WAITS_ON: held, DOCKER_GO: go });
    await reached(at, held);
    run.child.kill("SIGHUP");
    writeFileSync(go, "");
    const { code, signal } = await run.ended;
    expect(signal).toBeNull();
    expect(code).toBe(0);
    expect(run.output().stdout).toContain(
      `== outcome: RUNNING: release ${newShort} is running.`
    );
    expect(existsSync(join(at.state, "release.lock"))).toBe(false);
  }, 30_000);

  it("and while the terminal stays, it shows every line the ledger keeps, and each stream on its own", async () => {
    const at = host();
    const run = startRelease(at, { PLANTED: "planted on both" });
    const { code } = await run.ended;
    expect(code).toBe(0);
    const attempts = join(at.state, "releases");
    const [only] = readdirSync(attempts);
    const { stdout, stderr } = run.output();
    for (const line of readFileSync(join(attempts, only ?? ""), "utf8")
      .trimEnd()
      .split("\n"))
      expect(stdout).toContain(line);
    expect(stdout).toContain("planted on both");
    expect(stderr).toContain("planted on both");
  }, 30_000);
});

/** Every file a release left on its host's server side: the state folder, its ledgers among it. */
function keptFiles(at: Host) {
  const files: string[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files.push(path);
    }
  };
  walk(at.state);
  const journal = join(at.folder, "journal");
  if (existsSync(journal)) files.push(journal);
  return files;
}

/** The lines a ledger may hold, each composed by server.sh or deploy.sh from values they own. */
const ledgerGrammar = [
  /^== release [0-9a-f]{12} \([0-9a-f]{40}\), \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ, run by [A-Za-z0-9_.@ -]+; running before it: (?:[0-9a-f]{40}|nothing)$/u,
  /^== phase [a-z-]+: start, \d\d:\d\d:\d\dZ$/u,
  /^== phase [a-z-]+: end, exit \d+, \d+s$/u,
  /^-- phase [a-z-]+: start, \d\d:\d\d:\d\dZ$/u,
  /^-- phase [a-z-]+: end, exit \d+, \d+s$/u,
  /^== outcome: [A-Z]/u,
  /^What stopped it, as the check said:$/u,
  /^What stops this deployment \(\d+\):$/u,
  /^ {2}\d+\. /u,
  /^ {5}remedy: /u,
  /^== this attempt's ledger on the server: \S+\.log \(host\.sh release-log\)$/u,
];

describe("the server keeps a ledger, not a transcript (RLG15)", () => {
  /** What every command prints, on both streams: a key as compose quotes an env file's line. */
  const planted = "sk_live_PLANTED_7c1f0a2e9b";

  /** A host with a backup before the release and the cell's own in deploy.sh, as the server has. */
  function plantedHost() {
    const at = host();
    const tree = join(at.releases, newCommit);
    mkdirSync(join(tree, "deploy/cells"));
    writeFileSync(join(tree, "deploy/cells/au-1.conf"), "");
    writeFileSync(
      join(tree, ".env"),
      'PUBLIC_HOST=app.example\nCONTROL_PLANE_OVERRIDES={"cell":{"id":"au-1"}}\n'
    );
    writeFileSync(join(at.folder, "ultra-backup.service"), "");
    return at;
  }

  /** What every command printed reached the terminal, and nothing the server keeps. */
  function keptNone(at: Host, ended: ReturnType<typeof release>) {
    // On the terminal, as every release printed it before RLG4: both streams.
    expect(ended.stdout).toContain(planted);
    expect(ended.stderr).toContain(planted);
    // In nothing the server keeps: the ledgers, the mark, the alerts and the journal's copy.
    const files = keptFiles(at);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files)
      expect(readFileSync(file, "utf8")).not.toContain(planted);
    // Each ledger line is one of the kit's own; none is a command's.
    expect(
      ended.log
        .trimEnd()
        .split("\n")
        .filter((line) => !ledgerGrammar.some((own) => own.test(line)))
    ).toEqual([]);
  }

  const refusal = (at: Host) => ({
    CHECK_SAYS: said(at, "check.txt", tonight),
    CHECK_BLOCK: said(at, "block.txt", tonightBlock),
    CHECK_EXIT: "1",
  });
  const sealedBefore = (at: Host) => {
    rmSync(join(at.releases, oldCommit, "db/sealing/cipher.ts"));
  };

  /** Every way a release ends: running, and a stop or failure in each phase, its own and deploy.sh's. */
  const endings: readonly {
    readonly name: string;
    readonly env: (at: Host) => Readonly<Record<string, string>>;
    readonly prepare?: (at: Host) => void;
    readonly outcome: string;
  }[] = [
    { name: "running", env: () => ({}), outcome: "RUNNING" },
    {
      name: "check refuses",
      env: refusal,
      outcome: "REFUSED BEFORE ANYTHING CHANGED",
    },
    {
      name: "check cannot run",
      env: () => ({ CHECK_EXIT: "1" }),
      outcome: "RUNNING",
    },
    {
      name: "backup fails",
      env: () => ({ SYSTEMCTL_EXIT: "1" }),
      outcome: "STOPPED AT THE BACKUP",
    },
    {
      name: "place: one_tunnel refuses",
      env: (at) => ({
        HOST_TUNNEL_ON: join(at.folder, "tunnel-off"),
        TIMER_STAYS: "1",
      }),
      outcome: "STOPPED in phase place",
    },
    {
      name: "place: anchor_store refuses",
      env: () => ({ ANCHOR_FAILS: "1" }),
      outcome: "STOPPED in phase place",
    },
    ...[
      ["image", "image inspect agent:local"],
      ["caddyfile", "--entrypoint caddy ingress validate"],
      ["postgres", "compose up -d --wait postgres"],
      ["migrate", "compose run --rm migrate"],
      ["switch", "compose up -d --remove-orphans"],
      ["ingress", "compose ps -q ingress"],
      ["reach", "ctl doctor --public-url"],
    ].map(([phase = "", fails = ""]) => ({
      name: `deploy.sh's ${phase} fails`,
      env: () => ({ DOCKER_FAILS_ON: fails }),
      outcome: `ROLLED BACK: release ${newShort} did not come up (deploy.sh's phase ${phase},`,
    })),
    {
      name: "deploy.sh's preflight refuses",
      env: (at: Host) => ({
        DOCKER_FAILS_ON: "doctor --production --ledger",
        PREFLIGHT_SAYS: said(at, "preflight.txt", tonight),
        PREFLIGHT_BLOCK: said(at, "preflight-block.txt", tonightBlock),
      }),
      outcome: "ROLLED BACK: release",
    },
    {
      name: "deploy.sh's health fails",
      env: () => ({ UNHEALTHY: "1" }),
      outcome: "ROLLED BACK: release",
    },
    {
      name: "the roll-back's unseal fails",
      env: () => ({
        DOCKER_FAILS_ON: "compose up -d --wait postgres",
        UNSEAL_FAILS: "1",
      }),
      prepare: sealedBefore,
      outcome: "NOT ROLLED BACK",
    },
    {
      name: "the roll-back's ingress fails",
      env: () => ({ UNHEALTHY: "1", INGRESS_BACK_FAILS: "1" }),
      outcome: "ROLLED BACK: release",
    },
    {
      name: "the roll-back's own deploy.sh fails",
      env: () => ({ UNHEALTHY: "1", OLD_DEPLOY_EXIT: "1" }),
      outcome: "ROLLBACK ALSO FAILED",
    },
  ];

  it.each(endings)(
    "$name: what every command printed is on the terminal and in no file the server keeps, and the ledger holds only its own lines",
    ({ env, prepare, outcome }) => {
      const at = plantedHost();
      prepare?.(at);
      const ended = release(at, [], { PLANTED: planted, ...env(at) });
      keptNone(at, ended);
      expect(ended.said).toContain(`== outcome: ${outcome}`);
      expect(ended.log).toContain(`== outcome: ${outcome}`);
    }
  );

  it("a commit marked bad, refused on a later attempt: the same", () => {
    const at = plantedHost();
    expect(release(at, [], { PLANTED: planted, UNHEALTHY: "1" }).status).toBe(
      1
    );
    const later = release(at, [], { PLANTED: planted });
    expect(later.said).toContain(
      `== outcome: REFUSED: ${newShort} is marked bad`
    );
    keptNone(at, later);
  });

  it("deploy.sh's preflight writes the doctor's block alone to the server's file, while the release runs, never what else its standard output carried", () => {
    const at = plantedHost();
    const seen = join(at.folder, "stopping-seen");
    const ended = release(at, [], {
      PLANTED: planted,
      DOCKER_FAILS_ON: "doctor --production --ledger",
      PREFLIGHT_SAYS: said(at, "preflight.txt", tonight),
      PREFLIGHT_BLOCK: said(at, "preflight-block.txt", tonightBlock),
      STOPPING_FILE: join(at.state, "release.stopping"),
      STOPPING_SEEN: seen,
    });
    keptNone(at, ended);
    // Read by the release before's deploy.sh, before release_exit removes it.
    expect(readFileSync(seen, "utf8")).toBe(tonightBlock);
  });

  it("the ledger of the refusal of 7 December: its header, its phase, its outcome and what the check said, and no other line", () => {
    const at = host();
    const run = release(at, [], {
      CHECK_SAYS: said(at, "check.txt", tonight),
      CHECK_BLOCK: said(at, "block.txt", tonightBlock),
      CHECK_EXIT: "1",
    });
    const lines = run.log.trimEnd().split("\n");
    expect(lines[0]).toMatch(/^== release /u);
    expect(lines[1]).toMatch(/^== phase check: start, /u);
    expect(lines[2]).toMatch(/^== phase check: end, exit 1, \d+s$/u);
    expect(lines.slice(3)).toEqual([
      `== outcome: REFUSED BEFORE ANYTHING CHANGED: release ${oldShort} is still running and was not touched (the check, which runs before anything changes, refused it: what stops it follows).`,
      "What stopped it, as the check said:",
      ...tonightBlock.trimEnd().split("\n"),
      expect.stringMatching(/^== this attempt's ledger on the server: /u),
    ]);
  });
});

describe("a release stopped in its place phase, before the link moves (RLG13)", () => {
  it("when one_tunnel refuses: says it stopped the host's own connector, names agent:local the running release's again, and marks nothing", () => {
    const at = host();
    const run = release(at, [], {
      HOST_TUNNEL_ON: join(at.folder, "host-tunnel-stopped"),
      TIMER_STAYS: "1",
    });
    expect(run.status).toBe(1);
    expect(run.commands).toContain(
      "systemctl disable --now cloudflared.service"
    );
    expect(run.said).toContain(
      `== outcome: STOPPED in phase place, exit 1, by its own refusal (on the terminal), before the link moved: nothing of release ${oldShort} was stopped, and it still runs as it did, agent:local naming its image again. Before that, this phase stopped, disabled and masked the host's own cloudflared.service (`
    );
    expect(run.said).toContain(
      ` connector from before the stack's own tunnel, AH20); the stack, its own tunnel among it, was not touched, and that service is not started again here.`
    );
    expect(run.commands.at(-1)).toBe(`tag agent:${oldShort} agent:local`);
    expect(run.commands).not.toContain(`tag agent:${newShort} agent:local`);
    expect(run.commands.some((command) => command.includes("deploy.sh"))).toBe(
      false
    );
    expect(run.running).toBe(join(at.releases, oldCommit));
    expect(run.marked).toBeUndefined();
    expect(run.alerts).toContain(`Release ${newShort}: STOPPED in phase place`);
  });

  it("when the host's unit takes no mask (a unit in /etc/systemd/system), does not say it was masked", () => {
    const at = host();
    const run = release(at, [], {
      HOST_TUNNEL_ON: join(at.folder, "host-tunnel-stopped"),
      TIMER_STAYS: "1",
      MASK_FAILS: "1",
    });
    expect(run.status).toBe(1);
    expect(run.commands).toContain("systemctl mask cloudflared.service");
    expect(run.said).toContain(
      "Before that, this phase stopped and disabled the host's own cloudflared.service ("
    );
    expect(run.said).toContain(
      " connector from before the stack's own tunnel, AH20), and could not mask it (a unit in /etc/systemd/system takes no mask); the stack, its own tunnel among it, was not touched, and that service is not started again here."
    );
    expect(run.said).not.toContain("disabled and masked");
    expect(run.commands.at(-1)).toBe(`tag agent:${oldShort} agent:local`);
    expect(run.marked).toBeUndefined();
  });

  it("when anchor_store refuses: the same, and nothing said of a tunnel it did not touch", () => {
    const at = host();
    const run = release(at, [], { ANCHOR_FAILS: "1" });
    expect(run.status).toBe(1);
    expect(run.said).toContain(
      `== outcome: STOPPED in phase place, exit 1, by its own refusal (on the terminal), before the link moved: nothing of release ${oldShort} was stopped, and it still runs as it did, agent:local naming its image again.\n`
    );
    expect(run.said).not.toContain("cloudflared.service");
    expect(run.commands.at(-1)).toBe(`tag agent:${oldShort} agent:local`);
    expect(run.running).toBe(join(at.releases, oldCommit));
    expect(run.marked).toBeUndefined();
  });

  it("where the release folder in place names no commit, says so, not that no release ran here (RLG15's round)", () => {
    const at = host();
    rmSync(join(at.releases, oldCommit, ".release"));
    const run = release(at, [], { ANCHOR_FAILS: "1" });
    expect(run.status).toBe(1);
    expect(run.said).toContain(
      `== outcome: STOPPED in phase place, exit 1, by its own refusal (on the terminal), before the link moved: nothing of the release in place before it (${join(at.releases, oldCommit)}) was stopped, and it names no commit, so agent:local was not named back to its image.`
    );
    expect(run.said).not.toContain("no release ran here before it");
    expect(run.running).toBe(join(at.releases, oldCommit));
  });
});

describe("the check alone, before an image is built (RLG7)", () => {
  /** The commit's tree as `host.sh code` leaves it: source folders, and a node_modules to skip. */
  function unbuilt(at: Host) {
    mkdirSync(join(at.releases, newCommit, "config"));
    mkdirSync(join(at.releases, newCommit, "node_modules"));
    writeFileSync(join(at.releases, newCommit, "tsconfig.json"), "{}\n");
  }

  /** server.sh check on that host, as `sh -c` arguments and its environment. */
  function checkRun(at: Host, env: Readonly<Record<string, string>>) {
    return {
      args: [
        "-eu",
        "-c",
        [
          `releases='${at.releases}'`,
          `link='${at.link}'`,
          `state='${at.state}'`,
          "compose_files='compose.yaml:deploy/au-host/compose.tunnel.yaml'",
          "say() { printf '%s\\n' \"$*\"; }",
          "fail() { printf '%s\\n' \"$*\" >&2; exit 1; }",
          ...[
            "commit_arg",
            "short_of",
            "in_release",
            "image_of",
            "stopping_block",
            "check_run",
            "check",
          ].map((name) => part(name)),
          `check ${newCommit}`,
        ].join("\n"),
      ],
      env: {
        NODE_ENV: "test" as const,
        PATH: `${join(at.folder, "bin")}:/usr/bin:/bin`,
        DOCKER_LOG: at.log,
        ...env,
      },
    };
  }

  /** server.sh check on a host whose running release's image is here and the new tree is not built. */
  function check(env: Readonly<Record<string, string>>) {
    const at = host();
    unbuilt(at);
    const run = checkRun(at, env);
    const result = spawnSync("sh", run.args, {
      encoding: "utf8",
      env: run.env,
    });
    return {
      ...result,
      commands: readFileSync(at.log, "utf8").trim().split("\n"),
      tree: join(at.releases, newCommit),
      state: at.state,
    };
  }

  it("runs the running release's image with the commit's source mounted read-only, and no node_modules", () => {
    const run = check({});
    expect(run.status).toBe(0);
    const ran = run.commands.find((command) =>
      command.includes("--before-migrate")
    );
    expect(ran).toContain(`-v ${run.tree}/config:/app/config:ro`);
    expect(ran).toContain(`-v ${run.tree}/tsconfig.json:/app/tsconfig.json:ro`);
    expect(ran).not.toContain("node_modules:/app");
    expect(ran).toMatch(/^compose run --rm -T --no-deps /u);
    expect(run.stdout).toContain(
      `from the running release's image agent:${oldShort} with ${newShort}'s source mounted read-only`
    );
  });

  it("exits 1 on what stops the commit, and 3 when it could not run", () => {
    const folder = mkdtempSync(join(scratch, "said-"));
    writeFileSync(join(folder, "check.txt"), "");
    const refused = check({
      CHECK_SAYS: (() => {
        const path = join(folder, "tonight.txt");
        writeFileSync(path, tonight);
        return path;
      })(),
      CHECK_BLOCK: (() => {
        const path = join(folder, "block.txt");
        writeFileSync(path, tonightBlock);
        return path;
      })(),
      CHECK_EXIT: "1",
    });
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain(`The check refuses ${newShort}`);
    // It does not promise what a setting derive writes from the built image would change.
    expect(refused.stdout).toContain(
      "A release of it would stop at the same check, before anything changes, unless what clears it is a setting host.sh derive writes from the built image (derive.ts), which this check cannot see yet."
    );
    const crashed = check({
      CHECK_SAYS: join(folder, "check.txt"),
      CHECK_EXIT: "1",
    });
    expect(crashed.status).toBe(3);
    expect(crashed.stdout).toContain(`The check could not run for ${newShort}`);
    // Each run's own override file goes with it.
    for (const run of [refused, crashed])
      expect(
        readdirSync(run.state).filter((name) => name.startsWith("check"))
      ).toEqual([]);
  });

  it("says when the commit's compose files differ from the running release's, which it runs with (RLG14)", () => {
    const at = host();
    unbuilt(at);
    for (const commit of [newCommit, oldCommit]) {
      writeFileSync(
        join(at.releases, commit, "compose.yaml"),
        "services: {}\n"
      );
      writeFileSync(
        join(at.releases, commit, "deploy/au-host/compose.tunnel.yaml"),
        "services: {}\n"
      );
    }
    const line = `${newShort}'s compose files differ from the running release's`;
    const same = checkRun(at, {});
    expect(
      spawnSync("sh", same.args, { encoding: "utf8", env: same.env }).stdout
    ).not.toContain(line);
    writeFileSync(
      join(at.releases, newCommit, "compose.yaml"),
      "services:\n  preflight:\n    env_file: [.env.extra]\n"
    );
    const changed = checkRun(at, {});
    const run = spawnSync("sh", changed.args, {
      encoding: "utf8",
      env: changed.env,
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(
      `${line} (compose.yaml), and this check runs with the running release's, so it cannot see what that change makes of the preflight (its environment, its env file, its definition): the release's own check, from its own tree, runs with them before anything changes.`
    );
    // Read only: neither file changed.
    expect(
      readFileSync(join(at.releases, oldCommit, "compose.yaml"), "utf8")
    ).toBe("services: {}\n");
  });

  it("does not race a release's own check: each keeps a file of its own, and removes it", async () => {
    const at = host();
    unbuilt(at);
    const barrier = join(at.folder, "barrier");
    mkdirSync(barrier);
    const releasing = startRelease(at, { CHECK_BARRIER: barrier });
    const alone = checkRun(at, { CHECK_BARRIER: barrier });
    const checking = spawn("sh", alone.args, {
      env: alone.env,
      stdio: "ignore",
    });
    const [released, checked] = await Promise.all([
      releasing.ended,
      new Promise<number | null>((resolve) => {
        checking.on("exit", (code) => {
          resolve(code);
        });
      }),
    ]);
    expect(released.code).toBe(0);
    expect(checked).toBe(0);
    const lines = readFileSync(at.log, "utf8").split("\n");
    expect(lines.filter((line) => line.startsWith("its file changed"))).toEqual(
      []
    );
    const kept = lines.filter((line) => line.startsWith("kept its own file "));
    expect(kept).toHaveLength(2);
    // The release checked from its own image, the check alone from the running one's, each from a
    // file of its own under the state folder.
    expect(kept.some((line) => line.endsWith(`: agent:${newShort}`))).toBe(
      true
    );
    expect(kept.some((line) => line.endsWith(`: agent:${oldShort}`))).toBe(
      true
    );
    const files = kept.map((line) =>
      line.slice("kept its own file ".length, line.lastIndexOf(": "))
    );
    expect(new Set(files).size).toBe(2);
    for (const file of files) {
      expect(file.startsWith(`${at.state}/`)).toBe(true);
      expect(existsSync(file)).toBe(false);
    }
  }, 30_000);
});

describe("the laptop's verbs (RLG5)", () => {
  const key = join(scratch, "key");
  writeFileSync(key, "not a key\n");
  const dry = (...args: readonly string[]) =>
    spawnSync(
      "sh",
      ["deploy/au-host/host.sh", "--dry-run", "--allow-uncommitted", ...args],
      {
        encoding: "utf8",
        env: {
          NODE_ENV: "test",
          PATH: "/usr/bin:/bin",
          HOME: scratch,
          AU_HOST_SSH_HOST: "203.0.113.7",
          AU_HOST_SSH_PORT: "22",
          AU_HOST_SSH_KEY: key,
        },
      }
    );
  const head = spawnSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).stdout.trim();

  it("release passes --retry and who ran it to the server", () => {
    const run = dry("release", "--retry");
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(
      new RegExp(
        `^would run on root@203\\.0\\.113\\.7: sh /var/lib/ultra/server\\.sh release ${head} --retry --by [A-Za-z0-9_.-]+$`,
        "mu"
      )
    );
    expect(dry("release", "--force").status).toBe(1);
  });

  it("release-log reads the server's attempts, and check runs the check alone", () => {
    expect(dry("release-log", "3").stdout).toContain(
      "would run on root@203.0.113.7: sh /var/lib/ultra/server.sh release-log 3"
    );
    expect(dry("release-log", "x").status).toBe(1);
    expect(dry("check").stdout).toContain(
      `would run on root@203.0.113.7: sh /var/lib/ultra/server.sh check ${head}`
    );
  });

  it("check says what each of the server's answers means, and does not promise what derive would change", () => {
    // An ssh that reaches no host: it takes server.sh and answers the check with FAKE_CHECK_EXIT.
    const bin = mkdtempSync(join(scratch, "ssh-"));
    writeFileSync(
      join(bin, "ssh"),
      [
        "#!/bin/sh",
        "for last; do :; done",
        'case "$last" in',
        '  *"cat >/var/lib/ultra/server.sh"*) cat >/dev/null; exit 0 ;;',
        '  "sh /var/lib/ultra/server.sh check "*) echo "the server checked"; exit "${FAKE_CHECK_EXIT:-0}" ;;',
        "esac",
        "exit 99",
        "",
      ].join("\n")
    );
    chmodSync(join(bin, "ssh"), 0o755);
    const checked = (code: string) =>
      spawnSync(
        "sh",
        ["deploy/au-host/host.sh", "--allow-uncommitted", "check"],
        {
          encoding: "utf8",
          env: {
            NODE_ENV: "test",
            PATH: `${bin}:/usr/bin:/bin`,
            HOME: scratch,
            AU_HOST_SSH_HOST: "203.0.113.7",
            AU_HOST_SSH_PORT: "22",
            AU_HOST_SSH_KEY: key,
            FAKE_CHECK_EXIT: code,
          },
        }
      );
    const clear = checked("0");
    expect(clear.status).toBe(0);
    expect(clear.stdout).toContain("the server checked");
    expect(clear.stdout).toContain(
      "Next: sh deploy/au-host/host.sh image --build, then release."
    );
    const refused = checked("1");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(
      "Not worth a build yet: fix what stops it (above), then check again. A fix in deploy/au-host/derive.ts shows only after the build and host.sh derive, so then build, derive and release: its own check runs before anything changes."
    );
    const unrun = checked("3");
    expect(unrun.status).toBe(0);
    expect(unrun.stdout).toContain(
      "The check could not run before the build (above): the release's own check still runs before anything changes."
    );
    expect(checked("2").status).toBe(2);
  });
});
