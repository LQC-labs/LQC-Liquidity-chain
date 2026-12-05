#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
forge=${FORGE_BIN:-forge}
anvil=${ANVIL_BIN:-anvil}
etcd=${ETCD_BIN:-etcd}
options=()
if [[ -n ${SOLC_BIN:-} ]]; then options=(--use "$SOLC_BIN"); fi
[[ $("$forge" --version) == *1.7.1* && $("$anvil" --version) == *1.7.1* ]]
[[ $("$etcd" --version) == *'etcd Version: 3.7.4'* ]]
node -e 'if(require("../../dex/node_modules/ethers/package.json").version!=="6.17.0" || !require("node:sqlite").DatabaseSync) process.exit(1)'
python3 -c 'import cryptography'
export LQC_A06_SOURCE
LQC_A06_SOURCE=$(realpath ..)
export PYTHONPATH="$LQC_A06_SOURCE/a06-3:$LQC_A06_SOURCE/a05-5-5:$LQC_A06_SOURCE/a05-5-5/original"
if [[ ${1:-} != --artifacts-ready ]]; then
mkdir -p ../build/.generated/gasless/{src,test} .local
cp -a ../../lqc-system-e2e-32-stage117-e-15/src/. ../build/.generated/gasless/src/
cp -a ../../lqc-system-e2e-32-stage117-e-15/test/. ../build/.generated/gasless/test/
cp ../../lqc-system-e2e-32-stage118-e-04/src/LQCReceiptInclusion.sol ../build/.generated/gasless/src/
(
  cd ../build
  "$forge" build --offline "${options[@]}" --extra-output storageLayout -- ../a05-4-3/src/CreatorSpaceVault.sol ../a05-4-3/test/CrossVaultObligation.t.sol
  FOUNDRY_PROFILE=fixtures "$forge" build --offline "${options[@]}" ../../stage118-g-02/test/CreatorIntegration.t.sol ../../stage118-g-02/test/ServiceRevenueProof.t.sol
)
fi
"$forge" build --offline "${options[@]}"
node measurements.mjs
port=${LQC_A067_PORT:-19760}
localdir=$(mktemp -d .local/run.XXXXXX)
"$anvil" --host 127.0.0.1 --port "$port" --chain-id 31337 --silent > "$localdir/anvil.log" 2>&1 &
anvil_pid=$!
export LQC_A067_ETCD="http://127.0.0.1:$((port+1))"
peer="http://127.0.0.1:$((port+2))"
"$etcd" --name a067 --data-dir "$localdir/etcd" --listen-client-urls "$LQC_A067_ETCD" --advertise-client-urls "$LQC_A067_ETCD" \
  --listen-peer-urls "$peer" --initial-advertise-peer-urls "$peer" --initial-cluster "a067=$peer" > "$localdir/etcd.log" 2>&1 &
etcd_pid=$!
trap 'kill "$anvil_pid" "$etcd_pid" 2>/dev/null || true; wait "$anvil_pid" "$etcd_pid" 2>/dev/null || true' EXIT
for _ in {1..100}; do
  kill -0 "$anvil_pid" "$etcd_pid"
  if curl -fsS --max-time 1 "http://127.0.0.1:$port" -H 'Content-Type: application/json' \
      --data '{"jsonrpc":"2.0","method":"web3_clientVersion","params":[],"id":1}' >/dev/null 2>&1 &&
     curl -fsS --max-time 1 "$LQC_A067_ETCD/health" >/dev/null 2>&1; then
    node integration.test.mjs "http://127.0.0.1:$port"
    exit
  fi
  sleep 0.1
done
exit 1
