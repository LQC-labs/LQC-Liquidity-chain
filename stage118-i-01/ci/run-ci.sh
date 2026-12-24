#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
report=${1:?report directory required}
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cp -a "$root/stage118-i-01/ci/." "$work/"
mkdir "$work/stage118-i-01"
cp -a "$root/stage118-i-01/src" "$root/stage118-i-01/test" "$root/stage118-i-01/foundry.toml" "$work/stage118-i-01/"
if [[ $# == 2 ]]; then
  bash "$work/run-118-I-01.3.sh" "$report" "$2"
else
  bash "$work/run-118-I-01.3.sh" "$report"
fi
