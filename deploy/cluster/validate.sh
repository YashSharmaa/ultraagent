#!/bin/sh
# Validates every manifest under deploy/cluster against the Kubernetes API of each DOKS release that
# can still create a cluster (decision DK10). It renders each cell's overlay with kustomize, on this
# machine and against no cluster, then checks every object with kubeconform (Apache-2.0), strict:
# a field the API does not have is an error, and so is an object it has no schema for. The bare
# files are checked too, so a file no overlay reaches cannot go stale.
#
#   deploy/cluster/validate.sh                 every cell, on 1.35.10, 1.36.6 and 1.37.2
#   deploy/cluster/validate.sh in-1            one cell
#   KUBERNETES_VERSIONS="1.37.2" deploy/cluster/validate.sh
#
# Needs `kubectl` (for its kustomize) and `kubeconform`. kubeconform fetches each release's schemas
# from github.com/yannh/kubernetes-json-schema the first time, into KUBECONFORM_CACHE. It reads
# no kubeconfig and talks to no cluster.
set -eu

cd "$(dirname "$0")/../.."
cluster=deploy/cluster
versions=${KUBERNETES_VERSIONS:-1.35.10 1.36.6 1.37.2}
cache=${KUBECONFORM_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/kubeconform}

for tool in kubectl kubeconform; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "$tool is not installed: brew install $tool" >&2
    exit 1
  }
done

if [ "$#" -gt 0 ]; then
  cells="$*"
else
  cells=""
  for file in deploy/cells/*.conf; do
    name=${file##*/}
    cells="$cells ${name%.conf}"
  done
fi

mkdir -p "$cache"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

failed=0
checked=0
# Every object is checked; none may be skipped for want of a schema.
check() {
  label=$1
  shift
  for version in $versions; do
    summary=$(kubeconform -strict -summary -kubernetes-version "$version" -cache "$cache" "$@" 2>&1) || {
      printf '%s\n' "$summary" >&2
      echo "FAIL $label on $version" >&2
      failed=1
      continue
    }
    line=$(printf '%s\n' "$summary" | tail -n 1)
    case "$line" in
      *"Invalid: 0, Errors: 0, Skipped: 0"*)
        echo "ok   $label on $version: ${line#Summary: }"
        checked=$((checked + 1))
        ;;
      *)
        printf '%s\n' "$summary" >&2
        echo "FAIL $label on $version" >&2
        failed=1
        ;;
    esac
  done
}

# The bare files, each as written.
for file in "$cluster"/base/*.yaml "$cluster"/logs/*.yaml "$cluster"/node/*.yaml; do
  case "$file" in */kustomization.yaml) continue ;; esac
  check "$file" "$file"
done

# Each cell as it would be applied.
for cell in $cells; do
  [ -f "deploy/cells/$cell.conf" ] || {
    echo "There is no cell $cell." >&2
    exit 2
  }
  kubectl kustomize --load-restrictor LoadRestrictionsNone "$cluster/cells/$cell" \
    >"$work/$cell.yaml"
  check "cell $cell ($(grep -c '^kind:' "$work/$cell.yaml") objects)" "$work/$cell.yaml"
done

if [ "$failed" -ne 0 ]; then
  echo "Some manifests do not validate. See above." >&2
  exit 1
fi
echo "All valid: $checked checks, on Kubernetes $versions."
