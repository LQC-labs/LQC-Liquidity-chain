#!/usr/bin/env python3
"""Compare synthetic multichain Gasless costs and accounting references."""
import argparse
import json
from pathlib import Path

import accounting_review
import gasless_review

BASE = "5d385b4705ecaab1aec3ab5adcc5983cdc0b9a36"
CODES = {"PASS": 0, "FAIL": 1, "NOT_RUN": 2, "BLOCKED": 3}


class ApprovalMissing(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise ValueError(message)


def load(repo):
    return gasless_review.load(repo), accounting_review


def profiles(rows, account):
    by_chain = {}
    for row in rows:
        chain = account.uint(row["chainId"])
        require(chain > 0 and chain not in by_chain and row["support"] == "SYNTHETIC_CANDIDATE",
                "Unapproved or duplicate chain profile")
        require(row["model"] in ("EVM", "EVM_L2", "NON_EVM"), "Unknown fee model")
        asset = row["asset"]
        require(asset["id"] == f"native:{chain}" and account.uint(asset["decimals"]) <= 255
                and asset["symbol"], "Native asset identity or unit mismatch")
        if row["model"] != "NON_EVM":
            roles = tuple(account.address(row["roles"][name]) for name in ("relay", "sponsor", "attestor"))
            require(len(set(roles)) == len(roles), "Conflicting execution, payer and attestor roles")
        by_chain[chain] = row
    return by_chain


def location(row, account):
    return (account.uint(row["chainId"]), account.hex_id(row["txHash"], 64),
            account.hex_id(row["blockHash"], 64), account.uint(row["txIndex"]))


def fee(cost, profile, account):
    transaction, receipt = cost["transaction"], cost["receipt"]
    key = location(transaction, account)
    require(location(receipt, account) == key and key[0] == profile["chainId"]
            and cost["assetId"] == profile["asset"]["id"]
            and account.uint(cost["decimals"]) == profile["asset"]["decimals"],
            "Transaction, receipt or asset scope mismatch")
    if profile["model"] == "NON_EVM":
        return key, None, None
    used, price = account.uint(receipt["gasUsed"]), account.uint(receipt["effectiveGasPrice"])
    limit, max_price = account.uint(transaction["gasLimit"]), account.uint(transaction["maxGasPrice"])
    require(0 < used <= limit and 0 < price <= max_price, "Execution gas exceeds envelope")
    execution = account.uint(used * price)
    total = execution
    require(cost["components"]["execution"] == execution
            and type(cost["components"]["execution"]) is int, "Execution component disagrees")
    if profile["model"] == "EVM_L2":
        data_fee = receipt["dataFee"]
        require(data_fee["basis"] == "SYNTHETIC_EXPLICIT_DATA_FEE"
                and location(data_fee, account) == key, "L2 data fee receipt anchor differs")
        extra = account.uint(data_fee["amount"])
        require(account.uint(cost["components"]["data"]) == extra
                and extra <= account.uint(transaction["maxDataFee"]), "L2 data component exceeds cap or disagrees")
        total = account.uint(total + extra)
    else:
        require("data" not in cost["components"] and "dataFee" not in receipt,
                "Ordinary EVM costs contain an L2 component")
    envelope = account.uint(limit * max_price + (transaction["maxDataFee"] if profile["model"] == "EVM_L2" else 0))
    cap = account.uint(cost["maxCost"])
    require(total == account.uint(cost["claimedTotal"]) and total <= cap <= envelope,
            "Combined cost or approved envelope differs")
    return key, execution, total


def auth_scope(cost, profile, refs, account):
    auth = cost["approval"]
    stored, current = refs[account.uint(auth["revision"])], refs[account.uint(cost["submissionRevision"])]
    require(profile["chainId"] == stored["chainId"] == account.uint(auth["chainId"])
            and account.approval(auth, current, stored) == "CONTEXT_MATCH_ONLY"
            and current["timestamp"] <= account.uint(cost["submittedAt"]) <= account.uint(auth["deadline"]),
            "Account approval does not bind to submission")
    latest = max((s for s in refs.values() if s["timestamp"] <= cost["submittedAt"]),
                 key=lambda s: s["revision"], default=None)
    require(latest is current, "Stale submission snapshot")
    roles = profile["roles"]
    payer, executor = account.address(cost["payer"]), account.address(cost["executor"])
    require(account.address(cost["attestor"]) == account.address(roles["attestor"]) != payer,
            "Wrong settlement attestor or payer")
    require(executor == account.address(auth["executor"])
            and account.hex_id(cost["executionDigest"], 64) == account.hex_id(auth["executionDigest"], 64)
            and account.hex_id(cost["intentDigest"], 64) == account.hex_id(auth["intentDigest"], 64),
            "Executor or digest differs from account authorization")
    account.uint(cost["payerNonce"])
    account.uint(auth["intentNonce"])
    require(account.uint(auth["feeCap"]) == account.uint(cost["maxCost"]), "Cost cap differs from account approval record")
    if cost["mode"] == "SPONSORED":
        require(executor == account.address(roles["relay"]) and payer == account.address(roles["sponsor"]),
                "Wrong sponsor or relay executor")
    else:
        require(cost["mode"] == "DIRECT" and payer == executor == current["owner"], "Wrong direct payer")
        consent = cost.get("directConsent", {})
        if consent.get("approved") is not True:
            raise ApprovalMissing("Separate direct gas approval unavailable")
        require(account.uint(consent["revision"]) == current["revision"]
                and account.hex_id(consent["approvalId"], 64) == account.hex_id(auth["id"], 64)
                and account.uint(consent["maxCost"]) == account.uint(cost["maxCost"]),
                "Separate direct gas approval absent or mismatched")
    return current["account"], auth["intentNonce"]


def accounting_index(payload, by_chain, accounting, account):
    for policy in payload["policies"]:
        profile = by_chain[policy["chainId"]]
        require(profile["model"] == "EVM"
                and policy["nativeUnit"] == profile["asset"]["symbol"]
                and policy["decimals"] == profile["asset"]["decimals"]
                and account.address(policy["relay"]) == account.address(profile["roles"]["relay"])
                and account.address(policy["attestor"]) == account.address(profile["roles"]["attestor"])
                and {account.address(row["payer"]) for row in policy["payerCaps"]} ==
                    {account.address(profile["roles"]["sponsor"])}, "Native ledger policy differs from profile")
    checked = accounting.review(payload)
    if checked["status"] != "PASS":
        return checked, {}
    expenses = {(book["chainId"], e["txHash"]): e for book in checked["statement"] for e in book["expenses"]}
    journal_receipts = {(r["chainId"], account.hex_id(r["txHash"], 64)): r
                        for r in payload["journal"] if r["event"] == "RECEIPT"}
    submissions = {(r["chainId"], account.hex_id(r["txHash"], 64)): r
                   for r in payload["journal"] if r["event"] in ("SUBMIT", "REPLACE")}
    return checked, {key: (value, journal_receipts[key], submissions[key]) for key, value in expenses.items()}


def intent_sides(rows, by_chain, costs, account):
    groups = set()
    bound = set()
    output = []
    for row in rows:
        intent = account.hex_id(row["digest"], 64)
        source, destination = (account.uint(row[side]["chainId"]) for side in ("source", "destination"))
        require(intent not in groups and source != destination and source in by_chain and destination in by_chain,
                "Invalid Cross-chain intent scope")
        groups.add(intent)
        item = {"digest": intent}
        for side in ("source", "destination"):
            ref = row[side]
            chain = account.uint(ref["chainId"])
            key = chain, account.hex_id(ref["txHash"], 64)
            cost = costs[key]
            require(key not in bound and cost["intentDigest"] == intent, "Cross-chain cost reference duplicated or mismatched")
            bound.add(key)
            item[side] = {"chainId": chain, "txHash": key[1], "assetId": cost["assetId"],
                          "decimals": cost["decimals"], "amount": cost["amount"], "status": cost["status"]}
        output.append(item)
    return output


def review(data, loaded):
    account, accounting = loaded
    out = {"status": "NOT_RUN", "operations": "BLOCKED", "actualSignature": "NOT_RUN",
           "usdAndLqusdConversion": "BLOCKED", "operatorApproval": "BLOCKED", "actualFunding": "NOT_RUN"}
    try:
        if data["source"] != "SYNTHETIC":
            return {**out, "status": "BLOCKED", "reason": "Explicit synthetic provenance required"}
        require(data["baseline"] == BASE, "Baseline differs")
        by_chain = profiles(data["profiles"], account)
        out["chains"] = {chain: {"support": "CANDIDATE_ONLY", "trustAnchor": "NOT_RUN",
            "transactionInclusion": "NOT_RUN", "receiptInclusion": "NOT_RUN", "finality": "NOT_RUN"}
                         for chain in by_chain}
        refs, _ = account.history(data["snapshots"])
        ledger, ledger_index = accounting_index(data["accounting"], by_chain, accounting, account)
        out["ledger"] = ledger
        if ledger["status"] != "PASS":
            return {**out, "status": ledger["status"], "reason": ledger.get("reason", "Accounting evidence unavailable")}
        indexed, transactions, slots, charges, nonces, totals = {}, set(), set(), set(), set(), {}
        verified_ledgers = set()
        for cost in data["costs"]:
            chain = account.uint(cost["transaction"]["chainId"])
            profile = by_chain[chain]
            tx, execution, total = fee(cost, profile, account)
            tx_key = tx[:2]
            require(tx_key not in transactions and (chain, *tx[2:]) not in slots,
                    "Duplicate transaction or receipt index")
            transactions.add(tx_key)
            slots.add((chain, *tx[2:]))
            result = {"chainId": chain, "txHash": tx[1], "assetId": cost["assetId"],
                      "decimals": cost["decimals"], "amount": total, "executionCost": execution,
                      "intentDigest": account.hex_id(cost["intentDigest"], 64),
                      "model": profile["model"], "status": "PASS", "budget": "NOT_RUN"}
            if total is None:
                result.update(status="BLOCKED", budget="BLOCKED", reason="Non-EVM fee model needs chain-specific verifier")
            else:
                user, nonce = auth_scope(cost, profile, refs, account)
                op = chain, user, nonce
                payer_nonce = chain, account.address(cost["payer"]), account.uint(cost["payerNonce"])
                require(op not in charges and payer_nonce not in nonces, "Duplicate user/sponsor charge or payer nonce")
                charges.add(op)
                nonces.add(payer_nonce)
                if cost["mode"] == "SPONSORED" and profile["model"] == "EVM":
                    expense, receipt, submitted = ledger_index[tx_key]
                    require(expense["cost"] == total and account.address(cost["payer"]) == expense["payer"]
                            and account.uint(cost["maxCost"]) == account.uint(submitted["cap"])
                            and account.uint(cost["transaction"]["gasLimit"]) == account.uint(submitted["gasLimit"])
                            and account.uint(cost["transaction"]["maxGasPrice"]) == account.uint(submitted["maxGasPrice"])
                            and user == account.address(submitted["account"])
                            and account.hex_id(cost["sponsorshipDigest"], 64) == account.hex_id(submitted["authorization"], 64)
                            and account.uint(cost["payerNonce"]) == account.uint(receipt["payerNonce"])
                            and account.hex_id(receipt["blockHash"], 64) == tx[2]
                            and cost["receipt"]["gasUsed"] == receipt["gasUsed"]
                            and cost["receipt"]["effectiveGasPrice"] == receipt["effectiveGasPrice"]
                            and cost["receipt"]["outcome"] == expense["outcome"],
                            "Cost, fee components or receipt anchor differs from sponsor ledger")
                    verified_ledgers.add(tx_key)
                    result["budget"] = "PASS"
                elif cost["mode"] == "DIRECT":
                    require(tx_key not in ledger_index, "Direct gas is also charged to sponsor")
                    result["budget"] = "DIRECT_EXCLUDED"
                else:
                    result.update(status="BLOCKED", budget="BLOCKED",
                                  reason="L2 data component compared; L2 sponsor accounting policy unavailable")
                key = chain, cost["assetId"], cost["decimals"]
                totals[key] = account.uint(totals.get(key, 0) + total)
            indexed[tx_key] = result
        if verified_ledgers != set(ledger_index) or not indexed:
            return {**out, "status": "NOT_RUN", "reason": "Cost reference for each settlement is required"}
        out["costs"] = list(indexed.values())
        out["totalsByAsset"] = [{"chainId": c, "assetId": a, "decimals": d, "amount": v}
                                for (c,a,d),v in sorted(totals.items())]
        out["crossChainCosts"] = intent_sides(data["crossChainIntents"], by_chain, indexed, account)
        out["status"] = "BLOCKED" if any(row["status"] == "BLOCKED" for row in indexed.values()) else "PASS"
    except ApprovalMissing as error:
        out.update(status="BLOCKED", reason=str(error))
    except KeyError as error:
        out.update(status="NOT_RUN", reason=f"Evidence missing: {error}")
    except (ValueError, TypeError, AttributeError) as error:
        out.update(status="FAIL", reason=str(error))
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, type=Path)
    parser.add_argument("fixture", type=Path)
    args = parser.parse_args()
    try:
        loaded = load(args.repo)
        data = json.loads(args.fixture.read_bytes(), object_pairs_hook=loaded[0].unique_object)
        result = review(data, loaded)
    except FileNotFoundError as error:
        result = {"status": "NOT_RUN", "operations": "BLOCKED", "reason": str(error)}
    except (OSError, ValueError) as error:
        result = {"status": "FAIL", "operations": "BLOCKED", "reason": str(error)}
    print(json.dumps(result, indent=2))
    return CODES[result["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
