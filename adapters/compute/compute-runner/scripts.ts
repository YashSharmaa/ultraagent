/**
 * The few shell scripts the runner sends into a machine to run a command, read a file, remove one,
 * stop a process tree, run a detached job and check what it is running under. They follow eve's own
 * Docker binding (Apache-2.0), which `MachineSandbox` is written from (decision HX32): a command
 * records its shell's pid in a file so its whole tree can be killed, and a read that finds nothing
 * exits 43. Each is passed its values as arguments or single-quoted words, never spliced in raw.
 */
import { posix } from "node:path";

/** A word for a shell, single-quoted: `it's` becomes `'it'\''s'`. The form eve's binding uses. */
export function shellQuote(value: string) {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/** The exit code a read gives when there is no such path. */
export const missingExit = 43;

/** `cat` of a path, or exit 43 when there is nothing there. A folder fails on its own. */
export function readScript(path: string) {
  const quoted = shellQuote(path);
  return `if [ -e ${quoted} ]; then exec cat ${quoted}; else exit ${String(missingExit)}; fi`;
}

/** eve's own write: the folder made, then the file from stdin, as the machine's own user. */
export function writeScript(path: string) {
  return `mkdir -p ${shellQuote(posix.dirname(path))} && cat > ${shellQuote(path)}`;
}

/** A command under `bash -lc`, its shell's pid written first so a kill can find its tree. */
export function spawnScript(pidFile: string, command: string) {
  const pid = shellQuote(pidFile);
  return `echo "$$" > ${pid}; bash -lc ${shellQuote(command)}; status=$?; rm -f ${pid}; exit $status`;
}

/**
 * Kills the process a pid file names and everything under it, children first found by walking
 * `/proc` for their parent, all with SIGKILL. Run as `bash -c <this> eve-kill-tree <pid file>`:
 * the name is the one eve's binding gives its own, so a stand-in engine can tell it apart.
 */
export function killTreeScript() {
  return [
    `target="$(cat -- "$1" 2>/dev/null)" || exit 0`,
    `case "$target" in ''|*[!0-9]*) exit 0 ;; esac`,
    `declare -A parent_of`,
    `for stat in /proc/[0-9]*/stat; do`,
    `  line="$(cat "$stat" 2>/dev/null)" || continue`,
    `  pid="\${stat#/proc/}"; pid="\${pid%/stat}"`,
    `  rest="\${line##*) }"`,
    `  set -- $rest`,
    `  parent_of[$pid]="$2"`,
    `done`,
    `doomed=("$target")`,
    `i=0`,
    `while [ "$i" -lt "\${#doomed[@]}" ]; do`,
    `  for pid in "\${!parent_of[@]}"; do`,
    `    [ "\${parent_of[$pid]}" = "\${doomed[$i]}" ] && doomed+=("$pid")`,
    `  done`,
    `  i=$((i + 1))`,
    `done`,
    `kill -9 "\${doomed[@]}" 2>/dev/null`,
    `exit 0`,
  ].join("\n");
}
export const killTreeName = "eve-kill-tree";

/**
 * What the machine is running under, read from inside it before anything else runs there
 * (decision HX31). gVisor shows in the kernel's release or in its own boot lines; the network
 * namespace lists its interfaces; commands run as the image's own user, never root; and the image
 * has to give bash and a writable workspace, home and scratch. Run as `/bin/sh -c <this>`, so it
 * needs nothing but a POSIX shell.
 */
export function boundaryProbeScript() {
  return [
    `printf 'kernel=%s\\n' "$(uname -r 2>/dev/null)"`,
    `printf 'uid=%s\\n' "$(id -u 2>/dev/null)"`,
    `printf 'boot=%s\\n' "$(dmesg 2>/dev/null | head -n 2 | tr '\\n' ' ')"`,
    `printf 'net=%s\\n' "$(tail -n +3 /proc/net/dev 2>/dev/null | cut -d: -f1 | tr -d ' ' | tr '\\n' ' ')"`,
    `if command -v bash >/dev/null 2>&1; then echo bash=yes; else echo bash=no; fi`,
    `for d in /workspace /tmp "$HOME"; do [ -w "$d" ] || echo "unwritable=$d"; done`,
  ].join("\n");
}

export interface BoundaryReading {
  readonly gvisor: boolean;
  /** The user a command runs as. */
  readonly uid: string;
  /** Network interfaces other than loopback. Under `deny-all` there are none. */
  readonly interfaces: readonly string[];
  readonly bash: boolean;
  readonly unwritable: readonly string[];
}

/** The probe's answer read back. Anything it did not say counts against the machine. */
export function readBoundary(stdout: string): BoundaryReading {
  const lines = stdout.split("\n");
  const value = (key: string) =>
    lines.find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1) ??
    "";
  const kernel = value("kernel");
  const boot = value("boot");
  return {
    gvisor: /gvisor/iu.test(kernel) || /\bgVisor\b/u.test(boot),
    uid: value("uid"),
    interfaces: value("net")
      .split(" ")
      .map((name) => name.trim())
      .filter((name) => name !== "" && name !== "lo"),
    bash: value("bash") === "yes",
    unwritable: lines
      .filter((line) => line.startsWith("unwritable="))
      .map((line) => line.slice("unwritable=".length)),
  };
}

/**
 * The first process of every machine: it waits until the machine's deadline, then ends it (HX33).
 * In the code machine's image that is `sandbox-keepalive`, which as process 1 also reaps the orphans
 * a detached job leaves behind (HX50); an image without it gets a plain `sleep`, which reaps nothing.
 */
export function deadlineScript() {
  return [
    `left=$((COMPUTE_DEADLINE - $(date +%s)))`,
    `if [ "$left" -le 0 ]; then exit 0; fi`,
    `if [ -x /opt/sandbox/bin/sandbox-keepalive ]; then exec /opt/sandbox/bin/sandbox-keepalive "$left"; fi`,
    `exec sleep "$left"`,
  ].join("\n");
}

/**
 * Starts a detached job in its own process group, writing its output, then its exit code, into its
 * folder, or does nothing when that folder says it already started (a step run again). A watchdog
 * kills the group past its time. Run as `bash -c <this> compute-job-start <dir> <command> <seconds>`.
 */
export function jobStartScript() {
  return [
    `d="$1"; cmd="$2"; limit="$3"`,
    `if [ -e "$d/started" ]; then exit 0; fi`,
    `mkdir -p "$d" || exit 1`,
    `date +%s > "$d/started"`,
    `set -m`,
    `( bash -lc "$cmd" > "$d/stdout" 2> "$d/stderr" < /dev/null; echo "$?" > "$d/exit.part" && mv "$d/exit.part" "$d/exit"; date +%s > "$d/ended" ) > /dev/null 2>&1 < /dev/null &`,
    `group=$!`,
    `echo "$group" > "$d/pid"`,
    `( sleep "$limit"; if [ ! -e "$d/exit" ]; then kill -KILL -- "-$group" 2>/dev/null; echo timeout > "$d/killed"; date +%s > "$d/ended"; fi ) > /dev/null 2>&1 < /dev/null &`,
    `exit 0`,
  ].join("\n");
}
export const jobStartName = "compute-job-start";

/**
 * Where a job stands, as `key=value` lines, its tails in base64 so any bytes survive. Run as
 * `bash -c <this> compute-job-state <dir>`. Exits 44 when the folder is not there.
 */
export function jobStateScript() {
  return [
    `d="$1"`,
    `[ -d "$d" ] || exit 44`,
    `field() { [ -e "$d/$1" ] && printf '%s=%s\\n' "$1" "$(head -c 64 "$d/$1" | tr -d '\\n')"; }`,
    // Whether its group is alive is read before its files: a job writes its exit before its group
    // ends, so one that ends between the two reads shows its exit, never reads as lost.
    `group="$(cat "$d/pid" 2>/dev/null)"`,
    `if [ -n "$group" ] && kill -0 -- "-$group" 2>/dev/null; then alive=yes; else alive=no; fi`,
    `field started; field ended; field exit; field killed; field pid`,
    `echo "alive=$alive"`,
    `for s in stdout stderr; do`,
    `  printf '%s_bytes=%s\\n' "$s" "$(wc -c < "$d/$s" 2>/dev/null || echo 0)"`,
    `  printf '%s_tail=%s\\n' "$s" "$(tail -c 4096 "$d/$s" 2>/dev/null | base64 | tr -d '\\n')"`,
    `done`,
    `printf 'progress=%s\\n' "$(tail -n 1 "$d/progress" 2>/dev/null | head -c 512 | base64 | tr -d '\\n')"`,
  ].join("\n");
}
export const jobStateName = "compute-job-state";
export const jobMissingExit = 44;

/** Ends a job's group, gently then not, and says it was cancelled. `bash -c <this> compute-job-cancel <dir>`. */
export function jobCancelScript() {
  return [
    `d="$1"`,
    `[ -d "$d" ] || exit 44`,
    `[ -e "$d/exit" ] && exit 0`,
    `group="$(cat "$d/pid" 2>/dev/null)"`,
    `[ -n "$group" ] || exit 0`,
    `kill -TERM -- "-$group" 2>/dev/null`,
    `for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 -- "-$group" 2>/dev/null || break; sleep 0.2; done`,
    `kill -KILL -- "-$group" 2>/dev/null`,
    `[ -e "$d/exit" ] || { echo cancelled > "$d/killed"; date +%s > "$d/ended"; }`,
    `exit 0`,
  ].join("\n");
}
export const jobCancelName = "compute-job-cancel";

/**
 * The workspace as a tar, read from inside (decision HX170): for an engine that cannot copy out of
 * a running machine, as Podman cannot under gVisor, whose mount namespace it cannot see. Every other
 * process of the machine is stopped while the copy is read, so no file is caught half-written, and
 * continued however the copy ends. Nothing is followed out of the workspace, and its caches are left
 * behind as a project copy leaves them (HX60). GNU tar's exit 1 says a file changed as it was read:
 * the copy fails rather than tears.
 */
export function workspaceTarOutScript(workspace: string) {
  return [
    "trap 'kill -CONT -1 2>/dev/null' EXIT;",
    "kill -STOP -1 2>/dev/null;",
    `tar --create --file=- --numeric-owner --directory=${shellQuote(workspace)} --exclude=./.cache .`,
  ].join(" ");
}

/** Continues every stopped process of a machine: what a copy from inside left, if it was cut short. */
export const continueAllScript = "kill -CONT -1 2>/dev/null; true";

/**
 * A copy put back from inside, from stdin: for an engine that cannot copy into a running machine.
 * Only what the vault checked reaches it (HX60), owned by the machine's own user as it lands.
 */
export function workspaceTarInScript(workspace: string) {
  return `tar --extract --file=- --directory=${shellQuote(workspace)} --no-same-owner --no-same-permissions --delay-directory-restore`;
}

/** Where the oom reader sees the engine host's cgroup tree, read-only. */
export const hostCgroupMount = "/host-cgroup";
/** The name the oom reader runs under, so a stand-in engine can tell it apart. */
export const oomReadName = "compute-oom-read";

/**
 * Prints how many processes the host kernel has ended for memory in one machine's cgroup: the
 * `oom_kill` line of its `memory.events` (cgroup v2, which counts the whole subtree), under the
 * layouts Podman and Docker give a container (systemd and cgroupfs drivers). Exit 3 when there is
 * no such cgroup. Run by a short-lived helper of the runner's own, never inside a machine, as
 * `sh -c <this> compute-oom-read <container id>`; the id is checked to be hex before any use.
 */
export function oomReadScript() {
  return [
    `id="$1"`,
    `case "$id" in ""|*[!0-9a-f]*) exit 2;; esac`,
    `for dir in "${hostCgroupMount}/machine.slice/libpod-$id.scope" "${hostCgroupMount}/system.slice/docker-$id.scope" "${hostCgroupMount}/system.slice/libpod-$id.scope" "${hostCgroupMount}/docker/$id"; do`,
    `  if [ -r "$dir/memory.events" ]; then`,
    `    sed -n 's/^oom_kill \\([0-9][0-9]*\\)$/\\1/p' "$dir/memory.events"`,
    `    exit 0`,
    `  fi`,
    `done`,
    `exit 3`,
  ].join("\n");
}
