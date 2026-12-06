#!/usr/bin/env python3
"""Validate offline synthetic account mappings and cache isolation."""

import argparse
import hashlib
import json
from pathlib import Path
import re

BASE = "6d0b8c01488e7a174827719bb9f55f2c53c055b9"
CONTRACTS = {
    "LQCSmartAccount.sol": "0d5e90b617bbf723942d9be80dc4826dcec2efcd57f5abb32b552c08df4d0275",
    "LQCAccountFactory.sol": "2cfc13c15fc604abaa5ce247cb2bf94b72acdee0a3602979e0a05c2598573746",
}
SOURCE = Path("lqc-system-e2e-32-stage117-e-15/src")
STATUS = {"PASS": 0, "FAIL": 1, "NOT_RUN": 2, "BLOCKED": 3}
DELAY = 2 * 24 * 60 * 60


def need(condition, reason):
    if not condition:
        raise ValueError(reason)


def uint(value):
    need(type(value) is int and 0 <= value < 2**256, "Expected uint256 integer")
    return value


def hex_id(value, length):
    need(isinstance(value, str) and re.fullmatch(r"0x[0-9a-fA-F]{%d}" % length, value)
         and int(value, 16) != 0, "Invalid or zero identifier")
    return value.lower()


def address(value):
    return hex_id(value, 40)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        need(key not in result, "Duplicate JSON key")
        result[key] = value
    return result


def source_check(repo):
    for name, digest in CONTRACTS.items():
        need(hashlib.sha256((repo / SOURCE / name).read_bytes()).hexdigest() == digest,
             f"Contract source mismatch: {name}")


def snapshot(row):
    result = {key: uint(row[key]) for key in ("chainId", "revision", "block", "timestamp")}
    need(result["chainId"] > 0 and result["revision"] > 0, "Zero chain or revision")
    for key in ("factory", "account", "owner", "wallet"):
        result[key] = address(row[key])
    result["blockHash"] = hex_id(row["blockHash"], 64)
    need(result["account"] != result["wallet"] and result["account"] != result["owner"],
         "Wallet or owner aliases Smart Account")
    result["deployment"] = row["deployment"]
    if result["deployment"] == "PREDICTED":
        need(not any(key in row for key in ("runtimeHash", "nonce", "epoch", "recoveryReadyAt", "factoryRegistered")),
             "Predicted address carries deployed state")
        return result
    need(result["deployment"] == "DEPLOYED" and row["factoryRegistered"] is True,
         "Deployed snapshot lacks Factory registration")
    result["runtimeHash"] = hex_id(row["runtimeHash"], 64)
    for key in ("nonce", "epoch", "recoveryReadyAt"):
        result[key] = uint(row[key])
    need(result["epoch"] > 0, "Zero epoch")
    return result


def check_transition(old, current, kind):
    need(old["factory"] == current["factory"], "Factory changed for a known account")
    need(current["block"] >= old["block"] and current["timestamp"] >= old["timestamp"],
         "Account snapshot moved backward")
    if current["block"] == old["block"]:
        ignored = {"revision", "wallet"}
        need(all(old.get(k) == current.get(k) for k in (old.keys() | current.keys()) - ignored),
             "Conflicting snapshots at the same height")
    if old["deployment"] == "PREDICTED":
        need(kind == ("DEPLOYED" if current["deployment"] == "DEPLOYED" else "UNCHANGED"),
             "Incorrect deployment transition")
        if kind == "UNCHANGED":
            need(current["owner"] == old["owner"], "Predicted owner binding changed")
        return
    need(current["deployment"] == "DEPLOYED" and current["runtimeHash"] == old["runtimeHash"],
         "Deployed account identity changed")
    need(current["nonce"] >= old["nonce"], "Nonce moved backward")
    delta = current["epoch"] - old["epoch"]
    changed = current["owner"] != old["owner"]
    before, after = old["recoveryReadyAt"], current["recoveryReadyAt"]
    if kind == "RECOVERY_SCHEDULED":
        need(not changed and delta == 0 and before == 0 and after == current["timestamp"] + DELAY,
             "Invalid recovery schedule")
    elif kind == "RECOVERY_CANCELLED":
        need(not changed and delta == 0 and before > 0 and after == 0, "Invalid recovery cancellation")
    elif kind in ("OWNER_TRANSFERRED", "RECOVERY_COMPLETED"):
        need(changed and delta == 1 and after == 0, "Owner change lacks epoch invalidation")
        if kind == "RECOVERY_COMPLETED":
            need(before > 0 and current["timestamp"] >= before, "Recovery completed before its delay")
    elif kind == "EPOCH_INVALIDATED":
        need(not changed and delta == 1 and (after == before or after == 0), "Invalid epoch change")
    else:
        need(kind == "UNCHANGED" and not changed and delta == 0 and before == after,
             "Unexplained account state change")


def history(rows):
    revisions, accounts, blocks = {}, {}, {}
    last = 0
    for row in rows:
        current = snapshot(row)
        revision = current["revision"]
        need(revision > last, "Session revisions must increase")
        last = revision
        key = (current["chainId"], current["account"])
        block = (current["chainId"], current["block"])
        need(blocks.setdefault(block, (current["blockHash"], current["timestamp"])) ==
             (current["blockHash"], current["timestamp"]), "Conflicting chain block")
        kind = row["transition"]
        if key in accounts:
            check_transition(accounts[key], current, kind)
        else:
            need(kind == "INITIAL", "Transition lacks previous snapshot")
        revisions[revision] = current
        accounts[key] = current
    return revisions, last


def approval(row, current, stored):
    need(stored["deployment"] == "DEPLOYED", "Approval attached to a predicted account")
    for key in ("factory", "account", "owner", "wallet"):
        need(address(row[key]) == stored[key], f"Approval {key} differs from recorded context")
    need(hex_id(row["runtimeHash"], 64) == stored["runtimeHash"]
         and uint(row["chainId"]) == stored["chainId"]
         and uint(row["epoch"]) == stored["epoch"]
         and uint(row["nonce"]) == stored["nonce"], "Approval state differs from recorded context")
    deadline = uint(row["deadline"])
    if current["deployment"] != "DEPLOYED":
        return "BLOCKED_PREDICTED"
    for key, reason in (("chainId", "CHAIN_CHANGED"), ("account", "ACCOUNT_CHANGED"),
                        ("factory", "FACTORY_CHANGED"), ("runtimeHash", "RUNTIME_CHANGED"),
                        ("epoch", "EPOCH_CHANGED"), ("owner", "OWNER_CHANGED"),
                        ("nonce", "NONCE_CHANGED"), ("wallet", "WALLET_CHANGED"),
                        ("revision", "SESSION_CHANGED")):
        if current[key] != stored[key]:
            return "BLOCKED_" + reason
    if deadline < current["timestamp"]:
        return "BLOCKED_EXPIRED"
    return "CONTEXT_MATCH_ONLY"


def balances(rows, revisions, current):
    seen, records, rejected = set(), [], []
    for row in rows:
        revision = uint(row["revision"])
        ref = revisions.get(revision)
        need(ref is not None, "Balance refers to an unknown revision")
        role = row["role"]
        need(role in ("CONNECTED_WALLET", "SMART_ACCOUNT"), "Invalid balance role")
        holder = address(row["holder"])
        need(holder == ref["wallet" if role == "CONNECTED_WALLET" else "account"]
             and uint(row["chainId"]) == ref["chainId"]
             and hex_id(row["blockHash"], 64) == ref["blockHash"], "Balance context mismatch")
        token = row["token"] if row["token"] == "NATIVE" else address(row["token"])
        decimals = uint(row["decimals"])
        need(decimals <= 255, "Invalid decimals")
        status = row["status"]
        need(status in ("KNOWN", "UNKNOWN", "FAILED"), "Invalid balance status")
        if status == "KNOWN":
            amount = uint(row["amount"])
            need(role != "SMART_ACCOUNT" or ref["deployment"] == "DEPLOYED",
                 "Predicted account cannot supply an attributed deployed balance")
        else:
            need("amount" not in row, "Unavailable balance carries an amount")
        if revision != current["revision"]:
            rejected.append({"revision": revision, "reason": "STALE_CONTEXT"})
            continue
        key = ref["chainId"], holder, token
        need(key not in seen, "Duplicate balance for same chain, holder and token")
        seen.add(key)
        if role == "SMART_ACCOUNT" and ref["deployment"] == "PREDICTED":
            rejected.append({"revision": revision, "reason": "PREDICTED_ACCOUNT"})
            continue
        item = {"chainId": key[0], "holder": holder, "token": token,
                "decimals": decimals, "role": role, "status": status,
                "revision": revision, "blockHash": ref["blockHash"]}
        if status == "KNOWN":
            item["amount"] = amount
        records.append(item)
    return records, rejected


def review(data):
    result = {"status": "NOT_RUN", "operationalSupport": False, "actualSignature": "NOT_RUN",
              "erc1271": "CANDIDATE_INTERFACE_ONLY", "erc4337": "NOT_IMPLEMENTED_IN_BOUND_CANDIDATE",
              "pendingIntents": "UNCHANGED", "execution": "BLOCKED"}
    try:
        if data["source"] != "SYNTHETIC":
            return {**result, "status": "BLOCKED", "reason": "Only synthetic input is supported"}
        need(data["baseline"] == BASE, "Baseline mismatch")
        refs, active = history(data["snapshots"])
        if not active:
            return {**result, "reason": "No account snapshots"}
        current = refs[active]
        approvals, ids = [], set()
        for row in data["approvals"]:
            approval_id = hex_id(row["id"], 64)
            need(approval_id not in ids, "Duplicate approval ID")
            ids.add(approval_id)
            ref = refs.get(uint(row["revision"]))
            need(ref is not None, "Approval refers to an unknown revision")
            approvals.append({"id": approval_id, "decision": approval(row, current, ref)})
        records, rejected = balances(data["balances"], refs, current)
        return {**result, "status": "PASS", "scope": "SYNTHETIC_CONTEXT_ONLY",
                "mappings": list(refs.values()), "activeRevision": active,
                "approvals": approvals, "balances": records, "excludedBalances": rejected}
    except KeyError as error:
        return {**result, "reason": f"Missing field: {error}"}
    except (ValueError, TypeError) as error:
        return {**result, "status": "FAIL", "reason": str(error)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, type=Path)
    parser.add_argument("fixture", type=Path)
    args = parser.parse_args()
    try:
        source_check(args.repo)
        result = review(json.loads(args.fixture.read_bytes(), object_pairs_hook=unique_object))
    except FileNotFoundError as error:
        result = {"status": "NOT_RUN", "reason": str(error), "execution": "BLOCKED"}
    except (OSError, ValueError) as error:
        result = {"status": "FAIL", "reason": str(error), "execution": "BLOCKED"}
    print(json.dumps(result, indent=2))
    return STATUS[result["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
