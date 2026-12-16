#!/bin/zsh
# The nightly (decision GTM6): the whole system on
# the pool at tier nightly, so e2e-workspace and e2e-acceptance keep their five runs, against origin/main
# in a tree of its own. A change's gate runs those two once (GATE_TIER=change); this run is what still
# proves their one-in-five reliability. Nothing schedules it: start it when the machine is free.
#
# Usage: scripts/gate/nightly.sh [--plan]
#   --plan   makes no tree and runs nothing: prints the tree it would make and the pool's plan from
#            this checkout.
#   GATE_NIGHTLY_OUT=<folder>   where each night's folder goes (default: ultra-nightly in the temporary
#     folder); the night's is <folder>/<YYYY-MM-DD>, with gate.out (the gate's whole output),
#     verdict.txt (its last line, then "exit <code>"), the lanes' logs, and lane-map.json, the map as
#     the run measured it, to commit if wanted.
#   GATE_NIGHTLY_TREES=<folder>   where the night's git worktree is made (default: ultra-nightly-trees
#     in the temporary folder).
#   GATE_NIGHTLY_REF=<ref>   what to test (default origin/main, fetched first).
# It refuses to start while another gate holds the machine-wide lock (scripts/gate-lock.ts status) or
# a pooled gate is running (GATE_LOCK_DIR, as parallel-gate.sh writes it), or another nightly is
# getting ready. Every lane's guard asks OpenAI on the shell's OPENAI_API_KEY, as in every gate.
set -u
unset ELEVENLABS_VOICE_ID
zmodload zsh/datetime
say() { printf '%s %s\n' "$(date '+%H:%M:%S')" "$*"; }
plan_only=0
[ "${1:-}" = --plan ] && plan_only=1

here=${0:A:h:h:h}
main=$(git -C "$here" rev-parse --path-format=absolute --git-common-dir) || exit 2
main=${main:h}
# The night's tree and its verdicts go where the two variables above say, or the temporary folder.
trees=${GATE_NIGHTLY_TREES:-${TMPDIR:-/tmp}/ultra-nightly-trees}; trees=${trees%/}
out_root=${GATE_NIGHTLY_OUT:-${TMPDIR:-/tmp}/ultra-nightly}; out_root=${out_root%/}
night=$(date '+%Y-%m-%d')
out=$out_root/$night
ref=${GATE_NIGHTLY_REF:-origin/main}
stamp=$(date '+%Y%m%d-%H%M%S')
tree=$trees/nightly-$stamp
locks=${GATE_LOCK_DIR:-${TMPDIR:-/tmp}/ultra-gate-pools}; locks=${locks%/}

# Another gate first: a pooled gate alive in GATE_LOCK_DIR, or a gate on the machine-wide lock.
busy=()
for f in "$locks"/running.*(N); do
  p=${f##*.}
  kill -0 "$p" 2>/dev/null && busy+=("a pooled gate, pid $p: $(head -1 "$f")")
done
while IFS= read -r line; do
  [[ "$line" == (holds|waits):\ a\ gate* && "$line" != *"[stale"* ]] && busy+=("the machine-wide lock: $line")
done < <(node --experimental-strip-types "$here/scripts/gate-lock.ts" status 2>/dev/null)
if (( ${#busy} )); then
  say "REFUSED: another gate is running, so the nightly does not start beside it:"
  for b in $busy; do print -r -- "  - $b"; done
  exit 3
fi

lanes=$(node -e '
  const scripts = Object.keys(require(process.argv[1]).scripts);
  console.log(scripts.filter((s) => s.startsWith("test:e2e-")).map((s) => s.slice(9)).join(" "));
' "$here/package.json")

if (( plan_only )); then
  say "the nightly would test $ref in a tree of its own, $tree, and write $out"
  GATE_PLAN_ONLY=1 GATE_TIER=nightly zsh "$here/scripts/gate/parallel-gate.sh" "$here" "$out" "$lanes" ""
  exit $?
fi

# One nightly at a time while it gets ready, before its pool says so itself.
mkdir -p "$locks"
if ! mkdir "$locks/nightly.lock" 2>/dev/null; then
  p=$(cat "$locks/nightly.lock/pid" 2>/dev/null)
  if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then
    say "REFUSED: another nightly is getting ready (pid $p)"; exit 3
  fi
  rm -rf "$locks/nightly.lock"; mkdir "$locks/nightly.lock" || exit 3
fi
print $$ >"$locks/nightly.lock/pid"
trap 'rm -rf "$locks/nightly.lock"' EXIT
trap 'rm -rf "$locks/nightly.lock"; exit 130' INT TERM

if [ -z "${OPENAI_API_KEY:-}" ]; then say "Set OPENAI_API_KEY in this shell: every lane's guard asks OpenAI on it."; exit 1; fi
mkdir -p "$out"
{
  say "the nightly: $ref, in $tree"
  # A night's tree is its own: the ones before it go first, only those this script made.
  for old in "$trees"/nightly-*(N/); do
    git -C "$main" worktree remove --force "$old" && say "removed the earlier nightly tree $old"
  done
  if [ "$ref" = origin/main ]; then git -C "$main" fetch --quiet origin main || exit 2; fi
  git -C "$main" worktree add --quiet --detach "$tree" "$ref" || exit 2
  say "testing $(git -C "$tree" rev-parse --short=8 HEAD): $(git -C "$tree" log -1 --format=%s)"
  # Every worktree reads the main checkout's one env file (AGENTS.md).
  [ -e "$main/.env.local" ] && ln -s "$main/.env.local" "$tree/.env.local"
  (cd "$tree" && pnpm install --frozen-lockfile --prefer-offline >"$out/install.log" 2>&1) || { say "pnpm install failed: $out/install.log"; exit 2; }
} 2>&1 | tee "$out/nightly.log"
(( ${pipestatus[1]} == 0 )) || { print -r -- "the nightly did not start: see $out/nightly.log" >"$out/verdict.txt"; exit 2; }

# The tree's own gate where it has one, so the lanes and the script that runs them are one version.
gate=$tree/scripts/gate/parallel-gate.sh
[ -f "$gate" ] || gate=$here/scripts/gate/parallel-gate.sh
rm -rf "$locks/nightly.lock"
GATE_TIER=nightly zsh "$gate" "$tree" "$out" "$lanes" "" >"$out/gate.out" 2>&1
rc=$?
cp "$tree/scripts/lane-map.json" "$out/lane-map.json" 2>/dev/null
{ tail -1 "$out/gate.out"; print "exit $rc"; } >"$out/verdict.txt"
cat "$out/verdict.txt"
exit $rc
