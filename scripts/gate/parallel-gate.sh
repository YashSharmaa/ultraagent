#!/bin/zsh
# The release gate with the real-stack lanes run side by side, to save time with no shortcuts. Nothing
# is skipped: the full check runs alone first (the machine-wide gate lock), then pnpm build and
# check:eve-build, then every lane in full, screening with the hosted OpenAI guard as real users do: no
# AI model runs on this machine, tests included (decisions LHG1 to LHG6). Each lane's relay
# takes its guard's question to OpenAI on the run's own OPENAI_API_KEY from this shell, under the lane's
# guard budget (GUARD_BUDGET_USD, $0.50 a lane), and prints "live budget: test:<lane>'s guard spent ...".
# It lives in the product repo beside the lanes it runs since 2026-12-03 (decision GTM1).
#
# Each lane is launched the way it reads its own flags, as the fix rounds' run-lane.sh launches it
# (2026-11-28, C16: v0.33.20's gates gave every lane --no-build --port-base N and no LOCAL_STATE_DIR, so
# made and files-media never started, async, work-apps, monitors, chains, errands, trips, eq, memory,
# booking and speed each built a copy of the tree of their own, and documents' --public-origin
# scenarios never ran):
# - every lane gets a LOCAL_STATE_DIR of its own, under the log folder;
# - a lane that runs on the tree's own build in place takes --no-build; a lane that takes a built tree
#   takes --tree <this worktree>, so it builds nothing (each was checked to run the tree as built and
#   write no migration into it); a lane that always builds a copy of its own is an own-build lane, at
#   most two of them at once;
# - each lane takes its ports the way it reads them: --port-base, or --port and --pg-port and the rest;
# - documents runs twice, the second time with --public-origin, for its page and link scenarios;
# - files-media takes --image, a tag of this run's own on the image the tree pins, and nothing else;
# - the local runner (podman machine ultra-runner) is started before the first lane that uses it, and
#   made, files-media and workspace, which share its one VM, never run at the same time;
# - every lane's launch line is printed before anything runs.
#
# The pool (decisions GTM2 to GTM4): every lane run,
# shared-build and own-build alike, waits in ONE queue for one of GATE_WAVE slots (6), longest first by
# the seconds on record (scripts/lane-map.json's measured entries; a run with none goes first, and
# documents-public takes documents' when it has none of its own). A slot is filled the moment one frees,
# never by waves, with the first run in the queue that may start: no second runner lane while one runs,
# never both documents runs at once, and at most two own-build lanes at once. Each start still waits
# until GATE_FREE (45) per cent of memory is free and is followed by GATE_STAGGER (15) seconds, so the
# next start's memory reading sees it. The pool's own log, <log folder>/pool.log, holds a line as each
# run starts and ends ("start <run> <epoch seconds> <phase> <group>", "end <run> <epoch seconds> <rc>").
# Until 2026-12-03 the lanes ran in alphabetical waves of six, each waiting for its slowest: slots were
# busy 29% of the time and the whole gate of v24 took 3 h 31 m.
#
# The tier (decision GTM5; the plan's C1b): GATE_TIER=change runs e2e-workspace and e2e-acceptance once
# (--n 1); GATE_TIER=nightly leaves them at their own default of five runs. Unless GATE_TIER says, a
# targeted gate is `change` and the whole system (the usual call, or GATE_WIDE=1) is `nightly`, and a
# targeted change that touches the code machine or the hosted reader (the paths in five_runs_paths
# below) is `nightly` too. A change-tier pass proves each job and each acceptance test passes once; their
# one-in-five reliability is proved only by a nightly-tier run.
#
# Usage: parallel-gate.sh <worktree> <log folder> "<shared-build lanes>" "<own-build lanes>" [live budget]
#   e.g. parallel-gate.sh ~/src/ultraagent /tmp/rel18 "gate connect telegram documents made files-media" "portal ops" 1.00
#   GATE_PLAN_ONLY=1 parallel-gate.sh ...   prints the pool's order, every lane's launch line and the
#     estimate of the lanes' time from the seconds on record, and runs nothing.
#   GATE_SIMULATE=<divisor>   runs the pool for real, but each lane is `sleep <its seconds on record /
#     divisor>` writing its .rc and .seconds, so the schedule can be checked in a minute: no check,
#     build, runner or lane starts, and the lane map is not written. GATE_SIMULATE_FAIL="<runs>" makes
#     those runs end 1, and GATE_SIMULATE_GONE="<runs>" ends their process before it writes an exit
#     code, as a killed lane's: the pool frees its slot and the verdict names it "never finished".
#   GATE_SECONDS=<folder or file>   the seconds on record from a gate's log folder (<run>.seconds) or a
#     JSON object of run to seconds, instead of scripts/lane-map.json.
#   GATE_LANES_ONLY=1   builds and runs the lanes on the pool without the check, to prove the pool on
#     real lanes. It is never a release gate: it does not write the lane map, and when everything ends 0
#     it says "the lanes passed", never "the gate passed".
#   GATE_PORT_BASE=<port>   the first lane's port (30200); each lane takes 20 from there.
#   GATE_LOCK_DIR=<folder>   where a running pool says so (${TMPDIR}/ultra-gate-pools), which
#     scripts/gate/nightly.sh reads before it starts.
#
# The targeted gate (test only what is required; decisions AFG1 onward):
#   parallel-gate.sh <worktree> <log folder> affected [live budget]
# asks the affected selector (`pnpm affected --json`, the tree's diff from its merge base with
# origin/main, committed and uncommitted) what the change can reach, and runs only that: one type
# check and the other whole-tree checks of `pnpm check` except its unit tests, the unit tests related
# to the diff plus tests/source, tests/docs and tests/registry, one build, then the smoke lanes (gate,
# telegram) and the lanes the selector picked, sorted into the shared-build and own-build groups by
# the lists below. It prints every picked lane with every reason, and every lane it does NOT run with
# the lane-minutes on record that saves. When the selector says WIDE it refuses, unless GATE_WIDE=1
# says plainly to run the whole system (then the full check and every lane run, as the usual call).
#   GATE_BASE=<ref>   the base to diff from (default: the merge base with origin/main)
#   GATE_HEAD=<ref>   a commit to plan for instead of the working tree (written out under the log folder)
#   GATE_AFFECTED_PLAN=<plan.json>   a plan `pnpm affected --json` already wrote, instead of asking again
#   GATE_PLAN_ONLY=1  makes the plan, prints it with the pool and every launch line, and runs nothing
# The whole-system call above stays as it is, for a major launch, a wide change or on request.
#
# Every lane leaves a record (decisions AFG48 and AFG49): both modes give each lane run
# LANE_RECORD_DIR=<log folder>/records/<run>, where the lane's own process writes what its stack
# recorded (scripts/lib/lane-record.ts: tools, channels and schedules from its server log and its
# database, read before it deletes its scratch; its time, its exit and its counts), and the gate keeps
# each run's wall time (<run>.seconds) beside its exit code (<run>.rc). After the lanes, the map's
# recorder (scripts/lane-map.ts record-run) writes each lane's measured entry and run time into the
# tree's scripts/lane-map.json, a file change committed by hand; a targeted run records the lanes
# it ran and never removes an entry of a lane it did not. After a whole-system run the map's check
# (scripts/lane-map.ts diff) prints, lane by lane, what the static map missed and what it named that
# never ran.
set -u
tree=$1; L=${2:A}
mode=lanes
if [ "${3:-}" = affected ]; then
  mode=affected; shared=; own=; budget=${4:-1.00}
else
  shared=$3; own=$4; budget=${5:-1.00}
fi
cd "$tree" || exit 1
tree=$PWD
unset ELEVENLABS_VOICE_ID
zmodload zsh/datetime
zmodload zsh/zselect
say() { printf '%s %s\n' "$(date '+%H:%M:%S')" "$*"; }
has() { [[ "$1" == *" $2 "* ]]; }
freep() { memory_pressure | awk -F': ' '/free percentage/{gsub(/%/,"",$2); print $2+0}'; }
wait_for_memory() {
  (( ${GATE_FREE:-45} > 0 )) || return 0
  until [ "$(freep)" -ge "${GATE_FREE:-45}" ]; do sleep 30; done
}
hms() { local s=${1%.*}; printf '%d h %02d m %02d s' $((s / 3600)) $((s % 3600 / 60)) $((s % 60)); }

simulate=${GATE_SIMULATE:-}
if [ -n "$simulate" ] && ! [[ "$simulate" == <1-> ]]; then
  echo "GATE_SIMULATE takes a whole divisor, such as 300, not '$simulate'."; exit 2
fi
lanes_only=${GATE_LANES_ONLY:-0}
plan_only=${GATE_PLAN_ONLY:-0}

# A change that touches the code machine (its runner, its image's template, the code agent) or the
# hosted reader (the page reader and the photo and page OCR) keeps the five runs of workspace and
# acceptance even in a targeted gate, since their reliability is what those paths decide (the plan's C1b).
five_runs_paths='^(agent/lib/compute/|adapters/compute/|agent/subagents/code-agent/|deploy/sandbox-image/|adapters/page-read/|adapters/ocr/)'

# The targeted gate's plan: the selector's own JSON, read once, printed whole, and its lanes handed
# to the pool below as the shared-build list (own-build lanes move to their group as they always do).
aff_wide=0; aff_tests=; aff_lanes=; aff_five=
if [ "$mode" = affected ]; then
  mkdir -p "$L"
  plan_json=$L/affected.json
  if [ -n "${GATE_AFFECTED_PLAN:-}" ]; then
    cp "$GATE_AFFECTED_PLAN" "$plan_json" || exit 2
  else
    sel=(--json)
    [ -n "${GATE_BASE:-}" ] && sel+=(--base "$GATE_BASE")
    # A commit written out may predate the lane map: the map and its harness list are this tree's.
    [ -n "${GATE_HEAD:-}" ] && sel+=(--head "$GATE_HEAD" --scratch "$L/affected-tree" --map "$tree/scripts/lane-map.json")
    # One whole-project TypeScript program (7 to 11 GB): only with the memory for it.
    wait_for_memory
    say "the affected selector: scripts/affected.ts ${sel[*]}"
    # Straight to tsx, not through pnpm, whose engine warning would land in the JSON on stdout.
    NODE_OPTIONS=--max-old-space-size=12288 ./node_modules/.bin/tsx scripts/affected.ts $sel >"$plan_json" 2>"$L/affected.err"; rc=$?
    if [ $rc -ne 0 ] && [ $rc -ne 3 ]; then
      echo "the selector failed (exit $rc), so nothing is targeted: see $L/affected.err"; exit 2
    fi
  fi
  node -e '
    const fs = require("node:fs");
    const [file, out, fiveRuns] = process.argv.slice(1);
    // A plan saved through pnpm carries its warning lines around it: the JSON is the first "{" line
    // to the last "}" line.
    const text = fs.readFileSync(file, "utf8");
    const plan = JSON.parse(text.slice(text.search(/^\{/m), text.lastIndexOf("\n}") + 2));
    const lines = [];
    lines.push(`affected plan: ${plan.base.slice(0, 12)}..${plan.head}, ${plan.changed.files.length} files, ${plan.changed.declarations.length} declarations; the selector took ${Math.round(plan.trace.ms / 1000)} s at ${plan.trace.peakRssMb} MB`);
    if (plan.wide) {
      lines.push("WIDE: the change reaches more than the selector can place, so the whole system is what it needs:");
      for (const reason of plan.wideReasons) lines.push(`  - ${reason}`);
    } else {
      lines.push(`smoke, always: ${plan.release.smoke.join(", ")}`);
      lines.push(`picked: ${plan.release.lanes.length} lane(s)`);
      for (const lane of plan.release.lanes) {
        lines.push(`  ${lane.lane}:`);
        for (const r of lane.reasons) lines.push(`    ${r.surface} <- ${r.chain.join(" > ") || r.from}`);
      }
      lines.push(`NOT run: ${plan.notSelected.count} lane(s): ${plan.notSelected.lanes.join(" ")}`);
      if (plan.surfaces.uncovered.length > 0) lines.push(`reached, and listed by no lane (the whole system would not exercise them either): ${plan.surfaces.uncovered.join(", ")}`);
    }
    lines.push(`unit tests: ${plan.release.tests.length} related file(s) plus ${plan.release.censusTests.join(", ")}`);
    console.log(lines.join("\n"));
    const lanes = [...plan.release.smoke, ...plan.release.lanes.map((l) => l.lane)];
    const tests = [...new Set([...plan.release.tests, ...plan.release.censusTests])];
    const five = plan.changed.files.filter((f) => new RegExp(fiveRuns).test(f) && /^[A-Za-z0-9_.\/@-]+$/.test(f));
    fs.writeFileSync(out + ".tests", tests.join("\n") + "\n");
    fs.writeFileSync(out, `aff_wide=${plan.wide ? 1 : 0}\naff_lanes="${lanes.filter((l) => /^[a-z][a-z0-9-]*$/.test(l)).join(" ")}"\naff_five="${five.join(" ")}"\n`);
  ' "$plan_json" "$L/affected.env" "$five_runs_paths" || { echo "the plan at $plan_json does not read"; exit 2; }
  source "$L/affected.env"
  aff_tests=$L/affected.env.tests
  if (( aff_wide )); then
    if [ "${GATE_WIDE:-0}" != 1 ]; then
      echo "REFUSED: the selector says WIDE, and a targeted gate never runs a wide change. Run the whole system: the usual call with every lane, or this one again with GATE_WIDE=1."
      exit 4
    fi
    say "GATE_WIDE=1: the whole system, every lane and the full check, as the selector asks"
  else
    say "time saved by the lanes not run: $(node --experimental-strip-types scripts/lane-map.ts saving --lanes ${aff_lanes// /,})"
  fi
  shared=$aff_lanes
fi

# A lane that is the launch tier's alone (real models on the real web, started by hand with
# LIVE_BUDGET_USD and refused without it) is never run by a gate, in either mode (RPL1, GTM55): a list
# by name that named it would run it, and the lane's own refusal would read as a red (GHY3). None is
# listed today.
launch_only=()
for launch_lane in $launch_only; do
  if has " $shared $own " "$launch_lane"; then
    kept_lanes=(${=shared}); kept_lanes=(${kept_lanes:#$launch_lane}); shared="${kept_lanes[*]}"
    kept_lanes=(${=own}); kept_lanes=(${kept_lanes:#$launch_lane}); own="${kept_lanes[*]}"
    say "not run by any gate, the launch tier's own: $launch_lane (by hand, with LIVE_BUDGET_USD: pnpm test:e2e-$launch_lane)"
  fi
done

# The tier (GTM5): what workspace and acceptance prove in this run.
tier=${GATE_TIER:-}
if [ -n "$tier" ]; then
  tier_why="as GATE_TIER says"
elif [ "$mode" = lanes ]; then
  tier=nightly; tier_why="the usual call, with its lanes named, as the whole system is"
elif (( aff_wide )); then
  tier=nightly; tier_why="GATE_WIDE=1, the whole system"
elif [ -n "$aff_five" ]; then
  tier=nightly; tier_why="the change touches the code machine or the hosted reader: $aff_five"
else
  tier=change; tier_why="a targeted change"
fi
case $tier in
  change|nightly) ;;
  *) echo "GATE_TIER is change or nightly, not '$tier'."; exit 2 ;;
esac

# How each lane reads its flags (scripts/e2e-*.ts, checked 2026-11-28).
# On the tree's own build, in place: --no-build.
in_place=" app browser connect connectors decide documents gate groups ledger market people protocols reactions render tasks telegram tone work "
# On a built tree it is handed (--tree), and otherwise on a copy it builds of its own.
on_tree=" acceptance async automations booking chains eq errands made memory monitors real-sites speed trips work-apps workspace "
# Always on a build of its own: a web app that proxies to the lane's own agent (portal, ops, reach,
# AGENTS.md), a tree it edits and rebuilds (rights), or no built tree taken at all (linq).
own_build=" linq ops portal reach rights "
# The local runner's one VM (4 CPUs, 8 GiB), whose admission counts every machine on it.
on_runner=" files-media made workspace "
# Run once at the change tier, five times nightly (GTM5).
five_runs=" acceptance workspace "

# The code machine's image as the tree pins it, under a tag of this run's own for files-media (MFI7:
# never the runner's own :arm64 or :amd64).
pinned=$(sed -nE 's/^ *"(sha256:[0-9a-f]{64})";?$/\1/p' agent/lib/compute/template.ts | head -1)
image_tag=localhost/sandbox-image:gate-$(date +%Y%m%d%H%M%S)

# A lane's ports from its base: most read --port-base (the server on it, Postgres + 1, the front + 2,
# more above it); the others name each port.
ports_of() { # lane, base
  local n=$1 b=$2
  case $n in
    eq) print -r -- --port $b ;; # Postgres + 1, the fakes + 2 and + 3
    documents|documents-public) print -r -- --port $b --pg-port $((b + 2)) ;; # its front is --port + 1
    speed|render|app) print -r -- --port $b --pg-port $((b + 1)) ;;
    groups) print -r -- --port $b --pg-port $((b + 1)) --front-port $((b + 2)) ;;
    people) print -r -- --port $b --pg-port $((b + 1)) --front-port $((b + 2)) --runner-port $((b + 3)) ;;
    monitors) print -r -- --port $b --pg-port $((b + 1)) --front-port $((b + 2)) --browser-port $((b + 3)) ;;
    automations) print -r -- --port $b --pg-port $((b + 1)) --front-port $((b + 2)) --browser-port $((b + 3)) --engine-port $((b + 4)) --runner-port $((b + 5)) ;;
    files-media) ;; # its sub-lanes run in its own process, with no server of their own
    *) print -r -- --port-base $b ;;
  esac
}

# What one lane is launched with: its package script, its environment and its flags.
lane_args() { # lane, port base, phase (shared or own)
  local n=$1 b=$2 phase=$3
  script=test:e2e-${n%-public}
  envs=(LOCAL_STATE_DIR=$L/state/$n LANE_RECORD_DIR=$L/records/$n pnpm_config_verify_deps_before_run=false)
  [ "$n" = telegram ] && envs+=(LIVE_BUDGET_USD=$budget)
  # Real sites run in the gate as the triage ran them (OWN230): --internal, the flight, the store and
  # the cot, under the lane's own $3 cap ($0.54 on 2026-12-01), never the whole lane.
  [ "$n" = real-sites ] && envs+=(LIVE_BUDGET_USD=3)
  args=()
  if [ "$n" = files-media ]; then
    args=(--image $image_tag)
  elif [ "$phase" = own ]; then
    args=(--port-base $b)
    [ "$n" = real-sites ] && args+=(--internal --only flight,store,cot)
  else
    if has "$on_tree" $n; then
      args=(--tree $tree)
    else
      # In place, and a lane nobody checked as before: on the tree's own build.
      args=(--no-build)
    fi
    args+=(${=$(ports_of $n $b)})
    [ "$n" = real-sites ] && args+=(--internal --only flight,store,cot)
    [ "$n" = documents-public ] && args+=(--public-origin https://documents.e2e.example)
  fi
  # The change tier runs each job and each acceptance test once; the lanes' own default (5) is the nightly's.
  [ "$tier" = change ] && has "$five_runs" $n && args+=(--n 1)
  return 0
}

# The lanes as asked: documents twice, and a lane that always builds its own copy with the own-build
# lanes. No lane is left to be run by hand (OWN230): e2e-real-sites runs here on its subset with
# --internal (lane_args). The list stays for a lane that may never run in a gate.
hand_run=" "
plan_shared=(); plan_own=(); moved=(); unchecked=(); by_hand=()
for n in ${=shared}; do
  if has "$hand_run" $n; then by_hand+=($n); continue; fi
  if has "$own_build" $n; then plan_own+=($n); moved+=($n); continue; fi
  has "$in_place$on_tree files-media " $n || unchecked+=($n)
  plan_shared+=($n)
  [ "$n" = documents ] && plan_shared+=(documents-public)
done
for n in ${=own}; do
  if has "$hand_run" $n; then by_hand+=($n); continue; fi
  plan_own+=($n)
done
(( ${#by_hand} )) && say "never run by the gate: e2e-${(u)by_hand}; left out of the lanes run and the result"
lanes_run=($plan_shared $plan_own)

# Ports, 20 a lane from GATE_PORT_BASE (30200; e2e-sim's servers alone take more than 10), in the order
# asked, not the pool's, so each lane keeps the ports it had. Never from 49152 up: that is macOS's own
# range for temporary ports (net.inet.ip.portrange), where every lane's guard relay and fake Telegram
# listen on a port the system picks, so a lane's fixed port could already be taken (the first
# whole-system gate of 2026-11-30 lost e2e-work-apps to EADDRINUSE on 65002).
typeset -A port_of phase_of group_of secs_of
port=${GATE_PORT_BASE:-30200}
for n in $lanes_run; do
  port_of[$n]=$port
  # e2e-sim's own servers take its base to base + 8, and its stack runs twelve scripts of six ports each
  # from base + 10 (scripts/simulator/stack.ts, stackPortSpan): 82 ports, so it gets five blocks. With
  # one, its scripts sat on the lanes after it, and where one of those ran beside it they never started
  # (gate42b and gate48: the speed lane on its live and booking scripts, 'no scenario named like ... ran';
  # decisions GX42-4, GX48-1, GSP1, GSP2). tests/tooling/gate-plan.test.ts holds this to the stack's count.
  if [[ $n == sim ]]; then port=$((port + 100)); else port=$((port + 20)); fi
done
# This run's ports, from its first lane's to past its last: what the sweep of stale databases may free.
ports_lo=${GATE_PORT_BASE:-30200}; ports_hi=$port
for n in $plan_shared; do phase_of[$n]=shared; done
for n in $plan_own; do phase_of[$n]=own; done
for n in $lanes_run; do
  if has "$on_runner" $n; then group_of[$n]=runner
  elif [[ $n == documents* ]]; then group_of[$n]=documents
  else group_of[$n]=-
  fi
done
if (( ${#lanes_run} )) && (( port > 49152 )); then
  echo "GATE_PORT_BASE puts a lane's ports up to $((port - 1)), inside macOS's temporary range (49152 up)."; exit 2
fi

# The seconds on record for each run, and the pool's order: a run with none first, as asked, then the
# longest first (ties as asked).
pool_order=(); unrecorded=()
for line in ${(f)"$(node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const [source, map, ...runs] = process.argv.slice(1);
  const record = {};
  if (source) {
    if (fs.statSync(source).isDirectory()) {
      for (const name of fs.readdirSync(source)) {
        if (!name.endsWith(".seconds")) continue;
        const seconds = Number(fs.readFileSync(path.join(source, name), "utf8").trim());
        if (Number.isFinite(seconds)) record[name.slice(0, -".seconds".length)] = seconds;
      }
    } else Object.assign(record, JSON.parse(fs.readFileSync(source, "utf8")));
  } else if (fs.existsSync(map)) {
    for (const entry of JSON.parse(fs.readFileSync(map, "utf8"))) {
      if (entry.source === "measured" && typeof entry.seconds === "number") record[entry.lane] = entry.seconds;
    }
  }
  const of = (run) => record[run] ?? (run === "documents-public" ? record.documents : undefined);
  const rows = runs.map((run, at) => ({ run, at, seconds: of(run) }));
  rows.sort((a, b) => (a.seconds === undefined) !== (b.seconds === undefined) ? (a.seconds === undefined ? -1 : 1) : ((b.seconds ?? 0) - (a.seconds ?? 0)) || a.at - b.at);
  for (const row of rows) console.log(`${row.run} ${row.seconds === undefined ? "-" : Math.round(row.seconds)}`);
' "${GATE_SECONDS:-}" "$tree/scripts/lane-map.json" $lanes_run)"}; do
  n=${line%% *}; s=${line#* }
  pool_order+=($n); secs_of[$n]=$s
  [ "$s" = - ] && unrecorded+=($n)
done
if (( ${#pool_order} != ${#lanes_run} )); then echo "the seconds on record did not read"; exit 2; fi

size=${GATE_WAVE:-6}
own_cap=2
stagger=${GATE_STAGGER:-15}

# The pool. One scheduler for three uses: "virtual" works out the estimate on a clock of its own and
# touches nothing; "real" runs the lanes; "simulate" runs a sleep for each.
pool_pending=(); pool_running=()
typeset -A pool_end pool_pid
may_start() { # run: a free slot, a free group, and room under the own-build cap
  local n=$1 r c=0
  (( ${#pool_running} < size )) || return 1
  if [ "${group_of[$n]}" != - ]; then
    for r in $pool_running; do [ "${group_of[$r]}" = "${group_of[$n]}" ] && return 1; done
  fi
  if [ "${phase_of[$n]}" = own ]; then
    for r in $pool_running; do [ "${phase_of[$r]}" = own ] && c=$((c + 1)); done
    (( c < own_cap )) || return 1
  fi
  return 0
}
pool_reap() { # how
  local r kept=()
  for r in $pool_running; do
    if [ "$1" = virtual ]; then
      (( pool_end[$r] <= clock )) || { kept+=($r); continue; }
    elif [ -e "$L/pool/$r.done" ]; then
      say "done: $r ($(cat "$L/$r.rc" 2>/dev/null)), ${#pool_pending} waiting"
    elif kill -0 "${pool_pid[$r]}" 2>/dev/null || [ -e "$L/pool/$r.done" ]; then
      kept+=($r)
    else
      # Its process is gone with no exit code written (killed): the slot frees, and with no <run>.rc
      # the verdict names it "never finished", as the waves' wait did (GTM20).
      print -r -- "end $r $EPOCHREALTIME gone" >>"$L/pool.log"
      say "gone: $r ended without its exit code (killed?), ${#pool_pending} waiting"
    fi
  done
  pool_running=($kept)
}
pool_idle() { # how
  local r next=
  if [ "$1" = virtual ]; then
    for r in $pool_running; do
      { [ -z "$next" ] || (( pool_end[$r] < next )); } && next=${pool_end[$r]}
    done
    clock=$next
  elif [ "$1" = simulate ]; then
    zselect -t 2 # hundredths of a second
  else
    zselect -t 200
  fi
}
pool_start() { # how, run
  local how=$1 n=$2 s=${secs_of[$2]} bg
  [ "$s" = - ] && s=0
  pool_pending=(${pool_pending:#$n})
  if [ "$how" = virtual ]; then
    pool_end[$n]=$(( clock + s ))
    pool_running+=($n)
    clock=$(( clock + stagger ))
    return
  fi
  if [ "$how" = real ]; then
    has "$on_runner" $n && runner_up
    wait_for_memory
  fi
  print -r -- "start $n $EPOCHREALTIME ${phase_of[$n]} ${group_of[$n]}" >>"$L/pool.log"
  pool_running+=($n)
  say "start: $n (${phase_of[$n]}, $s s on record); running: ${pool_running[*]}"
  if [ "$how" = real ]; then
    run_lane $n ${phase_of[$n]} &
    bg=$!; pool_pid[$n]=$bg # (zsh keeps "$!" literal in a subscripted assignment)
    sleep $stagger
  else
    run_sim $n $s &
    bg=$!; pool_pid[$n]=$bg
    sleep $(printf '%.3f' $(( stagger / ${simulate}.0 )))
  fi
}
pool() { # how
  local how=$1 n pick
  pool_pending=($pool_order); pool_running=()
  while (( ${#pool_pending} + ${#pool_running} )); do
    pool_reap $how
    (( ${#pool_pending} + ${#pool_running} )) || break
    pick=
    for n in $pool_pending; do may_start $n && { pick=$n; break; }; done
    if [ -n "$pick" ]; then pool_start $how $pick; continue; fi
    pool_idle $how
  done
}

# The estimate, from the seconds on record: the pool worked out on a clock of its own.
clock=0
pool virtual
estimate=$clock

# Every launch line, before anything runs.
say "the plan: one pool of $size slot(s), longest first by the seconds on record, own-build lanes at most $own_cap at once; tier $tier ($tier_why)"
(( ${#moved} )) && say "always a build of their own, so own-build lanes: ${moved[*]}"
(( ${#unchecked} )) && say "launched as before, --no-build and --port-base, since nobody checked their flags: ${unchecked[*]}"
print "the pool, in its order (made, files-media and workspace one at a time; documents and documents-public never together):"
i=0
for n in $pool_order; do
  i=$((i + 1))
  lane_args $n ${port_of[$n]} ${phase_of[$n]}
  print -r -- "$i. $n: ${secs_of[$n]} s on record, ${phase_of[$n]}-build$([ "${group_of[$n]}" = - ] || print -n ", ${group_of[$n]}")"
  print -r -- "  ${envs[*]} pnpm -s $script ${args[*]} > $L/$n.log"
done
if (( ${#pool_order} )); then
  print -r -- "the estimate: the lanes take about $(hms $estimate) after the builds (from the seconds on record$([ -n "${GATE_SECONDS:-}" ] && print -n " in $GATE_SECONDS"), $stagger s between starts; memory waits not counted)"
  (( ${#unrecorded} )) && print -r -- "  no seconds on record, so first in the pool and counted as 0, which makes the estimate a floor: ${unrecorded[*]}"
  [ "$tier" = change ] && print -r -- "  workspace and acceptance run once at this tier: their seconds on record may be five runs' time"
  print -r -- "  plus the check and builds before them: 12 m 54 s on v24's whole gate (3 December)"
fi
needs_runner=0
for n in $lanes_run; do has "$on_runner" $n && needs_runner=1; done
if (( needs_runner )); then
  print "the local runner: podman machine start ultra-runner, before the first lane with any of${on_runner% }"
  has " $lanes_run " files-media && print -r -- "  files-media's image: podman image tag $pinned $image_tag"
fi
# A whole-system run: every lane, as the usual call or a wide plan run with GATE_WIDE=1.
whole=0
{ [ "$mode" = lanes ] || (( aff_wide )); } && whole=1
record_map=1
{ [ -n "$simulate" ] || [ "$lanes_only" = 1 ]; } && record_map=0
print "after the lanes: each run's records in $L/records/<run>, its time in $L/<run>.seconds"
if (( record_map )); then
  print -r -- "  node --experimental-strip-types scripts/lane-map.ts record-run --gate-log $L --lanes \"${lanes_run[*]}\"$( (( whole )) && print ' --whole')   (measured entries and run times into $tree/scripts/lane-map.json; only the lanes run)"
  if (( whole )); then
    print -r -- "  node --experimental-strip-types scripts/lane-map.ts diff   (the static map against the measured one: what it missed, what it named that never ran)"
  fi
else
  print -r -- "  the lane map is not written: $([ -n "$simulate" ] && print -n "a simulation" || print -n "GATE_LANES_ONLY=1, a proof of the pool and not a measurement")"
fi
if [ "$plan_only" = 1 ]; then exit 0; fi

if [ -z "$simulate" ]; then
  # Every lane's guard is the hosted one, on the run's own key: without it each lane refuses to start.
  if [ -z "${OPENAI_API_KEY:-}" ]; then echo "Set OPENAI_API_KEY in this shell: every lane's guard asks OpenAI on it."; exit 1; fi
  if has " $lanes_run " files-media && [ -z "$pinned" ]; then echo "No pinned image in agent/lib/compute/template.ts."; exit 1; fi
  # The unit tests' real browser, as turbo's env gives it (no CHROMIUM_PATH): with none, every real
  # browser case skips with a line on stderr and the check still passes (GTM54). Refuse instead.
  unit_chromium=$(node --experimental-strip-types --no-warnings -e 'import("./tests/helpers/chromium.ts").then(({ findChromium }) => process.stdout.write(findChromium({}) ?? ""))' 2>/dev/null)
  if [ -z "$unit_chromium" ]; then echo "No Chromium for the unit tests' real browser: run pnpm exec playwright-core install chromium."; exit 1; fi
fi
mkdir -p "$L"
rm -rf "$L/pool"; mkdir -p "$L/pool"; : >"$L/pool.log"

# A running pool says so in GATE_LOCK_DIR, for scripts/gate/nightly.sh, which never starts beside one.
# Two pools may still run at once, as two gates could before; this one says so when it sees another.
holder=
if [ -z "$simulate" ]; then
  locks=${GATE_LOCK_DIR:-${TMPDIR:-/tmp}/ultra-gate-pools}; locks=${locks%/}
  mkdir -p "$locks"
  for f in "$locks"/running.*(N); do
    p=${f##*.}
    kill -0 "$p" 2>/dev/null || { rm -f "$f"; continue; }
    say "another pooled gate is running (pid $p: $(head -1 "$f")): both load this machine"
  done
  holder=$locks/running.$$
  print -r -- "$tree -> $L, since $(date '+%Y-%m-%d %H:%M:%S')" >"$holder"
  trap 'rm -f "$holder"' EXIT
  trap 'rm -f "$holder"; exit 130' INT TERM
fi

if [ -n "$simulate" ]; then
  say "a simulation (GATE_SIMULATE=$simulate): no check, build, runner or lane is started; each lane sleeps its seconds on record / $simulate"
else
  # A stopped earlier run leaves its lanes' databases running, orphaned to launchd, on the very ports
  # this run's lanes take (2026-11-27). Each is stopped cleanly first, but only where it is provably
  # stale: its lane's process is gone, or it names none and holds this run's own ports. Another live
  # pool's lane database looks the same and is left alone (GTM56, sweep-lane-databases.sh).
  zsh "$tree/scripts/gate/sweep-lane-databases.sh" "$ports_lo" "$ports_hi" | while IFS= read -r line; do say "$line"; done

  step() { print -r -- "step $1 $EPOCHREALTIME" >>"$L/pool.log"; }
  if [ "$lanes_only" = 1 ]; then
    say "GATE_LANES_ONLY=1: no check (a proof of the pool on real lanes, never a release gate)"
  elif [ "$mode" = affected ] && (( ! aff_wide )); then
    # The release tier: every whole-tree check of `pnpm check` but its unit tests (one type check, lint,
    # format, knip and the source checks), then the related unit tests and the censuses, alone.
    checks=$(node -p 'require("./package.json").scripts.check.replace(/^turbo run /, "").split(/\s+/).filter((t) => t !== "test:app").join(" ")')
    say "checks but the unit tests (alone): $checks"
    step check
    TURBO_FORCE=true pnpm turbo run ${=checks} --continue --concurrency=1 >"$L/check.log" 2>&1; step_rc=$?; echo "check=$step_rc"; print -- "check=$step_rc" >>"$L/steps.rc"
    say "related unit tests: $(wc -l <"$aff_tests" | tr -d ' ') file(s) and folder(s)"
    step unit
    # On the browser the full check's turbo run uses, whatever this shell's CHROMIUM_PATH (GTM54).
    CHROMIUM_PATH= node --experimental-strip-types scripts/gate-lock.ts gate -- pnpm exec vitest run $(<"$aff_tests") >"$L/unit.log" 2>&1; unit_rc=$?; echo "unit=$unit_rc"; print -- "unit=$unit_rc" >>"$L/steps.rc"
    # A step that could not start is a failed gate, not a quiet one (2026-12-02: `vitest` alone was not
    # on the path, the step exited 127, and the gate still ended 0).
    sed 's/\x1b\[[0-9;]*m//g' "$L/check.log" | grep -E "Tasks:" | tail -1
    sed 's/\x1b\[[0-9;]*m//g' "$L/unit.log" | grep -E "Test Files  |      Tests  " | tail -2
    sed 's/\x1b\[[0-9;]*m//g' "$L/unit.log" | grep -oE "FAIL  [^ >]+\.test\.ts" | sort -u | head -12
  else
    say "full check (alone)"
    step check
    TURBO_FORCE=true pnpm check --continue --concurrency=1 >"$L/check.log" 2>&1; step_rc=$?; echo "check=$step_rc"; print -- "check=$step_rc" >>"$L/steps.rc"
    sed 's/\x1b\[[0-9;]*m//g' "$L/check.log" | grep -E "Test Files  |      Tests  |Tasks:" | tail -3
    sed 's/\x1b\[[0-9;]*m//g' "$L/check.log" | grep -oE "FAIL  [^ >]+\.test\.ts" | sort -u | head -12
  fi
  say "build"
  step build
  pnpm -s build >"$L/build.log" 2>&1; step_rc=$?; echo "build=$step_rc"; print -- "build=$step_rc" >>"$L/steps.rc"
  say "eve build"
  step eve
  pnpm -s check:eve-build >"$L/eve.log" 2>&1; step_rc=$?; echo "eve=$step_rc"; print -- "eve=$step_rc" >>"$L/steps.rc"
  step lanes
fi

lane_done() { # run, rc, start
  echo "e2e-$1=$2" >"$L/$1.rc"
  printf '%.0f\n' $(( EPOCHREALTIME - $3 )) >"$L/$1.seconds"
  print -r -- "end $1 $EPOCHREALTIME $2" >>"$L/pool.log"
  : >"$L/pool/$1.done"
}
run_lane() { # lane, phase
  local n=$1 phase=$2
  lane_args $n ${port_of[$n]} $phase
  mkdir -p "$L/state/$n" "$L/records/$n"
  local t0=$EPOCHREALTIME rc
  env $envs pnpm -s $script $args >"$L/$n.log" 2>&1; rc=$?
  lane_done $n $rc $t0
}
run_sim() { # lane, seconds on record
  local n=$1 t0=$EPOCHREALTIME rc=0
  sleep $(printf '%.3f' $(( $2 / ${simulate}.0 )))
  # A run whose process is gone before it writes its exit code, as a killed lane's (GTM20).
  has " ${GATE_SIMULATE_GONE:-} " $n && exit 9
  has " ${GATE_SIMULATE_FAIL:-} " $n && rc=1
  lane_done $n $rc $t0
}

# The runner's VM up, and the pinned image under this run's tag, before the first lane on it.
runner_ready=0; runner_started=0; tagged=0
runner_up() {
  (( runner_ready )) && return 0
  runner_ready=1
  if [ "$(podman machine inspect ultra-runner --format '{{.State}}' 2>/dev/null)" != running ]; then
    say "starting the local runner: podman machine start ultra-runner"
    podman machine start ultra-runner >/dev/null 2>&1 && runner_started=1 || say "the local runner did not start"
  fi
  if has " $lanes_run " files-media; then
    podman image tag "$pinned" "$image_tag" >/dev/null 2>&1 && tagged=1 || say "the runner holds no $pinned to tag for files-media"
  fi
}

say "the pool: ${#pool_order} run(s) in $size slot(s)"
pool_t0=$EPOCHREALTIME
pool $([ -n "$simulate" ] && print simulate || print real)
wait
say "the pool took $(hms $(( EPOCHREALTIME - pool_t0 )))$([ -n "$simulate" ] && print -n " (a simulation: x $simulate is about $(hms $(( (EPOCHREALTIME - pool_t0) * simulate ))) of lanes)")"
(( tagged )) && podman untag "$image_tag" >/dev/null 2>&1
(( runner_started )) && { say "stopping the local runner this gate started"; podman machine stop ultra-runner >/dev/null 2>&1; }

say "results"
for n in $lanes_run; do
  cat "$L/$n.rc" 2>/dev/null
  [ -n "$simulate" ] && continue
  sed 's/\x1b\[[0-9;]*m//g' "$L/$n.log" | grep -E "^ *FAIL|of [0-9]+ (scenarios |checks |lanes )?passed|checks:|live budget: .* spent|guard relay:" | tail -6
done

# The lane map from this run's own records (AFG49): measured entries and run times for the lanes run,
# then, after a whole-system run, the static map held to them. Neither fails the gate.
if (( record_map )); then
  say "the lane map: each lane's records into scripts/lane-map.json"
  node --experimental-strip-types scripts/lane-map.ts record-run --gate-log "$L" --lanes "${lanes_run[*]}" $( (( whole )) && print -- --whole) 2>&1 | tee "$L/lane-map.log"
  if (( whole )); then
    say "the lane map's check: the static map against what the lanes measured"
    node --experimental-strip-types scripts/lane-map.ts diff 2>&1 | tee -a "$L/lane-map.log"
  fi
fi

# The gate's own verdict (2026-12-02): every step and every lane ended 0, or the gate does not. Until
# this, the script's exit code was its last command's (the lane map's), so "exit 0" said nothing.
bad=()
for f in "$L"/steps.rc "$L"/*.rc(N); do
  [ -f "$f" ] || continue
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    [[ "$line" == *=0 ]] || bad+=("$line")
  done <"$f"
done
for n in "${lanes_run[@]}"; do
  [ -f "$L/$n.rc" ] || bad+=("e2e-$n=never finished")
done
bad=(${(u)bad})
if (( ${#bad} )); then
  say "THE GATE FAILED: ${bad[*]}"
  exit 1
fi
if [ "$lanes_only" = 1 ]; then
  say "the lanes passed: every build and every lane ended 0 (GATE_LANES_ONLY=1: the check did not run, so this is not a gate pass)"
  exit 0
fi
if [ -n "$simulate" ]; then
  say "the simulation passed: every run's sleep ended 0 (no check, build or lane ran, so this is not a gate pass)"
  exit 0
fi
say "the gate passed: every step and every lane ended 0"
exit 0
