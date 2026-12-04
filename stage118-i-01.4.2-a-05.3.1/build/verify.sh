#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"

forge=${FORGE_BIN:-forge}
anvil=${ANVIL_BIN:-anvil}
solc=${SOLC_BIN:-}
forge_version=$("$forge" --version)
anvil_version=$("$anvil" --version)
[[ "$forge_version" == *"1.7.1"* && "$anvil_version" == *"1.7.1"* ]]
solc_option=()
if [[ -n "$solc" ]]; then
  solc_version=$("$solc" --version)
  [[ "$solc_version" == *"0.8.30"* ]]
  solc_option=(--use "$solc")
fi
node -e '
  const ethers = require("../../dex/node_modules/ethers/package.json");
  if (ethers.version !== "6.17.0" || !require("node:sqlite").DatabaseSync) process.exit(1);
'
python3 -c 'import cryptography'

# The proof contract and gasless fixture imports come from two existing source trees.
# Assemble only generated test inputs below this build directory.
mkdir -p .generated/gasless/{src,test}
cp -a ../../lqc-system-e2e-32-stage117-e-15/src/. .generated/gasless/src/
cp -a ../../lqc-system-e2e-32-stage117-e-15/test/. .generated/gasless/test/
cp ../../lqc-system-e2e-32-stage118-e-04/src/LQCReceiptInclusion.sol .generated/gasless/src/

FOUNDRY_PROFILE=default "$forge" test --root . --config-path foundry.toml --offline --no-cache \
  "${solc_option[@]}" --extra-output storageLayout --match-contract '^CrossVaultObligationTest$' -vv
FOUNDRY_PROFILE=fixtures "$forge" build --root . --config-path foundry.toml --offline --no-cache \
  "${solc_option[@]}" ../../stage118-g-02/test/CreatorIntegration.t.sol \
  ../../stage118-g-02/test/ServiceRevenueProof.t.sol

# Frozen browser harness defaults are platform-specific. Select tools explicitly.
if [[ -z "${LQC_BROWSER_NODE:-}" ]]; then
  LQC_BROWSER_NODE=$(command -v node)
fi
if [[ -z "${LQC_CHROME:-}" ]]; then
  LQC_CHROME=$(command -v chromium || command -v chromium-browser || command -v google-chrome) || {
    echo 'Set LQC_CHROME to an installed Chromium browser.' >&2
    exit 1
  }
fi
export LQC_BROWSER_NODE LQC_CHROME
port=${LQC_LOCAL_PORT:-18559}
run_local() (
  local task=$1
  shift
  "$anvil" --host 127.0.0.1 --port "$port" --chain-id 31337 --silent >".generated/${task}.anvil.log" 2>&1 &
  local pid=$!
  trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
  local endpoint="http://127.0.0.1:$port"
  local attempt
  for attempt in {1..50}; do
    kill -0 "$pid"
    if curl -fsS --max-time 1 -H 'Content-Type: application/json' \
      --data '{"jsonrpc":"2.0","method":"web3_clientVersion","params":[],"id":1}' "$endpoint" >/dev/null 2>&1; then
      cd ../a05-5-5
      node "$@" "$task" "$endpoint"
      exit
    fi
    sleep 0.1
  done
  exit 1
)
run_local recovery-regression.mjs
run_local integration.test.mjs --import ../build/artifacts.mjs
