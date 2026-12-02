#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
port=18626
rpc="http://127.0.0.1:$port"
anvil_log=$(mktemp)
"${LQC_ANVIL_BIN:-$HOME/.foundry/bin/anvil}" --host 127.0.0.1 --port "$port" --chain-id 97 \
  --timestamp 1780000000 --slots-in-an-epoch 1 --quiet >"$anvil_log" 2>&1 &
pid=$!
cleanup() {
  local status=$?
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  if (( status != 0 )); then tail -n 20 "$anvil_log"; fi
  unlink "$anvil_log"
}
trap cleanup EXIT
for _ in {1..50}; do
  kill -0 "$pid"
  if curl -fsS --max-time 1 "$rpc" -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}' >/dev/null 2>&1; then
    node emergency-rights.mjs "$rpc"
    exit
  fi
  sleep 0.1
done
exit 1
