#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
anvil=${ANVIL_BIN:-/tmp/lqc-118-h-02-tools/anvil}
port=${LQC_LOCAL_PORT:-18555}
"$anvil" --host 127.0.0.1 --port "$port" --chain-id 31337 --silent >anvil.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
for _ in {1..50}; do
  kill -0 "$pid"
  if curl -fsS -H 'Content-Type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"web3_clientVersion","params":[]}' "http://127.0.0.1:$port" >/dev/null 2>&1; then
    node integration.test.mjs "http://127.0.0.1:$port"
    exit
  fi
  sleep 0.1
done
exit 1
