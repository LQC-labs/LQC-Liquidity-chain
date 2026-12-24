#!/usr/bin/env python3
"""Link synthetic cross-chain settlement records without network access."""
import re
from hashlib import sha256

BLOCK = ("chainId", "blockNumber", "blockHash")
TX = (*BLOCK, "txHash")
LOG = (*TX, "logIndex")
IDENTITY = ("intentDigest", "messageId", "solver", "quoteHash")


def state(status, **fields):
    return {"status": status, **fields}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def fields(row, keys):
    return tuple(row[key].lower() if isinstance(row[key], str) else row[key] for key in keys)


def number(value):
    require(type(value) is int and value >= 0, "Expected nonnegative integer")
    return value


def hex_id(value, size):
    require(isinstance(value, str) and re.fullmatch(r"0x[0-9a-fA-F]{%d}" % (2 * size), value),
            f"Expected {size}-byte hexadecimal identifier")
    return value.lower()


def index_loc(row):
    return number(row["chainId"]), number(row["blockNumber"]), hex_id(row["blockHash"], 32)


def locate(row):
    return (*index_loc(row), hex_id(row["txHash"], 32), number(row["logIndex"]))


def match_logs(rows, expected, chains):
    logs, slots, transactions, headers, heights = {}, set(), set(), {}, {}
    header_bytes = {}
    byte_gaps = []
    for row in rows:
        chain, height, block_hash = index_loc(row)
        tx = hex_id(row["txHash"], 32)
        idx = number(row["transactionIndex"])
        receipt = row["receipt"]
        header = row["header"]
        require(chain in chains and index_loc(receipt) == (chain, height, block_hash)
                and index_loc(header) == (chain, height, block_hash)
                and hex_id(receipt["txHash"], 32) == tx
                and number(receipt["transactionIndex"]) == idx, "Transaction/receipt/header binding mismatch")
        require((chain, block_hash, idx) not in slots and (chain, tx) not in transactions,
                "Repeated transaction or block transaction index")
        slots.add((chain, block_hash, idx))
        transactions.add((chain, tx))
        require(headers.setdefault((chain, block_hash), height) == height
                and heights.setdefault((chain, height), block_hash) == block_hash, "Conflicting block records")
        for label, record in (("transaction", row), ("receipt", receipt), ("header", header)):
            if "rawHex" not in record or "sha256" not in record:
                byte_gaps.append((chain, tx, label))
                continue
            raw = record["rawHex"]
            require(isinstance(raw, str) and re.fullmatch(r"(?:[0-9a-fA-F]{2})+", raw)
                    and sha256(bytes.fromhex(raw)).hexdigest() == record["sha256"],
                    f"Synthetic {label} bytes/checksum mismatch")
        if "rawHex" in header and "sha256" in header:
            require(header_bytes.setdefault((chain, block_hash), header["sha256"]) == header["sha256"],
                    "Conflicting header bytes for the same block")
        for offset, log in enumerate(receipt["logs"]):
            global_index = number(log["logIndex"])
            key = (chain, height, block_hash, global_index)
            require(key not in logs and number(log["receiptLogIndex"]) == offset,
                    "Duplicate block log or mismatched receipt-local index")
            logs[key] = (tx, hex_id(log["contract"], 20))
    missing = []
    for label, loc, contract in expected:
        chain, height, block_hash, tx, idx = locate(loc)
        entry = logs.get((chain, height, block_hash, idx))
        if entry is None:
            require(heights.get((chain, height), block_hash) == block_hash
                    and headers.get((chain, block_hash), height) == height,
                    f"Conflicting block for {label}")
            missing.append(label)
        else:
            require(entry == (tx, hex_id(contract, 20)), f"Receipt log binding mismatch: {label}")
    return (
        state("NOT_RUN", missing=missing) if missing else state("PASS", scope="synthetic log references"),
        state("NOT_RUN", missing=byte_gaps) if byte_gaps or missing or not rows
        else state("PASS", scope="synthetic file-byte SHA-256"),
    )


def check_reporter(rows, terminal, assignment, domain, expected, lifecycle):
    require(len(rows) <= 1, "Duplicate Reporter update")
    if not rows:
        return state("NOT_RUN", reason="Reporter record absent")
    row = rows[0]
    if terminal is None or assignment is None:
        return state("BLOCKED", reason="Reporter lacks linked terminal or assignment")
    loc = row["loc"]
    require(fields(row, IDENTITY) == fields(assignment, IDENTITY)
            and locate(row["terminal"]) == locate(terminal["loc"])
            and row["outcome"] == lifecycle
            and hex_id(loc["contract"], 20) == hex_id(domain["contract"], 20)
            and loc["chainId"] == domain["chainId"], "Reporter identity, contract or outcome mismatch")
    if loc["chainId"] == terminal["loc"]["chainId"]:
        require((loc["blockNumber"], loc["logIndex"]) >
                (terminal["loc"]["blockNumber"], terminal["loc"]["logIndex"]), "Reporter precedes terminal log")
    expected.append(("reporter", loc, loc["contract"]))
    return state("PASS", scope="synthetic terminal reference and single supplied update")


def reconcile(rows, domains, assignment, events, reserves, lifecycle):
    if not rows:
        return state("NOT_RUN", reason="Reconciliation records absent")
    seen = set()
    incomplete = False
    for row in rows:
        side = row["side"]
        require(side in domains and side not in seen, "Invalid or duplicate reconciliation side")
        seen.add(side)
        domain = domains[side]
        require(index_loc(row["at"])[0] == domain["chainId"]
                and fields(row, ("asset", "decimals")) == fields(domain["asset"], ("address", "decimals"))
                and assignment is not None and fields(row, IDENTITY) == fields(assignment, IDENTITY),
                "Reconciliation domain, unit or Solver identity mismatch")
        open_amount = number(row["unresolvedAmount"])
        claims = number(row["unresolvedClaims"])
        terminal = events.get({"SETTLED": "settlement", "REFUND_RECORDED": "refund"}.get(lifecycle))
        if terminal is None or row.get("terminal") is None:
            incomplete = True
            continue
        require(locate(row["terminal"]) == locate(terminal["loc"]), "Reconciliation terminal mismatch")
        if side == "source":
            release = reserves.get("release")
            if release is None:
                incomplete = True
                continue
            require(index_loc(row["at"]) == index_loc(release["at"])
                    and number(row["cumulativeExposure"]) == release["exposureAfter"],
                    "Source closing block or cumulative exposure mismatch")
        else:
            reference = terminal if lifecycle == "SETTLED" else events.get("terminal_non_execution")
            if reference is None:
                incomplete = True
                continue
            require(index_loc(row["at"]) == index_loc(reference["loc"]), "Destination closing block mismatch")
        require(open_amount == claims == 0, "Terminal reconciliation contains unresolved amounts or claims")
    if incomplete or seen != set(domains):
        return state("NOT_RUN", reason="Both terminal reconciliation snapshots required")
    return state("PASS", scope="supplied synthetic closing balances; independent inventory completeness unverified")


def inspect(payload, module, dependencies, result):
    if payload.get("source") != "SYNTHETIC":
        result["source"] = payload.get("source", "UNSPECIFIED")
        return {"input": state("BLOCKED", reason="Only explicit synthetic evidence bundles are supported")}
    if payload.get("flow") != "COMPETITIVE_INTENT":
        return {"input": state("BLOCKED", reason="Direct Swap and other flows excluded")}
    bundle = payload["solverEvidence"]
    require(bundle.get("source") == "SYNTHETIC", "Mixed input provenance")
    upstream = module.report(bundle, dependencies)
    result["upstream"] = upstream
    checks = {"solverAdapterIntent": upstream["offlineConsistency"]}
    if upstream["offlineConsistency"]["status"] == "FAIL":
        return checks
    case = bundle["registry"]["message"]
    legacy = upstream.get("registryEvidence", {}).get("legacyMessage", {})
    lifecycle = legacy.get("lifecycle", "UNCONFIRMED")
    result["lifecycle"] = lifecycle
    result["identity"] = {k: case["intent"][k] for k in ("digest", "messageId")}
    if lifecycle == "PARTIAL" or payload.get("compensation"):
        checks["partialOrCompensation"] = state("BLOCKED", reason="Approved compensation policy unavailable")
    domains = {"source": case["sourceDomain"], "destination": case["destinationDomain"]}
    result["chainIds"] = {side: row["chainId"] for side, row in domains.items()}
    expected = [(r["kind"], r["loc"], r["loc"]["contract"]) for r in case["events"]]
    for record in bundle.get("assignments", []) + bundle.get("reservations", []):
        expected.append((record.get("kind", "assignment"), record["at"], record["contract"]))
    assignments = bundle.get("assignments", [])
    assignment = assignments[0] if assignments else None
    events = {row["kind"]: row for row in case["events"]}
    reserves = {row["kind"]: row for row in bundle.get("reservations", [])}
    terminal = events.get({"SETTLED": "settlement", "REFUND_RECORDED": "refund"}.get(lifecycle))
    if terminal is None:
        checks["terminal"] = state("NOT_RUN", reason=lifecycle)
    reporter_rows = payload.get("reporter", [])
    checks["reporter"] = check_reporter(reporter_rows, terminal, assignment,
                                        payload.get("reporterDomain", {}), expected, lifecycle)
    if checks["reporter"]["status"] == "PASS" and upstream["checks"].get("release", {}).get("status") != "PASS":
        checks["reporter"] = state("BLOCKED", reason="Terminal release evidence lacks clearance")
    checks["reconciliation"] = reconcile(payload.get("reconciliation", []), domains, assignment,
                                          events, reserves, lifecycle)
    checks["logReferences"], checks["rawByteChecksums"] = match_logs(
        payload.get("transactions", []), expected, set(result["chainIds"].values()))
    return checks


def review(payload, loaded):
    result = {"source": "SYNTHETIC", "operationalSupport": False, "crossChainE2e": state("BLOCKED"),
              "bsc97CompetitiveIntentE2e": state("BLOCKED"), "actualSignatures": state("NOT_RUN"),
              "proofs": {side: {name: state("NOT_RUN") for name in
                        ("transactionInclusion", "receiptInclusion", "trustedAnchor", "canonicality", "finality")}
                         for side in ("source", "destination")}}
    try:
        result["checks"] = inspect(payload, *loaded, result)
        result["offlineConsistency"] = state(loaded[0].outcome_status(result["checks"]))
    except KeyError as error:
        result["offlineConsistency"] = state("NOT_RUN", reason=f"Required field absent: {error}")
    except (ValueError, TypeError, AttributeError) as error:
        result["offlineConsistency"] = state("FAIL", reason=str(error))
    return result
