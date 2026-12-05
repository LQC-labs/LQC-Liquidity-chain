#!/usr/bin/env python3
"""Compare synthetic Gasless authorization, reservation, and cost records offline."""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
from types import ModuleType

HERE = Path(__file__).resolve().parent
BASE = "5d385b4705ecaab1aec3ab5adcc5983cdc0b9a36"
CODES = {"PASS": 0, "FAIL": 1, "NOT_RUN": 2, "BLOCKED": 3}
DAY = 86400


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def load(repo):
    account_path = repo / "audit/offline-one-lqc-account/account_review.py"
    for entry in (HERE / "upstream.sha256").read_text().splitlines():
        expected, name = entry.split("  ", 1)
        path = repo / name
        data = path.read_bytes()
        require(sha256(data).hexdigest() == expected, f"Upstream checksum mismatch: {name}")
        if path == account_path:
            source = data
    module = ModuleType("baseline_account_review")
    exec(compile(source, str(account_path), "exec"), module.__dict__)
    module.source_check(repo)
    return module


def month(timestamp):
    return datetime.fromtimestamp(timestamp, timezone.utc).strftime("%Y-%m")


def index_approvals(rows, refs, tools):
    approvals = {}
    for row in rows:
        key = tools.hex_id(row["id"], 64)
        require(key not in approvals, "Duplicate approval ID")
        stored = refs[tools.uint(row["revision"])]
        require(tools.approval(row, stored, stored) == "CONTEXT_MATCH_ONLY",
                "Malformed or expired approval at its recorded snapshot")
        tools.hex_id(row["callsHash"], 64)
        tools.uint(row["intentNonce"])
        tools.address(row["executor"])
        tools.hex_id(row["executionDigest"], 64)
        approvals[key] = row
    return approvals


def scope(row, tools):
    chain = tools.uint(row["chainId"])
    decimals = tools.uint(row["nativeDecimals"])
    require(chain > 0 and decimals <= 255 and isinstance(row["nativeUnit"], str)
            and bool(row["nativeUnit"]), "Invalid chain gas unit")
    return chain, row["nativeUnit"], decimals


def submit(row, approvals, refs, policy, tools):
    chain, unit, decimals = scope(row, tools)
    auth = approvals[tools.hex_id(row["approvalId"], 64)]
    current = refs[tools.uint(row["revision"])]
    stored = refs[auth["revision"]]
    latest = max((s for s in refs.values() if s["timestamp"] <= row["at"]),
                 key=lambda s: s["revision"], default=None)
    require(latest is current and chain == current["chainId"] and
            tools.approval(auth, current, stored) == "CONTEXT_MATCH_ONLY"
            and tools.uint(row["at"]) <= tools.uint(auth["deadline"]),
            "Stale session, account nonce/epoch, or deadline")
    require(tools.hex_id(row["callsHash"], 64) == tools.hex_id(auth["callsHash"], 64)
            and tools.uint(row["intentNonce"]) == tools.uint(auth["intentNonce"]), "Intent or call binding mismatch")
    payer = tools.address(row["payer"])
    gas = tools.uint(row["gasLimit"])
    price = tools.uint(row["maxGasPrice"])
    cap = tools.uint(row["maxCost"])
    require(gas > 0 and price > 0 and cap == gas * price, "Invalid gas fee ceiling")
    mode = row["mode"]
    executor = tools.address(row["executor"])
    execution_digest = tools.hex_id(row["executionDigest"], 64)
    require(executor == tools.address(auth["executor"])
            and execution_digest == tools.hex_id(auth["executionDigest"], 64),
            "Executor or execution digest mismatch")
    if mode == "SPONSORED":
        execution_gas = tools.uint(row["maxExecutionGas"])
        require(executor == policy["relay"] and payer == policy["sponsor"]
                and tools.uint(row["policyVersion"]) == policy["version"]
                and 0 < execution_gas and gas >= execution_gas + policy["buffer"],
                "Wrong sponsored roles, policy version or execution gas bound")
    else:
        require(mode == "DIRECT" and executor == payer == current["owner"], "Invalid direct executor or payer")
        consent = row.get("costConsent")
        require(isinstance(consent, dict) and consent.get("approved") is True,
                "Separate direct gas consent required")
        require(tools.uint(consent["revision"]) == current["revision"]
                and tools.hex_id(consent["approvalId"], 64) == tools.hex_id(row["approvalId"], 64)
                and tools.uint(consent["maxCost"]) == cap
                and tools.uint(consent["at"]) <= row["at"]
                and current["timestamp"] <= consent["at"], "Direct cost consent scope mismatch")
    return {
        "mode": mode, "chainId": chain, "nativeUnit": unit, "nativeDecimals": decimals, "payer": payer,
        "account": current["account"], "cap": cap, "maxGasPrice": price, "gasLimit": gas,
        "payerNonce": tools.uint(row["payerNonce"]), "at": row["at"],
        "sponsorshipDigest": tools.hex_id(row["sponsorshipDigest"], 64) if mode == "SPONSORED" else None,
    }


def receipt(row, transaction, policy, tools):
    payer = tools.address(row["payer"])
    require(scope(row, tools) == (transaction["chainId"], transaction["nativeUnit"], transaction["nativeDecimals"])
            and payer == transaction["payer"] and tools.uint(row["payerNonce"]) == transaction["payerNonce"],
            "Receipt payer, nonce or gas unit mismatch")
    require(tools.address(row["settler"]) == policy["settler"] and payer != policy["settler"],
            "Settlement attestor role mismatch")
    outcome = row["outcome"]
    enrolled = outcome in ("SUCCESS", "EXECUTION_REVERT")
    require(enrolled or outcome == "OUTER_REVERT", "Unknown receipt outcome")
    require(tools.uint(row["receiptStatus"]) == int(enrolled), "Receipt status contradicts outcome")
    if enrolled and transaction["mode"] == "SPONSORED":
        require(type(row["relaySuccess"]) is bool and row["relaySuccess"] == (outcome == "SUCCESS"),
                "Relay outcome contradicts receipt")
    else:
        require("relaySuccess" not in row and (transaction["mode"] == "SPONSORED" or outcome != "EXECUTION_REVERT"),
                "Unsupported receipt outcome")
    gas, price = tools.uint(row["gasUsed"]), tools.uint(row["effectiveGasPrice"])
    require(0 < gas <= transaction["gasLimit"] and 0 < price <= transaction["maxGasPrice"],
            "Receipt cost exceeds signed envelope")
    tools.hex_id(row["blockHash"], 64)
    mined = tools.uint(row["minedAt"])
    require(transaction["at"] <= mined <= row["at"], "Receipt chronology mismatch")
    return outcome, gas * price, mined


def budgets(policy_rows, tools):
    policies = {}
    for row in policy_rows:
        key = scope(row, tools)
        policy = {name: tools.address(row[name]) for name in ("relay", "sponsor", "settler")}
        require(key[0] not in policies and len(set(policy.values())) == 3, "Duplicate chain or conflicting settlement roles")
        for name in ("version", "buffer", "dailyCap"):
            policy[name] = tools.uint(row[name])
        policy["scope"] = key
        policies[key[0]] = policy
    return policies


def fold(rows, approvals, refs, policies, tools):
    operations, submitted, pending, settled = set(), {}, {}, set()
    payer_nonces, sponsorships, ledgers, monthly = set(), set(), {}, {}
    expenses, observations = [], []
    previous_time = 0

    def day_key(tx, timestamp):
        return tx["chainId"], tx["payer"], timestamp // DAY

    def ledger(key):
        return ledgers.setdefault(key, {"reserved": 0, "spent": 0, "unreserved": 0})

    for row in rows:
        at = tools.uint(row["at"])
        require(at >= previous_time, "Journal moved backward")
        previous_time = at
        chain = tools.uint(row["chainId"])
        policy = policies[chain]
        require(scope(row, tools) == policy["scope"], "Chain gas unit changed")
        tx_id = chain, tools.hex_id(row["txHash"], 64)
        kind = row["event"]
        if kind == "SUBMITTED":
            tx = submit(row, approvals, refs, policy, tools)
            auth = approvals[tools.hex_id(row["approvalId"], 64)]
            operation = chain, tx["account"], tools.uint(auth["intentNonce"])
            spender = chain, tx["payer"], tx["payerNonce"]
            require(operation not in operations and tx_id not in submitted and spender not in payer_nonces,
                    "Duplicate operation across payment modes, transaction or payer nonce")
            if tx["mode"] == "SPONSORED":
                digest = chain, tx["sponsorshipDigest"]
                require(digest not in sponsorships, "Duplicate sponsorship digest")
                sponsorships.add(digest)
            operations.add(operation)
            payer_nonces.add(spender)
            submitted[tx_id] = tx
            continue
        tx = submitted[tx_id]
        if kind in ("RESERVED", "RECEIPT") and tx["mode"] == "SPONSORED":
            require(tools.hex_id(row["sponsorshipDigest"], 64) == tx["sponsorshipDigest"],
                    "Sponsorship digest mismatch")
        if kind == "RESERVED":
            require(tx["mode"] == "SPONSORED" and tx_id not in pending and tx_id not in settled,
                    "Invalid or duplicate reservation")
            require(tools.uint(row["amount"]) == tx["cap"], "Reservation differs from fee ceiling")
            key = day_key(tx, at)
            bucket = ledger(key)
            require(bucket["reserved"] + bucket["spent"] + tx["cap"] <= policy["dailyCap"], "Daily cap exceeded")
            bucket["reserved"] += tx["cap"]
            pending[tx_id] = (key, at, tx["cap"], tools.hex_id(row["blockHash"], 64))
        elif kind in ("CANCELLED", "EXPIRED"):
            require("amount" not in row and "released" not in row and "cost" not in row,
                    "Cancellation or expiry cannot establish expense or release")
            observations.append({"chainId": chain, "txHash": tx_id[1], "observation": kind,
                                 "ledgerEffect": "NONE"})
        elif kind == "RECEIPT":
            require(tx_id not in settled, "Duplicate receipt settlement")
            outcome, actual, mined = receipt(row, tx, policy, tools)
            key = day_key(tx, mined)
            release = 0
            if tx["mode"] == "SPONSORED":
                bucket = ledger(key)
                if outcome == "OUTER_REVERT":
                    require(tx_id not in pending, "Outer revert cannot release a reservation")
                    bucket["unreserved"] += actual
                else:
                    require(tx_id in pending, "Sponsored receipt lacks reservation")
                    reserved_key, reserved_at, maximum, reserved_block = pending.pop(tx_id)
                    require(reserved_key == key and reserved_at == mined and actual <= maximum
                            and reserved_block == tools.hex_id(row["blockHash"], 64),
                            "Reservation and receipt anchors disagree")
                    bucket["reserved"] -= maximum
                    release = maximum - actual
                bucket["spent"] += actual
                monthly_key = chain, tx["payer"], month(mined)
                monthly[monthly_key] = monthly.get(monthly_key, 0) + actual
            require(tools.uint(row["released"]) == release and tools.uint(row["cost"]) == actual,
                    "Reported receipt cost or release differs from replay")
            settled.add(tx_id)
            expenses.append({"chainId": chain, "txHash": tx_id[1], "payer": tx["payer"],
                             "nativeUnit": tx["nativeUnit"], "decimals": tx["nativeDecimals"],
                             "outcome": outcome, "cost": actual, "released": release, "mode": tx["mode"]})
        else:
            raise ValueError("Unsupported journal event")
    return {"expenses": expenses, "observations": observations,
            "daily": [{"chainId": chain, "payer": payer, "dayUtc": day, **bucket,
                       "nativeUnit": policies[chain]["scope"][1], "decimals": policies[chain]["scope"][2],
                       "dailyCap": policies[chain]["dailyCap"],
                       "state": "BLOCKED_CAP_OVERRUN" if bucket["reserved"]+bucket["spent"]>policies[chain]["dailyCap"]
                       else "WITHIN_SYNTHETIC_CAP"}
                      for (chain, payer, day), bucket in sorted(ledgers.items())],
            "monthlyNativeExpense": [{"chainId": c, "payer": p, "monthUtc": m, "spent": v,
                                      "nativeUnit": policies[c]["scope"][1], "decimals": policies[c]["scope"][2]}
                                     for (c,p,m), v in sorted(monthly.items())],
            "pending": [{"chainId": c, "txHash": tx, "reservedMonthUtc": month(at), "amount": amount,
                         "payer": key[1], "nativeUnit": policies[c]["scope"][1], "decimals": policies[c]["scope"][2]}
                        for (c,tx),(key,at,amount,_) in sorted(pending.items())]}


def review(data, tools):
    out = {"status": "NOT_RUN", "operations": "BLOCKED", "actualSignature": "NOT_RUN",
           "receiptAuthenticity": "NOT_RUN", "finality": "NOT_RUN", "monthlyUsdBudget": "BLOCKED",
           "usdAndLqusdConversion": "BLOCKED"}
    try:
        if data["source"] != "SYNTHETIC":
            return {**out, "status": "BLOCKED", "reason": "Only explicit synthetic input accepted"}
        require(data["baseline"] == BASE, "Baseline mismatch")
        require(data["openingLedger"] == "EMPTY_SYNTHETIC_WINDOW", "Complete synthetic opening ledger required")
        refs, last = tools.history(data["snapshots"])
        if not last or not data["journal"]:
            return {**out, "reason": "Missing snapshots or journal events"}
        approvals = index_approvals(data["approvals"], refs, tools)
        policies = budgets(data["policies"], tools)
        ledger = fold(data["journal"], approvals, refs, policies, tools)
        return {**out, **ledger, "status": "PASS", "scope": "SYNTHETIC_NATIVE_LEDGER_REPLAY"}
    except KeyError as error:
        return {**out, "reason": f"Evidence missing: {error}"}
    except (ValueError, TypeError, AttributeError, OverflowError, OSError) as error:
        return {**out, "status": "FAIL", "reason": str(error)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, type=Path)
    parser.add_argument("fixture", type=Path)
    args = parser.parse_args()
    try:
        tools = load(args.repo)
        result = review(json.loads(args.fixture.read_bytes(), object_pairs_hook=tools.unique_object), tools)
    except FileNotFoundError as error:
        result = {"status": "NOT_RUN", "reason": str(error), "operations": "BLOCKED"}
    except (OSError, ValueError) as error:
        result = {"status": "FAIL", "reason": str(error), "operations": "BLOCKED"}
    print(json.dumps(result, indent=2))
    return CODES[result["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
