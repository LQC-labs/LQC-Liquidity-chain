#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
forge=${FORGE_BIN:-forge}
anvil=${ANVIL_BIN:-anvil}
[[ $("$forge" --version) == *1.7.1* && $("$anvil" --version) == *1.7.1* ]]
node -e 'if(require("../../dex/node_modules/ethers/package.json").version!=="6.17.0") process.exit(1)'
mkdir -p .local
"$forge" build --offline > .local/build.log 2>&1
node verify-inventory.mjs
port=${LQC_A0727_PORT:-19839}
url="http://127.0.0.1:$port"
"$anvil" --host 127.0.0.1 --port "$port" --chain-id 31337 --silent > .local/anvil.log 2>&1 &
pid=$!
cleanup() { kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; }
trap cleanup EXIT
for _ in {1..50}; do
  kill -0 "$pid"
  if curl -fsS "$url" -H 'Content-Type: application/json' \
     -d '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}' >/dev/null 2>&1; then
    node integration.mjs "$url"
    exit
  fi
  sleep .1
done
exit 1
