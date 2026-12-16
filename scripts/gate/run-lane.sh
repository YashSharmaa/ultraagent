#!/bin/zsh
# run-lane.sh <tree> <lane> <log> [lane flags...]: one e2e lane for a fix round, safe beside other fixers
# (2026-11-28, after v0.33.20's gate 1 swapped a developer machine to 30 GB):
# - four tokens shared by every caller: a lane that copies and builds the tree (about 11 GB) takes two, any other lane one;
# - it starts only when at least 45% of memory is free;
# - LOCAL_STATE_DIR of the run's own (made and files-media refuse to start without one; C16);
# - pnpm's dependency check off, which APFS clones need.
# The caller passes every lane flag (--no-build, --port-base, --only, --tree, --image). Prints the exit code and result lines.
# The tokens and the lanes' state live under RUN_LANE_DIR (default ${TMPDIR}/ultra-run-lane): every caller
# that shares the tokens must share that folder (decision GTM1).
set -u
tree=$1; lane=$2; log=$3; shift 3
L=${RUN_LANE_DIR:-${TMPDIR:-/tmp}/ultra-run-lane}
L=${L%/}
mkdir -p $L/locks $L/state "${log:h}"
heavy=" rights portal ops memory chains errands speed trips async work-apps monitors "
need=1; [[ "$heavy" == *" $lane "* ]] && need=2
freep() { memory_pressure | awk -F': ' '/free percentage/{gsub(/%/,"",$2); print $2+0}'; }
got=()
release() { for s in $got; do rm -rf $L/locks/$s; done; got=(); }
clear_stale() { for s in t1 t2 t3 t4; do d=$L/locks/$s; [ -d $d ] || continue; p=$(cat $d/pid 2>/dev/null); { [ -n "$p" ] && kill -0 $p 2>/dev/null; } || rm -rf $d; done; }
take() { for s in t1 t2 t3 t4; do if mkdir $L/locks/$s 2>/dev/null; then echo $$ > $L/locks/$s/pid; got+=($s); [ ${#got} -ge $need ] && return 0; fi; done; return 1; }
trap release EXIT INT TERM
until take; do release; clear_stale; sleep 20; done
until [ "$(freep)" -ge 45 ]; do sleep 30; done
echo "$(date '+%H:%M:%S') start e2e-$lane with $need token(s) in $tree"
cd "$tree" || exit 2
unset ELEVENLABS_VOICE_ID
export LOCAL_STATE_DIR=$L/state/$lane-$(date +%s)-$$
mkdir -p $LOCAL_STATE_DIR
export pnpm_config_verify_deps_before_run=false
pnpm -s "test:e2e-$lane" "$@" > "$log" 2>&1
rc=$?
release
echo "$(date '+%H:%M:%S') e2e-$lane=$rc"
sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -E "^\s*FAIL |of [0-9]+ (scenarios |checks )?passed|checks:|spent about" | tail -10
exit $rc
