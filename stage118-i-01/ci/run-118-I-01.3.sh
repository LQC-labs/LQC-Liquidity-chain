#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")" && pwd)
report=${1:?Usage: bash run-118-I-01.3.sh NEW_REPORT_DIR [PINNED_DOWNLOAD_DIR]}
downloads=${2:-}
[[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || { echo 'Linux x86_64 (or WSL2) required' >&2; exit 2; }
[[ ! -e "$report" ]] || { echo 'Report directory already exists' >&2; exit 2; }
mkdir -p "$report"
report=$(cd "$report" && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
# Baseline and runner manifests are verified before copying or executing code.
(cd "$root" && sha256sum -c SHA256SUMS && sha256sum -c RUNNER_SHA256SUMS) | tee "$report/input-integrity.log"
cp -a "$root/stage118-i-01" "$work/project"
# Avoid environment-supplied RPC, secrets, or Foundry overrides.
clean=(env -i PATH="$PATH" HOME="$work/home" LANG=C LC_ALL=C)
mkdir -p "$work/home"
if [[ -n "$downloads" ]]; then downloads=$(cd "$downloads" && pwd); fi
"${clean[@]}" bash "$root/install-tools.sh" "$work/tools" "$downloads" 2>&1 | tee "$report/install.log"
forge="$work/tools/forge"; solc="$work/tools/solc"
"${clean[@]}" "$forge" build --root "$work/project" --offline --use "$solc" --sizes 2>&1 | tee "$report/build.log"
# Only nine authored tests. Foundry runs in its local EVM (no RPC / broadcast).
"${clean[@]}" "$forge" test --root "$work/project" --offline --use "$solc" --match-contract '^DualCreatorGateTest$' --json > "$report/forge-tests.json" 2> "$report/forge-tests.stderr.log"
python3 "$root/verify_results.py" "$report/forge-tests.json" "$work/project/out" > "$report/result.json"
cat "$report/result.json"
