#!/usr/bin/env python3
"""Independently reconcile synthetic sponsorship accounting statements."""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent
BASE = "5d385b4705ecaab1aec3ab5adcc5983cdc0b9a36"
LIMIT = 2**256
DAY = 86400
LANES = ("GENERAL", "EMERGENCY")
CODES = {"PASS": 0, "FAIL": 1, "NOT_RUN": 2, "BLOCKED": 3}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def integer(value):
    require(type(value) is int and 0 <= value < LIMIT, "Expected uint256 integer")
    return value


def identifier(value, width):
    require(isinstance(value, str) and re.fullmatch(r"0x[0-9a-fA-F]{%d}" % width, value)
            and int(value, 16) != 0, "Invalid identifier")
    return value.lower()


def addr(value):
    return identifier(value, 40)


def digest(value):
    return identifier(value, 64)


def month(value):
    return datetime.fromtimestamp(value, timezone.utc).strftime("%Y-%m")


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "Duplicate JSON key")
        result[key] = value
    return result


def verify(path, checksum):
    require(sha256(path.read_bytes()).hexdigest() == checksum, f"Integrity mismatch: {path.name}")


def verify_inputs(repo):
    for line in (HERE / "upstream.sha256").read_text().splitlines():
        checksum, name = line.split("  ", 1)
        verify(repo / name, checksum)


def policies(rows):
    result, seen_chains = {}, set()
    for row in rows:
        key = integer(row["chainId"]), addr(row["relay"])
        unit = row["nativeUnit"]
        decimals = integer(row["decimals"])
        require(key[0] and key[0] not in seen_chains and isinstance(unit, str) and unit and decimals <= 255,
                "Invalid or repeated scope")
        seen_chains.add(key[0])
        payer_caps = {}
        attestor = addr(row["attestor"])
        for entry in row["payerCaps"]:
            payer = addr(entry["payer"])
            require(payer not in payer_caps and payer not in (attestor, key[1]), "Conflicting payer role")
            payer_caps[payer] = integer(entry["dailyCap"])
        result[key] = {"unit": unit, "decimals": decimals, "attestor": attestor, "payerCaps": payer_caps,
                       "lanes": {lane: integer(row["syntheticNativeLaneCaps"][lane]) for lane in LANES}}
    return result


class Journal:
    def __init__(self, scope, policy):
        self.scope = scope
        self.policy = policy
        self.transactions = {}
        self.accounts = {}
        self.by_nonce = {}
        self.reservations = {}
        self.reservation_history = set()
        self.outer_seen = set()
        self.daily = {}
        self.spent = {}
        self.expenses = []
        self.clock = 0
        self.halt = False

    def bucket(self, payer, at):
        return self.daily.setdefault((payer, at // DAY), {"reserved": 0, "sharedSpent": 0, "payerSpent": 0})

    def pending(self, lane):
        return integer(sum(row["cap"] for row in self.reservations.values() if row["lane"] == lane))

    def submit(self, row, tx, at, replace):
        payer, authorization = addr(row["payer"]), digest(row["authorization"])
        account = addr(row["account"])
        state = addr(row["owner"]), integer(row["accountEpoch"])
        require(self.accounts[account] == state, "Stale account ownership or epoch at submission")
        nonce, cap = integer(row["payerNonce"]), integer(row["cap"])
        require(tx not in self.transactions and payer in self.policy["payerCaps"] and cap > 0,
                "Unknown payer, zero cap or repeated transaction")
        key = payer, nonce
        if replace:
            original_id = digest(row["replaces"])
            original = self.transactions[original_id]
            require(self.by_nonce.get(key) == original_id and original["authorization"] == authorization
                    and original["account"] == account
                    and original["state"] in ("SUBMITTED", "CANCELLED_OBSERVED", "EXPIRED_OBSERVED")
                    and original["reservation"] is None, "Invalid replacement or pending reservation")
            original["state"] = "REPLACED"
        else:
            require(key not in self.by_nonce, "Repeated payer nonce")
        self.by_nonce[key] = tx
        limit, price = integer(row["gasLimit"]), integer(row["maxGasPrice"])
        require(limit > 0 and price > 0 and integer(limit * price) == cap, "Fee envelope and cap differ")
        self.transactions[tx] = {"payer": payer, "payerNonce": nonce, "authorization": authorization,
                                 "account": account, "cap": cap, "limit": limit, "price": price, "at": at,
                                 "state": "SUBMITTED", "reservation": None}

    def reserve(self, row, tx, record, at):
        key, lane = digest(row["reservation"]), row["lane"]
        require(not self.halt and record["state"] == "SUBMITTED" and record["reservation"] is None
                and key not in self.reservation_history and lane in LANES
                and record["authorization"] not in self.reservation_history
                and record["authorization"] not in self.outer_seen, "Invalid or duplicate reservation")
        require(key == record["authorization"] and integer(row["amount"]) == record["cap"],
                "Reservation authorization or cap differs")
        cap = record["cap"]
        payer = record["payer"]
        bucket = self.bucket(payer, at)
        require(bucket["reserved"] + bucket["sharedSpent"] + cap <= self.policy["payerCaps"][payer],
                "Combined daily reservations exceed payer cap")
        require(self.pending(lane) + self.spent.get((month(at), lane), 0) + cap <= self.policy["lanes"][lane],
                "Combined or carried reservations exceed synthetic monthly lane cap")
        bucket["reserved"] += cap
        record["reservation"] = key
        self.reservation_history.add(key)
        self.reservations[key] = {"payer": payer, "cap": cap, "lane": lane, "at": at, "txHash": tx,
                                  "blockHash": digest(row["blockHash"])}

    def settle(self, row, tx, record, at):
        require(record["state"] not in ("SETTLED", "REPLACED"), "Duplicate or replaced transaction settlement")
        require(addr(row["attestor"]) == self.policy["attestor"] and addr(row["payer"]) == record["payer"]
                and integer(row["payerNonce"]) == record["payerNonce"]
                and digest(row["authorization"]) == record["authorization"], "Attestor, payer or authorization mismatch")
        mined = integer(row["minedAt"])
        require(record["at"] <= mined <= at, "Receipt chronology mismatch")
        block = digest(row["blockHash"])
        gas, price = integer(row["gasUsed"]), integer(row["effectiveGasPrice"])
        require(0 < gas <= record["limit"] and price > 0, "Invalid gas usage")
        cost = integer(gas * price)
        outcome = row["outcome"]
        require(outcome in ("SUCCESS", "EXECUTION_REVERT", "OUTER_REVERT")
                and integer(row["receiptStatus"]) == int(outcome != "OUTER_REVERT"),
                "Receipt status and outcome differ")
        if outcome == "OUTER_REVERT":
            require("relaySuccess" not in row, "Outer revert cannot report a relay execution result")
        else:
            require(row["relaySuccess"] is (outcome == "SUCCESS"), "Relay execution outcome differs")
        payer = record["payer"]
        key = record["authorization"]
        bucket = self.bucket(payer, mined)
        bucket["payerSpent"] = integer(bucket["payerSpent"] + cost)
        released, lane = 0, "UNCLASSIFIED"
        shared = True
        if outcome == "OUTER_REVERT":
            require(record["reservation"] is None, "Reverted transaction cannot own a reservation")
            shared = key not in self.outer_seen and key not in self.reservation_history
            self.outer_seen.add(key)
        else:
            reservation = self.reservations.get(key)
            require(reservation is not None, "Reserved receipt lacks live reservation")
            require(record["reservation"] == key and reservation["txHash"] == tx
                    and reservation["blockHash"] == block and reservation["at"] == mined,
                    "Receipt does not bind to reservation")
            lane = reservation["lane"]
            bucket["reserved"] -= reservation["cap"]
            released = max(reservation["cap"] - cost, 0)
            self.reservations.pop(key)
        if shared:
            bucket["sharedSpent"] = integer(bucket["sharedSpent"] + cost)
            spend_key = month(mined), lane
            self.spent[spend_key] = integer(self.spent.get(spend_key, 0) + cost)
        violation = cost > record["cap"] or price > record["price"]
        overrun = (bucket["sharedSpent"] + bucket["reserved"] > self.policy["payerCaps"][payer]
                   or (lane in LANES and (self.pending(lane) if month(at) == month(mined) else 0)
                       + self.spent[(month(mined), lane)] > self.policy["lanes"][lane]))
        halt_review = violation or (shared and overrun)
        self.halt = self.halt or halt_review
        record["state"] = "SETTLED"
        require(integer(row["claimedCost"]) == cost and integer(row["claimedRelease"]) == released
                and row["claimedSharedDebit"] is shared and row["claimedHaltReview"] is halt_review,
                "Claimed expense, release, shared debit or halt flag disagrees")
        self.expenses.append({"txHash": tx, "payer": payer, "outcome": outcome, "cost": cost,
                              "released": released, "lane": lane, "sharedDebit": shared,
                              "haltReview": halt_review})

    def apply(self, row):
        at = integer(row["at"])
        require(at >= self.clock and row["nativeUnit"] == self.policy["unit"]
                and integer(row["decimals"]) == self.policy["decimals"], "Journal ordering or native unit mismatch")
        self.clock = at
        kind = row["event"]
        if kind == "ACCOUNT_EPOCH":
            account = addr(row["account"])
            owner, epoch = addr(row["owner"]), integer(row["accountEpoch"])
            require(epoch > 0 and (account not in self.accounts or epoch == self.accounts[account][1] + 1),
                    "Invalid synthetic epoch observation")
            self.accounts[account] = owner, epoch
            return
        tx = digest(row["txHash"])
        if kind in ("SUBMIT", "REPLACE"):
            self.submit(row, tx, at, kind == "REPLACE")
            return
        record = self.transactions[tx]
        if kind == "RESERVE":
            self.reserve(row, tx, record, at)
        elif kind == "RECEIPT":
            self.settle(row, tx, record, at)
        else:
            require(kind in ("CANCELLED", "EXPIRED") and record["state"] not in ("SETTLED", "REPLACED")
                    and not any(k in row for k in ("amount", "claimedRelease", "claimedCost")),
                    "Invalid state observation or unauthorized ledger effect")
            record["state"] = kind + "_OBSERVED"

    def statement(self, as_of):
        calendar_month = month(as_of)
        return {
            "chainId": self.scope[0], "relay": self.scope[1], "nativeUnit": self.policy["unit"],
            "decimals": self.policy["decimals"], "haltReview": self.halt,
            "daily": [{"payer": payer, "dayUtc": day, **entry,
                       "available": max(self.policy["payerCaps"][payer] - entry["reserved"] - entry["sharedSpent"], 0)}
                      for (payer, day), entry in sorted(self.daily.items())],
            "monthlyNativeSpent": [{"monthUtc": m, "lane": lane, "amount": amount}
                                   for (m, lane), amount in sorted(self.spent.items())],
            "activeMonthlyLanes": [{"lane": lane, "monthUtc": calendar_month, "pending": self.pending(lane),
                                    "carried": sum(r["cap"] for r in self.reservations.values()
                                                   if r["lane"] == lane and month(r["at"]) < calendar_month),
                                    "spent": self.spent.get((calendar_month, lane), 0), "cap": self.policy["lanes"][lane]}
                                   for lane in LANES],
            "pending": [{"reservation": key, **row} for key,row in sorted(self.reservations.items())],
            "transactions": [{"txHash": key, "state": row["state"]} for key,row in sorted(self.transactions.items())],
            "expenses": self.expenses,
        }


def review(data):
    out = {"status": "NOT_RUN", "operations": "BLOCKED", "actualFunding": "NOT_RUN",
           "operatorIndependence": "NOT_RUN", "receiptAuthenticity": "NOT_RUN", "finality": "NOT_RUN",
           "monthlyUsdCompliance": "BLOCKED", "lqusdConversion": "BLOCKED"}
    try:
        if data["source"] != "SYNTHETIC":
            return {**out, "status": "BLOCKED", "reason": "Explicit synthetic provenance required"}
        require(data["baseline"] == BASE and data["openingLedger"] == "EMPTY_SYNTHETIC_WINDOW",
                "Baseline or opening ledger differs")
        journals = {key: Journal(key, policy) for key, policy in policies(data["policies"]).items()}
        rows = data["journal"]
        if not rows:
            return {**out, "reason": "Journal evidence missing"}
        as_of = integer(data["asOf"])
        for row in rows:
            require(integer(row["at"]) <= as_of, "Journal event beyond closing cutoff")
            journals[integer(row["chainId"]), addr(row["relay"])].apply(row)
        computed = [journal.statement(as_of) for _, journal in sorted(journals.items())]
        supplied = data["claimedStatement"]
        require(json.dumps(computed, sort_keys=True) == json.dumps(supplied, sort_keys=True),
                "Closing statement differs from independent replay")
        return {**out, "status": "PASS", "scope": "SYNTHETIC_ACCOUNTING_ONLY", "statement": computed}
    except KeyError as error:
        return {**out, "reason": f"Evidence absent: {error}"}
    except (ValueError, TypeError, AttributeError, OverflowError, OSError) as error:
        return {**out, "status": "FAIL", "reason": str(error)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, type=Path)
    parser.add_argument("fixture", type=Path)
    args = parser.parse_args()
    try:
        verify_inputs(args.repo)
        result = review(json.loads(args.fixture.read_bytes(), object_pairs_hook=unique_object))
    except FileNotFoundError as error:
        result = {"status": "NOT_RUN", "operations": "BLOCKED", "reason": str(error)}
    except (OSError, ValueError) as error:
        result = {"status": "FAIL", "operations": "BLOCKED", "reason": str(error)}
    print(json.dumps(result, indent=2))
    return CODES[result["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
