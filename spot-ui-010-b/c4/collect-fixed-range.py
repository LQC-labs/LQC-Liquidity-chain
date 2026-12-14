"""Header and Swap decoding for local synthetic collection."""
import re

CU = {"eth_chainId": 0, "eth_getBlockByNumber": 20, "eth_getLogs": 60}
PAIR = "0x0000000000000000000000000000000000000001"
TOPIC = "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822"
HASH_PATTERN = r"0x[0-9a-f]{64}"


class Stop(Exception):
    pass


def observe_header(result, expected=None):
    if not isinstance(result, dict):
        raise Stop("Missing block header")
    number, block_hash = result.get("number"), result.get("hash")
    if not isinstance(number, str) or not re.fullmatch(r"0x[0-9a-fA-F]{1,16}", number):
        raise Stop("Invalid block number")
    if not isinstance(block_hash, str) or not re.fullmatch(r"0x[0-9a-fA-F]{64}", block_hash):
        raise Stop("Invalid block hash")
    height = int(number, 16)
    if expected is not None and height != expected:
        raise Stop("Fixed block height mismatch")
    return {"height": height, "hash": block_hash}


def hex_field(value, pattern, name):
    if not isinstance(value, str) or not re.fullmatch(pattern, value, re.I):
        raise Stop(f"Invalid {name}")
    return value.lower()


def quantity(value, name):
    return int(hex_field(value, r"0x(?:0|[1-9a-f][0-9a-f]{0,15})", name), 16)


def header(rpc, height):
    reply = rpc("eth_getBlockByNumber", [hex(height), False])
    out = observe_header(reply, height)
    out["hash"] = out["hash"].lower()
    out["parent_hash"] = hex_field(reply.get("parentHash"), HASH_PATTERN, "parent hash")
    out["timestamp"] = quantity(reply.get("timestamp"), "block timestamp")
    return out


def decode_swaps(raw, headers):
    if not isinstance(raw, list):
        raise Stop("Invalid log response")
    swaps = {}
    for item in raw:
        if not isinstance(item, dict):
            raise Stop("Invalid log")
        topics = item.get("topics")
        if (hex_field(item.get("address"), r"0x[0-9a-f]{40}", "pool") != PAIR
                or not isinstance(topics, list) or len(topics) != 3 or topics[0] != TOPIC
                or item.get("removed") is not False):
            raise Stop("Unexpected log result")
        for topic in topics[1:]:
            hex_field(topic, r"0x0{24}[0-9a-f]{40}", "indexed address")
        height = quantity(item.get("blockNumber"), "log block")
        block_hash = hex_field(item.get("blockHash"), HASH_PATTERN, "log block hash")
        if height not in headers or block_hash != headers[height]["hash"]:
            raise Stop("Log block mismatch")
        log_index = quantity(item.get("logIndex"), "log index")
        tx_index = quantity(item.get("transactionIndex"), "transaction index")
        tx_hash = hex_field(item.get("transactionHash"), HASH_PATTERN, "transaction hash")
        data = hex_field(item.get("data"), r"0x[0-9a-f]{256}", "Swap data")[2:]
        key = (height, log_index)
        if key in swaps:
            raise Stop("Duplicate log position")
        swaps[key] = dict(height=height, block_hash=block_hash, tx_index=tx_index,
                          tx_hash=tx_hash, log_index=log_index, timestamp=headers[height]["timestamp"],
                          amounts=[str(int(data[i:i + 64], 16)) for i in range(0, 256, 64)])
    return swaps
