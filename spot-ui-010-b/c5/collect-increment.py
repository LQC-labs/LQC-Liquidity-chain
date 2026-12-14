"""Collect a synthetic window using a caller-provided reader."""
import importlib.util
from pathlib import Path
import time

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("c4_transport", HERE.parent / "c4" / "collect-fixed-range.py")
c4 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c4)


def collect(rpc, log, plan, clock=time.time):
    if rpc("eth_chainId", []) != "0x61":
        raise c4.Stop("Chain ID mismatch")
    first, last = plan["first"], plan["last"]
    prior = c4.header(rpc, first - 1)
    if prior["hash"] != plan["anchor"] or prior["timestamp"] != plan["anchorTime"]:
        raise c4.Stop("Checkpoint mismatch")
    log(event="anchor", **prior)
    headers = {}
    for height in range(first, last + 1):
        observed = c4.header(rpc, height)
        if observed["parent_hash"] != prior["hash"] or observed["timestamp"] < prior["timestamp"]:
            raise c4.Stop("Header discontinuity")
        headers[height] = observed
        prior = observed
        log(event="header", **observed)
    raw = rpc("eth_getLogs", [{"address": c4.PAIR, "topics": [c4.TOPIC],
                               "fromBlock": hex(first), "toBlock": hex(last)}])
    swaps = c4.decode_swaps(raw, headers)
    for _, swap in sorted(swaps.items()):
        log(event="swap", **swap)
    log(event="window", count=len(swaps), completed=int(clock()))
