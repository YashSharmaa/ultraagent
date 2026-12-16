#!/bin/zsh
# Stops the lane databases a stopped earlier run left behind, before a gate's lanes take their ports
# (2026-11-27: portal's and ops' held 64916 and 64926 for 8 hours, so both lanes died at "pg_ctl start
# failed"). Called by parallel-gate.sh with this run's port range, before its first lane.
#
# Every lane's database looks orphaned while it runs: pg_ctl detaches the postmaster, so its parent is
# launchd whether its lane is alive or not. Until 5 December this stopped every such database, so one
# gate starting stopped another pool's live lanes (a fixer lost twelve scenarios to 503s; decision
# GTM56). Now a lane's database is stopped only where it is provably stale:
# - its lane wrote who started it (lane.owner in its data folder, `scripts/local-postgres.ts`), and
#   that process is gone; or
# - it names no owner (a lane from before lane.owner) and listens on this run's own ports, which this
#   run's lanes are about to take.
# A database whose owner is still running is left alone, on any port; so is one with no owner on a
# port that is not this run's. Only a postmaster whose parent is launchd and whose data folder is a
# lane's temp e2e-*/pg is ever looked at, never the founders' or Homebrew's own.
#
# Usage: sweep-lane-databases.sh <first port of this run> <first port past this run>
emulate -L zsh
lo=${1:?the first port of this run}
hi=${2:?the first port past this run}
for pid in $(pgrep -x postgres); do
  [ "$(ps -o ppid= -p "$pid" | tr -d ' ')" = 1 ] || continue
  cmd=$(ps -o command= -p "$pid")
  dir=$(printf '%s\n' "$cmd" | sed -nE 's/.* -D ([^ ]*\/e2e-[^ ]*\/pg)( .*|$)/\1/p')
  [ -n "$dir" ] || continue
  pgport=$(printf '%s\n' "$cmd" | sed -nE 's/.* -p ([0-9]+)( .*|$)/\1/p')
  owner=$(head -1 "$dir/lane.owner" 2>/dev/null | tr -cd '0-9')
  if [ -n "$owner" ]; then
    # `ps -p` and not `kill -0`, which fails on a process it may not signal and would call it gone.
    if ps -p "$owner" >/dev/null 2>&1; then
      print -r -- "left alone: a lane database whose run is still going (pid $owner, port ${pgport:-unknown}): $dir"
      continue
    fi
    why="its run (pid $owner) is gone"
  elif [ -n "$pgport" ] && (( pgport >= lo && pgport < hi )); then
    why="it names no run and holds this run's port $pgport"
  else
    print -r -- "left alone: a lane database that names no run, on port ${pgport:-unknown}, not this run's: $dir"
    continue
  fi
  "$(dirname "${cmd%% *}")/pg_ctl" stop -D "$dir" -m fast >/dev/null 2>&1 &&
    print -r -- "stopped an orphaned lane database ($why): $dir"
done
exit 0
