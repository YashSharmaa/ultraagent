#!/usr/bin/env bash
# One Semgrep scan as the security scans run it (decision EV12):
#   .github/semgrep/scan.sh <folder to scan> <results.json>
# with SEMGREP_IMAGE (the engine, by digest) and SEMGREP_RULES (a checkout of semgrep-rules at
# SEMGREP_RULES_COMMIT) in the environment. The engine runs with no network, so nothing it reads
# leaves the machine and nothing it does depends on a server; it reports no metrics and checks for
# no new version. It reads the rule files `scan:semgrep configs` lists, after that checks their
# licence, and our own rules beside them. A finding does not fail this: `scan:semgrep` reads the
# results, so the planted check and the triage can each judge them.
set -euo pipefail

target=$(cd "$1" && pwd)
results="$2"
repo=$(cd "$(dirname "$0")/../.." && pwd)
out=$(mktemp -d)
# The engine writes its results here as the user it runs as, whose number need not match this
# folder's owner where a VM maps users; the folder is the run's own and holds only the results.
chmod 0777 "$out"

# A refused licence or a missing file stops here, before anything is scanned with fewer rules.
listed=$(node --experimental-strip-types "$repo/scripts/semgrep-gate.ts" configs "$SEMGREP_RULES")
configs=()
while IFS= read -r file; do configs+=("--config=/rules/$file"); done <<< "$listed"

docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$target:/src:ro" -v "$SEMGREP_RULES:/rules:ro" \
  -v "$repo/.github/semgrep:/project:ro" -v "$out:/out" -w /src \
  "$SEMGREP_IMAGE" \
  semgrep scan --metrics=off --disable-version-check --no-git-ignore --oss-only \
  "${configs[@]}" --config=/project/project.yml \
  --json --output /out/results.json --timeout 30 . ||
  test -s "$out/results.json"

mv "$out/results.json" "$results"
rmdir "$out"
