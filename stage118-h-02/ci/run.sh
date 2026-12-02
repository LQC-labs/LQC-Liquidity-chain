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
port=18628
endpoint="http://127.0.0.1:$port"
"$tools/anvil" --host 127.0.0.1 --port "$port" --chain-id 97 --hardfork shanghai --quiet > "$scratch/anvil.log" 2>&1 &
pid=$!
for (( tries=0; tries<50; tries++ )); do
  kill -0 "$pid"
  if curl -fsS --max-time 1 "$endpoint" -H 'Content-Type: application/json' \
      -d '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}' >/dev/null 2>&1; then
    node "$scratch/work/smoke.mjs" "$endpoint"
    exit
  fi
  sleep 0.1
done
exit 1
