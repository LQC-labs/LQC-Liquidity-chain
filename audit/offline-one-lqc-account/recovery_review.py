#!/usr/bin/env python3
"""Compare synthetic account role transitions and cache evidence offline."""
import argparse
import json
from pathlib import Path

import linkage

BASE = "6d0b8c01488e7a174827719bb9f55f2c53c055b9"
ROLES = ("guardian", "recoveryRecipient", "pendingOwner")
STATE = ("owner", *ROLES, "epoch", "nonce", "recoveryReadyAt")
CODES = {"PASS": 0, "FAIL": 1, "NOT_RUN": 2, "BLOCKED": 3}
ZERO = "0x" + "00" * 20


def require(ok, message):
    if not ok:
        raise ValueError(message)


def load(repo):
    return linkage, linkage.load(repo)


def optional_address(value, tools):
    if value == ZERO:
        return ZERO
    return tools.address(value)


def role_state(row, tools):
    state = tools.snapshot(row)
    require(state["deployment"] == "DEPLOYED", "Role evidence requires a deployed account record")
    state.update({key: optional_address(row[key], tools) for key in ROLES})
    guardian, recipient, nominee = (state[key] for key in ROLES)
    require((guardian == ZERO) == (recipient == ZERO), "Incomplete recovery configuration")
    role_addresses = [state["owner"], state["account"], *[x for x in (guardian, recipient, nominee) if x != ZERO]]
    require(len(role_addresses) == len(set(role_addresses)), "Conflicting role addresses")
    require(guardian != ZERO or state["recoveryReadyAt"] == 0, "Recovery reserved without configured roles")
    return state


def expected_state(old, action, clock, tools):
    expected = {key: old[key] for key in STATE}
    kind = action["kind"]
    caller = tools.address(action["caller"])
    authorized = {
        "NOMINATE": old["owner"], "ACCEPT": old["pendingOwner"], "CONFIGURE": old["owner"],
        "SCHEDULE": old["guardian"], "CANCEL": old["owner"], "FINISH": old["recoveryRecipient"],
        "INVALIDATE": old["owner"],
    }
    require(kind in authorized and caller == authorized[kind], "Caller outside the contract role")
    if kind == "NOMINATE":
        expected["pendingOwner"] = optional_address(action["nominee"], tools)
    elif kind in ("ACCEPT", "FINISH"):
        if kind == "FINISH":
            require(0 < old["recoveryReadyAt"] <= clock, "Recovery delay not satisfied")
        expected.update(owner=caller, guardian=ZERO, recoveryRecipient=ZERO, pendingOwner=ZERO,
                        recoveryReadyAt=0, epoch=old["epoch"] + 1)
    elif kind == "CONFIGURE":
        expected.update(guardian=optional_address(action["guardian"], tools),
                        recoveryRecipient=optional_address(action["recoveryRecipient"], tools),
                        recoveryReadyAt=0, epoch=old["epoch"] + 1)
    elif kind == "SCHEDULE":
        require(old["recoveryReadyAt"] == 0, "Recovery already scheduled")
        expected["recoveryReadyAt"] = clock + tools.DELAY
    elif kind == "CANCEL":
        require(old["recoveryReadyAt"] > 0, "Recovery was not scheduled")
        expected["recoveryReadyAt"] = 0
    else:
        expected["epoch"] += 1
    return expected


def history(rows, tools):
    if not rows:
        raise KeyError("snapshots")
    refs, previous, blocks, logs, transactions = {}, {}, {}, set(), {}
    last = 0
    for raw in rows:
        current = role_state(raw, tools)
        revision = current["revision"]
        chain = current["chainId"]
        key = chain, current["account"]
        block = chain, current["block"]
        header = current["blockHash"], current["timestamp"]
        require(last < revision and blocks.setdefault(block, header) == header,
                "Revision reuse or conflicting block records")
        action = raw.get("action")
        old = previous.get(key)
        if old is None:
            require(action is None, "Role transition lacks opening snapshot")
        else:
            require(current["factory"] == old["factory"] and current["runtimeHash"] == old["runtimeHash"]
                    and current["block"] >= old["block"] and current["timestamp"] >= old["timestamp"],
                    "Account identity or snapshot chronology changed")
            if action is None:
                require(all(current[k] == old[k] for k in STATE), "State change lacks a transition record")
            else:
                require(current["block"] > old["block"] and tools.uint(action["chainId"]) == chain
                        and tools.address(action["account"]) == current["account"]
                        and tools.hex_id(action["blockHash"], 64) == current["blockHash"],
                        "Transition location does not bind to account snapshot")
                tx = tools.hex_id(action["txHash"], 64)
                slot = chain, header[0], tools.uint(action["logIndex"])
                require(slot not in logs and transactions.setdefault((chain, tx), block) == block,
                        "Conflicting transition log or transaction")
                logs.add(slot)
                expected = expected_state(old, action, current["timestamp"], tools)
                require(expected == {k: current[k] for k in STATE}, "Role transition post-state mismatch")
        refs[revision] = current
        previous[key] = current
        last = revision
    return refs, refs[last]


def cache_decisions(rows, refs, current, tools, gasless=False, current_epochs=None):
    ids, result = set(), []
    for row in rows:
        identifier = tools.hex_id(row["id"], 64)
        require(identifier not in ids, "Duplicate cache record")
        ids.add(identifier)
        stored = refs[tools.uint(row["revision"])]
        decision = tools.approval(row, current, stored)
        if gasless:
            tools.address(row["executor"])
            tools.address(row["sponsor"])
            tools.uint(row["sponsorNonce"])
            tools.uint(row["intentNonce"])
            protocol = tuple(tools.uint(row["protocolEpochs"][name]) for name in ("hub", "registry", "risk"))
            if decision == "CONTEXT_MATCH_ONLY" and current_epochs is not None and protocol != current_epochs:
                decision = "BLOCKED_PROTOCOL_EPOCH_CHANGED"
            if decision == "CONTEXT_MATCH_ONLY":
                decision = "BLOCKED_SPONSOR_POLICY_UNVERIFIED"
        else:
            tools.address(row["executor"])
        result.append({"id": identifier, "decision": decision})
    return result


def compare_intent_history(bundle, refs, anchors, tools):
    for raw in bundle["snapshots"]:
        nested = tools.snapshot(raw)
        key = nested["chainId"], nested["block"]
        header = nested["blockHash"], nested["timestamp"]
        anchor = anchors.setdefault(key, header[0])
        require(anchor == header[0], "Intent account snapshot uses another block")
        earlier = [row for row in refs.values() if row["chainId"] == nested["chainId"]
                   and row["account"] == nested["account"] and row["block"] <= nested["block"]]
        require(bool(earlier) and nested["deployment"] == "DEPLOYED", "Intent snapshot outside account history")
        observed = max(earlier, key=lambda row: row["block"])
        require(all(observed[name] == nested[name] for name in
                    ("factory", "runtimeHash", "owner", "epoch", "nonce")),
                "Intent account state conflicts with role history at the recorded block")
    for stage, item in bundle["intent"]["records"].items():
        if stage == "finality":
            continue
        key = tools.uint(item["chainId"]), tools.uint(item["blockNumber"])
        block_hash = tools.hex_id(item["blockHash"], 64)
        require(anchors.setdefault(key, block_hash) == block_hash, "Intent log uses another block")


def review(data, loaded):
    out = {"status": "NOT_RUN", "actualSignature": "NOT_RUN", "historicalContractState": "NOT_RUN",
           "operations": "BLOCKED", "pendingIntentState": "UNCHANGED"}
    link, dependencies = loaded
    tools = dependencies[0]
    try:
        if data["source"] != "SYNTHETIC":
            return {**out, "status": "BLOCKED", "reason": "Explicit synthetic input required"}
        require(data["baseline"] == BASE, "Baseline mismatch")
        refs, active = history(data["snapshots"], tools)
        approvals = cache_decisions(data["approvals"], refs, active, tools)
        current_epochs = data.get("activeProtocol")
        if current_epochs is not None:
            require(tools.uint(current_epochs["chainId"]) == active["chainId"]
                    and tools.uint(current_epochs["revision"]) == active["revision"],
                    "Protocol epochs outside active session")
            current_epochs = tuple(tools.uint(current_epochs[name]) for name in ("hub", "registry", "risk"))
        gasless = cache_decisions(data["gaslessApprovals"], refs, active, tools,
                                  gasless=True, current_epochs=current_epochs)
        balances, excluded = tools.balances(data["balances"], refs, active)
        anchors = {(row["chainId"], row["block"]): row["blockHash"] for row in refs.values()}
        intent_records, digests = [], set()
        for bundle in data["intentEvidence"]:
            require(bundle["source"] == "SYNTHETIC" and bundle["intent"]["source"] == "SYNTHETIC",
                    "Mixed evidence provenance")
            checked = link.review(bundle, dependencies)
            require(checked["status"] != "FAIL", "Supplied Intent evidence is inconsistent")
            auth = bundle["authorization"]
            key = tools.uint(auth["chainId"]), tools.address(auth["account"])
            digest = tools.hex_id(auth["intentDigest"], 64)
            require(digest not in digests and any((s["chainId"], s["account"]) == key and
                    s["factory"] == tools.address(auth["factory"]) and
                    s["runtimeHash"] == tools.hex_id(auth["runtimeHash"], 64) and
                    s["owner"] == tools.address(auth["owner"]) and s["epoch"] == tools.uint(auth["accountEpoch"])
                    for s in refs.values()), "Intent identity is duplicate or outside the reviewed account history")
            compare_intent_history(bundle, refs, anchors, tools)
            digests.add(digest)
            intent_records.append({"intentDigest": digest, "offlineEvidenceStatus": checked["status"],
                                   "settlementReference": checked.get("walletPortfolioReference")})
        return {**out, "status": "PASS", "scope": "SYNTHETIC_ROLE_AND_CACHE_COMPARISON",
                "snapshots": list(refs.values()), "activeRevision": active["revision"],
                "approvals": approvals, "gaslessApprovals": gasless, "balances": balances,
                "excludedBalances": excluded, "intentEvidence": intent_records}
    except KeyError as error:
        return {**out, "reason": f"Evidence absent: {error}"}
    except (ValueError, TypeError, AttributeError) as error:
        return {**out, "status": "FAIL", "reason": str(error)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, type=Path)
    parser.add_argument("fixture", type=Path)
    args = parser.parse_args()
    try:
        loaded = load(args.repo)
        data = json.loads(args.fixture.read_bytes(), object_pairs_hook=loaded[1][0].unique_object)
        result = review(data, loaded)
    except FileNotFoundError as error:
        result = {"status": "NOT_RUN", "operations": "BLOCKED", "reason": str(error)}
    except (OSError, ValueError) as error:
        result = {"status": "FAIL", "operations": "BLOCKED", "reason": str(error)}
    print(json.dumps(result, indent=2))
    return CODES[result["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
