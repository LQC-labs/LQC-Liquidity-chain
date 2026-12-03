#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/project" "$work/home"
cp -a "$root/stage118-i-01/src" "$root/stage118-i-01/test" "$root/stage118-i-01/foundry.toml" "$work/project/"
clean=(env -i PATH="$PATH" HOME="$work/home" LANG=C LC_ALL=C)
"${clean[@]}" bash "$root/stage118-i-01/ci/install-tools.sh" "$work/tools"
"${clean[@]}" "$work/tools/forge" test --root "$work/project" --offline --use "$work/tools/solc" --match-contract '^DeadlineBoundaryTest$' --match-test '^testDeadline' --json > "$work/results.json"
python3 "$root/stage118-i-01/ci/verify-deadlines.py" "$work/results.json"
