#!/usr/bin/env bash
set -euo pipefail
checkout=$(cd "$1" && pwd)
tools=$(cd "$2" && pwd)
scratch=$(mktemp -d)
pid=
cleanup() {
  local status=$?
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  if (( status != 0 )) && [[ -f "$scratch/anvil.log" ]]; then
    tail -n 30 "$scratch/anvil.log"
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
python3 "$checkout/stage118-h-02/ci/materialize.py" "$checkout" "$scratch/work"
for project in stage118-g-02 stage118-g-02-4; do
  "$tools/forge" build --root "$scratch/work/$project" --offline --use "$tools/solc"
done
# Recheck affected integration and exact ERC-1271 inventory.
"$tools/forge" test --root "$scratch/work/stage118-g-02" --offline --use "$tools/solc" --match-contract '^CreatorIntegrationTest$'
"$tools/forge" test --root "$scratch/work/stage118-g-02" --offline --use "$tools/solc" --match-contract '^ERC1271ReturnTest$' --match-test '^testFormat' --json > "$scratch/erc1271.json"
python3 - "$scratch/erc1271.json" <<'PY'
import json, sys
from pathlib import Path
data = json.loads(Path(sys.argv[1]).read_text())
expected = set(["testFormatCanonical()","testFormatWrongMagic()","testFormatEmpty()","testFormatFourBytes()","testFormatDirtyPadding()","testFormatRevert()","testFormatThirtyOneBytes()","testFormatTrailingData()","testFormatEOA()"])
if len(data) != 1 or not next(iter(data)).endswith(":ERC1271ReturnTest"):
    raise SystemExit("Unexpected ERC1271 suite")
rows = next(iter(data.values()))["test_results"]
if set(rows) != expected or any(row.get("status") != "Success" for row in rows.values()):
    raise SystemExit("ERC1271 result mismatch")
print(json.dumps({"stage":"118-I-01.3-A-3.1","pass":len(rows),"fail":0,"cases":sorted(rows)}))
PY
"$tools/forge" test --root "$scratch/work/stage118-g-02" --offline --use "$tools/solc" --match-contract '^CreatorTimeBoundaryTest$' --match-test '^testTime' --json > "$scratch/time.json"
python3 - "$scratch/time.json" <<'PY'
import json, sys
from pathlib import Path
data = json.loads(Path(sys.argv[1]).read_text())
expected = set(["testTimeQuoteFuture()","testTimeQuoteZeroTimestamp()","testTimeQuoteAgeZero()","testTimeQuoteAge119()","testTimeQuoteAge120()","testTimeQuoteAge121()","testTimePayoutBefore()","testTimePayoutEqual()","testTimePayoutAfter()"])
if len(data) != 1 or not next(iter(data)).endswith(":CreatorTimeBoundaryTest"):
    raise SystemExit("Unexpected time suite")
rows = next(iter(data.values()))["test_results"]
if set(rows) != expected or any(row.get("status") != "Success" for row in rows.values()):
    raise SystemExit("Time boundary result mismatch")
print(json.dumps({"stage":"118-I-01.3-A-3.4","pass":len(rows),"fail":0,"cases":sorted(rows)}))
PY
"$tools/forge" test --root "$scratch/work/stage118-g-02-4" --offline --use "$tools/solc" --match-contract '^RelayTimeBoundaryTest$' --json > "$scratch/relay-time.json"
python3 - "$scratch/relay-time.json" <<'PY'
import json, sys
from pathlib import Path
data = json.loads(Path(sys.argv[1]).read_text())
expected = set(["testRelayCreatorBefore()","testRelayCreatorEqual()","testRelayCreatorAfter()","testRelayLaunchBefore()","testRelayLaunchEqual()","testRelayLaunchAfter()"])
if len(data) != 1 or not next(iter(data)).endswith(":RelayTimeBoundaryTest"):
    raise SystemExit("Unexpected relay time suite")
rows = next(iter(data.values()))["test_results"]
if set(rows) != expected or any(row.get("status") != "Success" for row in rows.values()):
    raise SystemExit("Relay time result mismatch")
print(json.dumps({"stage":"118-I-01.3-A-3.4-relay","pass":len(rows),"fail":0,"cases":sorted(rows)}))
PY
"$tools/forge" test --root "$scratch/work/stage118-g-02" --offline --use "$tools/solc" --match-contract '^CreatorPriceGuardTest$' --json > "$scratch/price-guard.json"
python3 - "$scratch/price-guard.json" <<'PY'
import json, sys
from pathlib import Path
data = json.loads(Path(sys.argv[1]).read_text())
expected = set(["testPriceCanonicalUnits()","testPriceConservativeAndOldest()","testPriceWrongFeed()","testPriceWrongAssetDecimals()","testPriceWrongPriceDecimals()","testPriceWrongAsset()","testPriceConfigChange()","testPriceFuture()","testPriceStale()","testPriceSkew()","testPriceDeviation()","testPriceZero()","testPriceAgeBoundary()"])
if len(data) != 1 or not next(iter(data)).endswith(":CreatorPriceGuardTest"):
    raise SystemExit("Unexpected price guard suite")
rows = next(iter(data.values()))["test_results"]
if set(rows) != expected or any(row.get("status") != "Success" for row in rows.values()):
    raise SystemExit("Price guard result mismatch")
print(json.dumps({"stage":"118-I-01.3-A-4.2.1","pass":len(rows),"fail":0,"cases":sorted(rows),"providerCertification":"NOT_RUN"}))
PY
"$tools/forge" test --root "$scratch/work/stage118-g-02" --offline --use "$tools/solc" --match-contract '^CreatorPreviewTest$' --match-test '^testPreview' --json > "$scratch/preview.json"
python3 - "$scratch/preview.json" <<'PY'
import json, sys
from pathlib import Path
data=json.loads(Path(sys.argv[1]).read_text())
expected=set(["testPreviewValidReadOnly()","testPreviewRevokedBeforeExecution()","testPreviewNonceAdvancedBeforeExecution()","testPreviewGateEpochChangedBeforeExecution()","testPreviewDeadlineElapsedBeforeExecution()","testPreviewAdapterMapsInvalidRequest()"])
if len(data)!=1 or not next(iter(data)).endswith(":CreatorPreviewTest"):
    raise SystemExit("Unexpected preview suite")
rows=next(iter(data.values()))["test_results"]
if set(rows)!=expected or any(row.get("status")!="Success" for row in rows.values()):
    raise SystemExit("Preview result mismatch")
print(json.dumps({"stage":"118-I-01.3-A-4.2.2","pass":len(rows),"fail":0,"cases":sorted(rows)}))
PY
node --test "$checkout/stage118-g-02-4/test/relay-preflight.test.mjs"
"$tools/forge" test --root "$scratch/work/stage118-g-02" --offline --use "$tools/solc" --match-contract '^CreatorGuardIntegrationTest$' --json > "$scratch/guard-integration.json" || { cat "$scratch/guard-integration.json"; exit 1; }
python3 - "$scratch/guard-integration.json" <<'PY'
import json,sys
from pathlib import Path
d=json.loads(Path(sys.argv[1]).read_text())
expected=set(["testIntegratedGuardValidPayout()","testIntegratedGuardStaleBlocksSponsorNotDirectPayout()","testIntegratedGuardDeviationPreservesAccounting()","testIntegratedGuardConservativeMinimum()","testIntegratedGuardHoldAfterValidation()","testIntegratedGuardRevokedAfterValidation()"])
if len(d)!=1 or not next(iter(d)).endswith(":CreatorGuardIntegrationTest"): raise SystemExit("Unexpected integration suite")
rows=next(iter(d.values()))["test_results"]
if set(rows)!=expected or any(v.get("status")!="Success" for v in rows.values()): raise SystemExit("Integration mismatch")
gas={}
for k,v in rows.items():
    try: amount=v["kind"]["Unit"]["gas"]
    except (KeyError,TypeError): raise SystemExit("Missing Foundry Unit gas: "+k)
    if type(amount) is not int or amount<=0: raise SystemExit("Invalid Foundry Unit gas: "+k)
    gas[k]=amount
print(json.dumps({"stage":"118-I-01.3-A-4.3.1","pass":len(rows),"fail":0,"testGasUsed":gas,"gasScope":"whole unit test, not isolated production transaction"}))
PY
python3 "$checkout/stage118-h-02/ci/verify-creator-sizes.py" "$scratch/work/stage118-g-02/out"
"$tools/forge" test --root "$scratch/work/stage118-g-02" --offline --use "$tools/solc" --match-contract '^CreatorAuthenticatedFeedTest$' --json > "$scratch/feed-auth.json" || { cat "$scratch/feed-auth.json"; exit 1; }
python3 - "$scratch/feed-auth.json" <<'PY'
import json,sys
from pathlib import Path
d=json.loads(Path(sys.argv[1]).read_text())
expected=set(["testFeedDirectNormalization()","testFeedProxyAndGuard()","testFeedProxyUpgradeSameOuterCode()","testFeedUnderlyingCodeChanged()","testFeedForgedProxyTimestamp()","testFeedOldTimestampPreservedAndRejected()","testFeedFutureRejectedByGuard()","testFeedInvalidRound()","testFeedNegativeAnswer()","testFeedWrongAsset()","testFeedTokenDecimalsChanged()","testFeedDescriptionChanged()","testFeedDecimalsChanged()","testFeedBadExpectedHash()","testFeedMaxNormalizedAnswer()","testFeedRawRoundOverflowRejected()","testFeedMaxRawRoundAccepted()","testFeedZeroAnswerRejected()"])
if len(d)!=1 or not next(iter(d)).endswith(":CreatorAuthenticatedFeedTest"): raise SystemExit("Unexpected feed suite")
rows=next(iter(d.values()))["test_results"]
if set(rows)!=expected or any(v.get("status")!="Success" for v in rows.values()): raise SystemExit("Feed verification mismatch")
print(json.dumps({"stage":"118-I-01.3-A-4.4.2","pass":len(rows),"fail":0,"providerCertification":"NOT_RUN"}))
PY
"$tools/forge" test --root "$scratch/work/stage118-g-02" --offline --use "$tools/solc" --match-contract '^TimeGuardTest$' --fuzz-runs 512 --json > "$scratch/time-guard.json" || { cat "$scratch/time-guard.json"; exit 1; }
python3 - "$scratch/time-guard.json" <<'PY'
import json,sys
from pathlib import Path
d=json.loads(Path(sys.argv[1]).read_text())
expected=set(["testTimeGuardFreshBoundaries()","testTimeGuardZeroFutureAndUnderflow()","testTimeGuardExclusiveExpiry()","testTimeGuardInclusiveDeadline()","testTimeGuardPermitLifetime()","testTimeGuardMaxInteger()","testTimeGuardSkewSymmetric()","testTimeGuardBothStaleDespiteAgreement()","testTimeGuardSameSecondNotReplayProtection()","testFuzzTimeGuardEquivalentPredicates(uint256,uint256,uint256,uint256,uint256)"])
if len(d)!=1 or not next(iter(d)).endswith(":TimeGuardTest"): raise SystemExit("Unexpected Time Guard suite")
rows=next(iter(d.values()))["test_results"]
if set(rows)!=expected or any(v.get("status")!="Success" for v in rows.values()): raise SystemExit("Time Guard verification mismatch")
print(json.dumps({"stage":"118-I-01.3-A-4.4.3.2","pass":len(rows),"fail":0,"cases":sorted(rows),"scope":"pure predicates only"}))
PY
"$tools/forge" test --root "$scratch/work/stage118-g-02" --offline --use "$tools/solc" --match-contract '^ReviewedCreatorQuoteTest$' --match-test '^testReviewed' --json > "$scratch/reviewed-quote.json" || { cat "$scratch/reviewed-quote.json"; exit 1; }
python3 - "$scratch/reviewed-quote.json" <<'PY'
import json,sys
from pathlib import Path
d=json.loads(Path(sys.argv[1]).read_text())
expected=set(["testReviewedValidQuote()","testReviewedWrongGuardHash()","testReviewedWrongConfig()","testReviewedMissingEvidence()","testReviewedDirectAndProxySameUnderlying()","testReviewedTwoProxiesSameUnderlying()","testReviewedBothStale()","testReviewedChangedUnderlying()"])
if len(d)!=1 or not next(iter(d)).endswith(":ReviewedCreatorQuoteTest"): raise SystemExit("Unexpected reviewed quote suite")
rows=next(iter(d.values()))["test_results"]
if set(rows)!=expected or any(v.get("status")!="Success" for v in rows.values()): raise SystemExit("Reviewed quote mismatch")
print(json.dumps({"stage":"118-I-01.3-A-4.4.3.3","pass":len(rows),"fail":0,"providerCertification":"NOT_RUN","registryEnforcement":"NOT_RUN"}))
PY
"$tools/forge" test --root "$scratch/work/stage118-g-02" --offline --use "$tools/solc" --match-contract '^CreatorQuoteApprovalTest$' --match-test '^testApproval' --json > "$scratch/quote-approval.json" || { cat "$scratch/quote-approval.json"; exit 1; }
python3 - "$scratch/quote-approval.json" <<'PY'
import json,sys
from pathlib import Path
d=json.loads(Path(sys.argv[1]).read_text())
expected=set(["testApprovalValidQuote()","testApprovalRejectsOtherDeployment()","testApprovalRejectsUnreviewedQuote()","testApprovalWrongEvidence()","testApprovalWrongRuntimeHash()","testApprovalRevocationBlocksQuote()","testApprovalWrongAsset()"])
if len(d)!=1 or not next(iter(d)).endswith(":CreatorQuoteApprovalTest"): raise SystemExit("Unexpected quote approval suite")
rows=next(iter(d.values()))["test_results"]
if set(rows)!=expected or any(v.get("status")!="Success" for v in rows.values()): raise SystemExit("Quote approval mismatch")
print(json.dumps({"stage":"118-I-01.3-A-4.4.3.3.1","pass":len(rows),"fail":0,"registryEnforcement":"NOT_RUN"}))
PY
"$tools/forge" test --root "$scratch/work/stage118-g-02" --offline --use "$tools/solc" \
  --match-contract '^CreatorSponsoredRouteTest$'
"$tools/forge" test --root "$scratch/work/stage118-g-02" --offline --use "$tools/solc" --match-contract '^ServiceRevenueLedgerTest$' --json > "$scratch/service-revenue.json" || { cat "$scratch/service-revenue.json"; exit 1; }
python3 - "$scratch/service-revenue.json" <<'PY'
import json,sys
from pathlib import Path
d=json.loads(Path(sys.argv[1]).read_text())
expected=set(["testRevenuePendingNotCounted()","testRevenueConfirmedNet()","testRevenueDuplicateChangedAttribution()","testRevenueRepeatDistinctEvent()","testRevenueRejectedCannotReuse()","testRevenueReviewReplay()","testRevenueReporterCannotApprove()","testRevenueFinanceCannotReport()","testRevenueNoPositiveNet()","testRevenueMissingEvidence()"])
if len(d)!=1 or not next(iter(d)).endswith(":ServiceRevenueLedgerTest"): raise SystemExit("Unexpected revenue suite")
rows=next(iter(d.values()))["test_results"]
if set(rows)!=expected or any(v.get("status")!="Success" for v in rows.values()): raise SystemExit("Revenue test mismatch")
print(json.dumps({"stage":"118-I-01.4.1-B","pass":len(rows),"fail":0,"liveRevenueProof":"NOT_RUN","vaultIntegration":"NOT_RUN"}))
PY
"$tools/forge" test --root "$scratch/work/stage118-g-02" --offline --use "$tools/solc" --match-contract '^CreatorRevenueAllocationTest$' --json > "$scratch/revenue-allocation.json" || { cat "$scratch/revenue-allocation.json"; exit 1; }
python3 - "$scratch/revenue-allocation.json" <<'PY'
import json,sys
from pathlib import Path
d=json.loads(Path(sys.argv[1]).read_text())
expected=set(["testAllocationConfirmedSplit()","testAllocationRepeatedRevenue()","testAllocationPendingBlocked()","testAllocationNoPolicy()","testAllocationDuplicateBlocked()","testAllocationPolicyCannotReplace()","testAllocationModifiedProposalBlocked()","testAllocationExcessRateBlocked()","testAllocationRoundingConservesNet()","testAllocationMaxNetNoOverflow()","testAllocationCanonicalAllocatorOnly()","testAllocationCannotRebind()","testAllocationPendingRefundBlocks()","testAllocationApprovedRefundReducesNet()","testAllocationRejectedRefundPreservesNet()","testAllocationRefundAfterConsumptionBlocked()","testAllocationRefundExceedsNetBlocked()","testAllocationRefundEvidenceReplayBlocked()","testAllocationFullRefundBlocked()"])
if len(d)!=1 or not next(iter(d)).endswith(":CreatorRevenueAllocationTest"): raise SystemExit("Unexpected allocation suite")
rows=next(iter(d.values()))["test_results"]
if set(rows)!=expected or any(v.get("status")!="Success" for v in rows.values()): raise SystemExit("Allocation mismatch")
print(json.dumps({"stage":"118-I-01.4.1-C/D","pass":len(rows),"fail":0,"newCases":9,"vaultIntegration":"NOT_RUN"}))
PY
"$tools/forge" test --root "$scratch/work/stage118-g-02" --offline --use "$tools/solc" --match-contract '^CreatorRevenueVaultTest$' --match-test '^testRevenueVault' --json > "$scratch/revenue-vault.json" || { cat "$scratch/revenue-vault.json"; exit 1; }
python3 - "$scratch/revenue-vault.json" <<'PY'
import json,sys
from pathlib import Path
d=json.loads(Path(sys.argv[1]).read_text())
expected=set(["testRevenueVaultExactFundedPayout()","testRevenueVaultNoEventFundingBlocked()","testRevenueVaultLegacyConfirmationBlocked()","testRevenueVaultDuplicateFundingBlocked()","testRevenueVaultDuplicateConfirmationBlocked()","testRevenueVaultUnallocatedBlocked()","testRevenueVaultNoRoleBypass()","testRevenueVaultCannotBindWithOutstanding()"])
if len(d)!=1 or not next(iter(d)).endswith(":CreatorRevenueVaultTest"): raise SystemExit("Unexpected revenue vault suite")
rows=next(iter(d.values()))["test_results"]
if set(rows)!=expected or any(v.get("status")!="Success" for v in rows.values()): raise SystemExit("Revenue vault mismatch")
print(json.dumps({"stage":"118-I-01.4.1-E","pass":len(rows),"fail":0,"liveRevenueProof":"NOT_RUN","postAllocationRefund":"BLOCKED"}))
PY
"$tools/forge" test --root "$scratch/work/stage118-g-02" --offline --use "$tools/solc" --match-contract '^ServiceRevenueProofTest$' --json > "$scratch/revenue-proof.json" || { cat "$scratch/revenue-proof.json"; exit 1; }
python3 - "$scratch/revenue-proof.json" <<'PY'
import json,sys
from pathlib import Path
d=json.loads(Path(sys.argv[1]).read_text())
expected=set(["testRevenueProofDecodeValid()","testRevenueProofWrongEmitter()","testRevenueProofWrongEvent()","testRevenueProofFailedReceipt()","testRevenueProofInvalidAssetPadding()","testRevenueProofZeroAmount()","testRevenueProofWrongLogIndex()","testRevenueProofUnconfirmedBlock()","testRevenueProofMissingCanonicalHash()"])
if len(d)!=1 or not next(iter(d)).endswith(":ServiceRevenueProofTest"): raise SystemExit("Unexpected revenue proof suite")
rows=next(iter(d.values()))["test_results"]
if set(rows)!=expected or any(v.get("status")!="Success" for v in rows.values()): raise SystemExit("Revenue proof mismatch")
print(json.dumps({"stage":"118-I-01.4.2-A","pass":len(rows),"fail":0,"realReceiptE2E":"NOT_RUN","ledgerIntegration":"NOT_RUN"}))
PY
port=18628
endpoint="http://127.0.0.1:$port"
"$tools/anvil" --host 127.0.0.1 --port "$port" --chain-id 97 --hardfork shanghai --quiet > "$scratch/anvil.log" 2>&1 &
pid=$!
for (( tries=0; tries<50; tries++ )); do
  kill -0 "$pid"
  if curl -fsS --max-time 1 "$endpoint" -H 'Content-Type: application/json' \
      -d '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}' >/dev/null 2>&1; then
    node "$scratch/work/smoke.mjs" "$endpoint"
    node "$scratch/work/stage118-g-02/test/creator-sponsored-proof.mjs" "$endpoint"
    node "$scratch/work/stage118-g-02/test/service-revenue-proof.mjs" "$endpoint"
    exit
  fi
  sleep 0.1
done
exit 1
