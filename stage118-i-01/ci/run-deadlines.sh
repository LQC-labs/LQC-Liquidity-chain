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
# Confirm the exercised Gate is byte-for-byte identical to both tracked original sources.
cmp "$root/stage118-i-01/test/LQCPayoutGate.sol" "$root/audit/system-e2e-32/src/creator/LQCPayoutGate.sol"
cmp "$root/stage118-i-01/test/LQCPayoutGate.sol" "$root/lqc-system-e2e-32-stage117-e-15/src/creator/LQCPayoutGate.sol"
printf '%s  %s\n' d64a2e10bd365abfbfe736814a24c8d6358bfb867543373e4b3f6e54808498b1 "$root/stage118-i-01/test/LQCPayoutGate.sol" | sha256sum -c -
status=0
"${clean[@]}" "$work/tools/forge" test --root "$work/project" --offline --use "$work/tools/solc" --match-contract '^GatePolicyTest$' --match-test '^testGate' --json > "$work/gate-policy.json" 2> "$work/gate-policy.stderr" || status=$?
if (( status != 0 )); then
  cat "$work/gate-policy.stderr" >&2
  cat "$work/gate-policy.json"
  exit "$status"
fi
python3 - "$work/gate-policy.json" <<'PY'
import json, sys
from pathlib import Path
data=json.loads(Path(sys.argv[1]).read_text())
expected=set(["testGateConsumedCannotReissue()","testGateStaleEpochCannotReissue()","testGateStalePolicyCannotReissue()","testGateUnauthorizedReissuePreservesPermit()","testGateAuthorizedRenewalBoundedPerIssue()","testGateRecoveryRequiresFreshPermit()","testGateLegacySpaceIndependent()","testGateFailedConsumePreservesPermitAndNonce()"])
if len(data)!=1 or not next(iter(data)).endswith(":GatePolicyTest"):
    raise SystemExit("Unexpected Gate policy suite")
rows=next(iter(data.values()))["test_results"]
if set(rows)!=expected or any(row.get("status")!="Success" for row in rows.values()):
    raise SystemExit("Gate policy result mismatch")
print(json.dumps({"stage":"118-I-01.3-A-4.2.3","pass":len(rows),"fail":0,"cases":sorted(rows),"renewalPolicy":"unchanged; per-issue lifetime only","liveDeployment":"NOT_RUN"}))
PY
