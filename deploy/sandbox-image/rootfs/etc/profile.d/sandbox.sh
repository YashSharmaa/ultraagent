# The code machine's login environment (decision HX55). eve runs every command
# as `bash -lc`, so this runs before each one: it stays quick and prints nothing.

# Debian's /etc/profile resets PATH for every login shell, which drops the
# image's own: put our tools, the venv's Python and FFmpeg back in front.
case ":${PATH}:" in
  *:/opt/sandbox/venv/bin:*) ;;
  *) PATH="/opt/sandbox/bin:/opt/sandbox/venv/bin:/opt/ffmpeg/bin:${PATH}" ;;
esac
export PATH

# Threads follow the machine's CPU quota, not the host's count (SR4): under
# gVisor a 1-CPU machine can report the host's CPUs, and every library would
# start that many threads. The runner passes SANDBOX_CPUS when it creates the
# machine; failing that, the cgroup's quota; failing that, nproc.
# The runner sets OMP_NUM_THREADS and its siblings from the quota itself
# (core/ports/compute.ts, threadVariablesFor); that wins when present.
if [ -z "${SANDBOX_THREADS:-}" ]; then
  _sandbox_cpus="${SANDBOX_CPUS:-${OMP_NUM_THREADS:-}}"
  if [ -z "$_sandbox_cpus" ] && [ -r /sys/fs/cgroup/cpu.max ]; then
    read -r _sandbox_quota _sandbox_period < /sys/fs/cgroup/cpu.max 2>/dev/null || true
    case "${_sandbox_quota:-max}:${_sandbox_period:-}" in
      max:* | *:) ;;
      *[!0-9:]*) ;;
      *) [ "$_sandbox_period" -gt 0 ] &&
           _sandbox_cpus=$(( (_sandbox_quota + _sandbox_period - 1) / _sandbox_period )) ;;
    esac
  fi
  case "$_sandbox_cpus" in
    *.*) # a fraction rounds up: 1.5 CPUs run 2 threads
      _sandbox_whole="${_sandbox_cpus%%.*}"
      _sandbox_cpus=$(( ${_sandbox_whole:-0} + 1 )) ;;
  esac
  case "$_sandbox_cpus" in
    '' | *[!0-9]*) _sandbox_cpus=$(nproc 2>/dev/null || echo 1) ;;
  esac
  [ "$_sandbox_cpus" -ge 1 ] 2>/dev/null || _sandbox_cpus=1
  SANDBOX_THREADS="$_sandbox_cpus"
  unset _sandbox_cpus _sandbox_quota _sandbox_period _sandbox_whole
fi
export SANDBOX_THREADS
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-$SANDBOX_THREADS}"
export OPENBLAS_NUM_THREADS="${OPENBLAS_NUM_THREADS:-$SANDBOX_THREADS}"
export MKL_NUM_THREADS="${MKL_NUM_THREADS:-$SANDBOX_THREADS}"
export NUMBA_NUM_THREADS="${NUMBA_NUM_THREADS:-$SANDBOX_THREADS}"
export POLARS_MAX_THREADS="${POLARS_MAX_THREADS:-$SANDBOX_THREADS}"
export RAYON_NUM_THREADS="${RAYON_NUM_THREADS:-$SANDBOX_THREADS}"
export NUMEXPR_MAX_THREADS="${NUMEXPR_MAX_THREADS:-$SANDBOX_THREADS}"
# DuckDB reads no variable of its own: python/sitecustomize.py applies this one.
export DUCKDB_THREADS="${DUCKDB_THREADS:-$SANDBOX_THREADS}"
export OMP_THREAD_LIMIT="${OMP_THREAD_LIMIT:-$SANDBOX_THREADS}"

# Everything a program caches goes to /tmp, which dies with the machine; the
# root and the home folder are read-only. Matplotlib's font list was built with
# the image, so the first chart on a new machine does not rebuild it.
if [ ! -e "${MPLCONFIGDIR:-/tmp/.config/matplotlib}" ] && [ -d /opt/sandbox/mplcache ]; then
  mkdir -p "${MPLCONFIGDIR:-/tmp/.config/matplotlib}" 2>/dev/null &&
    cp /opt/sandbox/mplcache/*.json "${MPLCONFIGDIR:-/tmp/.config/matplotlib}/" 2>/dev/null
fi
umask 022
