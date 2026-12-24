#!/usr/bin/env python3
"""Read-only synthetic Cross-chain Intent evidence consistency review."""

import re

SOURCE = {"order", "escrow", "dispatch", "refund"}
DESTINATION = {"delivery", "receipt", "execution", "settlement", "terminal_non_execution"}
KINDS = SOURCE | DESTINATION
MAX_UINT = 2**256 - 1


def result(status, **fields):
    return {"status": status, **fields}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def uint(value, name, minimum=0, maximum=MAX_UINT):
    require(type(value) is int and minimum <= value <= maximum, "Invalid integer: " + name)
    return value


def identifier(value, width, name):
    require(isinstance(value, str) and re.fullmatch(r"0x[0-9a-fA-F]{" + str(width) + "}", value)
            and int(value, 16) > 0, "Invalid identifier: " + name)
    return value.lower()


def fields(value, keys, label):
    require(isinstance(value, dict) and set(value) == set(keys.split()), "Wrong fields: " + label)


def unique_object(pairs):
    value = {}
    for key, entry in pairs:
        require(key not in value, "Duplicate JSON key: " + key)
        value[key] = entry
    return value


def domain(row):
    fields(row, "chainId contracts asset", "chain domain")
    chain = uint(row["chainId"], "chain ID", 1)
    asset = row["asset"]
    fields(asset, "address decimals", "asset")
    require(isinstance(row["contracts"], dict), "Invalid contracts")
    return (chain, identifier(asset["address"], 40, "token"),
            uint(asset["decimals"], "decimals", maximum=255))


def route_summary(case):
    fields(case, "source intent sourceDomain destinationDomain adapter policies events", "case")
    require(case["source"] == "SYNTHETIC", "Only synthetic cases are accepted")
    domains = [case["sourceDomain"], case["destinationDomain"]]
    source, target = map(domain, domains)
    require(source[0] != target[0], "Same-chain case is not a cross-chain case")
    for side, kinds in zip(domains, (SOURCE, DESTINATION)):
        require(set(side["contracts"]) == kinds, "Incomplete or unknown role contracts")
        for address in side["contracts"].values():
            identifier(address, 40, "role contract")
    intent = case["intent"]
    fields(intent, "orderId digest messageId recipient sourceAmount minimumOut destinationDeadline", "Intent")
    for key in ("orderId", "digest", "messageId"):
        identifier(intent[key], 64, key)
    identifier(intent["recipient"], 40, "recipient")
    for key in ("sourceAmount", "minimumOut", "destinationDeadline"):
        uint(intent[key], key, 1)
    return source, target, intent


def policy_at_dispatch(case, dispatch):
    binding = case["adapter"]
    fields(binding, "id version policyHash", "adapter commitment")
    identifier(binding["id"], 64, "Adapter ID")
    uint(binding["version"], "Adapter version", 1)
    identifier(binding["policyHash"], 64, "policy hash")
    previous = -1
    active = None
    versions = set()
    for row in case["policies"]:
        fields(row, "id version policyHash activateAtSourceBlock", "policy change")
        require(identifier(row["id"], 64, "policy Adapter ID") == binding["id"].lower(), "Mixed Adapter policy history")
        version = uint(row["version"], "policy version", 1)
        block = uint(row["activateAtSourceBlock"], "activation block")
        identifier(row["policyHash"], 64, "policy hash")
        require(block > previous and version not in versions, "Duplicate version or ambiguous activation order")
        previous = block
        versions.add(version)
        if dispatch is not None and block <= dispatch["loc"]["blockNumber"]:
            active = row
    if dispatch is None or active is None:
        return result("NOT_RUN", reason="No dispatch or effective source policy record")
    require(active["version"] == binding["version"] and active["policyHash"].lower() == binding["policyHash"].lower(),
            "Dispatch policy differs from Intent-bound Adapter version")
    return result("PASS", scope="synthetic dispatch-block policy binding")


def validate_event(event, case, intent, domains, blocks, hashes, slots, tx_blocks):
    kind = event.get("kind")
    require(kind in KINDS, "Unknown event kind")
    extras = {
        "order": "asset decimals amount destination", "escrow": "asset decimals amount",
        "dispatch": "asset decimals amount destination",
        "delivery": "",
        "receipt": "asset decimals recipient amount",
        "execution": "asset decimals recipient amount outcome",
        "settlement": "asset decimals recipient amount",
        "terminal_non_execution": "terminalProof",
        "refund": "asset decimals amount destinationProof",
    }
    common = "kind loc orderId intentDigest adapter"
    if kind != "order":
        common += " messageId"
    fields(event, (common + " " + extras[kind]).strip(), "event " + kind)
    side = 0 if kind in SOURCE else 1
    chain, token, decimals = domains[side]
    config = case["sourceDomain"] if side == 0 else case["destinationDomain"]
    loc = event["loc"]
    fields(loc, "chainId contract blockNumber blockHash txHash logIndex timestamp", "event location")
    require(uint(loc["chainId"], "event chain ID", 1) == chain, "Wrong chain: " + kind)
    contract = identifier(loc["contract"], 40, "event contract")
    require(contract == config["contracts"][kind].lower(), "Wrong contract: " + kind)
    height = uint(loc["blockNumber"], "block number")
    timestamp = uint(loc["timestamp"], "block timestamp")
    block_hash = identifier(loc["blockHash"], 64, "block hash")
    tx_hash = identifier(loc["txHash"], 64, "transaction hash")
    index = uint(loc["logIndex"], "block-wide log index")
    require(blocks.setdefault((chain, height), (block_hash, timestamp)) == (block_hash, timestamp),
            "Conflicting block anchors on the same chain")
    require(hashes.setdefault((chain, block_hash), height) == height, "Block hash reused at a different height")
    require(tx_blocks.setdefault((chain, tx_hash), block_hash) == block_hash, "Transaction appears in conflicting blocks")
    slot = (chain, block_hash, index)
    require(slot not in slots, "Duplicate log location")
    slots.add(slot)
    for field, expected in (("orderId", "orderId"), ("intentDigest", "digest"), ("messageId", "messageId")):
        if field in event:
            require(identifier(event[field], 64, field) == intent[expected].lower(), "Wrong " + field)
    adapter = event["adapter"]
    fields(adapter, "id version policyHash", "event Adapter")
    binding = case["adapter"]
    for key in ("id", "policyHash"):
        require(identifier(adapter[key], 64, key) == identifier(binding[key], 64, key), "Conflicting Adapter " + key)
    require(uint(adapter["version"], "event Adapter version", 1) == uint(binding["version"], "bound Adapter version", 1),
            "Conflicting Adapter version")
    if "asset" in event:
        require(identifier(event["asset"], 40, "event asset") == token
                and uint(event["decimals"], "event decimals", maximum=255) == decimals, "Wrong asset or unit: " + kind)
        amount = uint(event["amount"], "amount")
        if side == 0:
            require(amount == intent["sourceAmount"], "Mismatched source amount")
        elif kind != "execution":
            require(amount > 0, "Zero destination amount")
    if "destination" in event:
        dst = event["destination"]
        fields(dst, "chainId deliveryContract asset decimals recipient minimumOut deadline", "destination commitment")
        target = domains[1]
        require(uint(dst["chainId"], "destination chain", 1) == target[0], "Wrong committed destination chain")
        require(identifier(dst["deliveryContract"], 40, "destination contract")
                == case["destinationDomain"]["contracts"]["delivery"].lower(), "Wrong committed destination contract")
        require(identifier(dst["asset"], 40, "destination asset") == target[1]
                and uint(dst["decimals"], "destination decimals", maximum=255) == target[2],
                "Wrong committed destination asset or unit")
        require(identifier(dst["recipient"], 40, "destination recipient") == intent["recipient"].lower()
                and uint(dst["minimumOut"], "minimum output") == intent["minimumOut"]
                and uint(dst["deadline"], "destination deadline") == intent["destinationDeadline"],
                "Wrong committed destination terms")
    if "recipient" in event:
        require(identifier(event["recipient"], 40, "destination recipient") == intent["recipient"].lower(),
                "Wrong destination recipient")
    if kind == "terminal_non_execution":
        proof = event["terminalProof"]
        fields(proof, "id type disposition", "synthetic terminal witness")
        identifier(proof["id"], 64, "terminal proof ref")
        require(proof["type"] == "SYNTHETIC_TERMINAL_WITNESS" and proof["disposition"] == "CLOSED_NO_EXECUTION",
                "Wrong terminal witness kind")
    if kind == "refund":
        identifier(event["destinationProof"], 64, "refund terminal proof ref")
    return kind


def ordered(events, sequence):
    current = [events[kind]["loc"] for kind in sequence if kind in events]
    for left, right in zip(current, current[1:]):
        require((left["blockNumber"], left["logIndex"]) < (right["blockNumber"], right["logIndex"])
                and left["timestamp"] <= right["timestamp"], "Invalid same-chain event order")


def review(case):
    src, dst, intent = route_summary(case)
    require(isinstance(case["events"], list) and len(case["events"]) <= 64
            and isinstance(case["policies"], list), "Invalid evidence lists")
    events, blocks, hashes, slots, tx_blocks = {}, {}, {}, set(), {}
    for entry in case["events"]:
        kind = validate_event(entry, case, intent, (src, dst), blocks, hashes, slots, tx_blocks)
        require(kind not in events, "Duplicate lifecycle evidence: " + kind)
        events[kind] = entry
    policy = policy_at_dispatch(case, events.get("dispatch"))
    ordered(events, ("order", "escrow", "dispatch", "refund"))
    ordered(events, ("delivery", "receipt", "execution", "settlement"))
    ordered(events, ("delivery", "execution", "terminal_non_execution"))
    execution = events.get("execution")
    receipt = events.get("receipt")
    settlement = events.get("settlement")
    refund = events.get("refund")
    terminal = events.get("terminal_non_execution")
    late = [kind for kind in ("delivery", "receipt", "execution")
            if kind in events and events[kind]["loc"]["timestamp"] > intent["destinationDeadline"]]
    if execution is not None:
        outcome, amount = execution["outcome"], execution["amount"]
        minimum = intent["minimumOut"]
        require((outcome == "success" and amount >= minimum)
                or (outcome == "failed" and amount == 0)
                or (outcome == "partial" and 0 < amount < minimum), "Outcome contradicts minimum or executed amount")
        if outcome == "success":
            require("execution" not in late, "Successful execution after destination deadline")
    if settlement is not None and execution is not None:
        require(execution["outcome"] == "success" and settlement["amount"] == execution["amount"],
                "Settlement contradicts destination execution")
    if receipt is not None and execution is not None:
        require(execution["amount"] <= receipt["amount"], "Execution amount exceeds destination receipt in this fixture model")
    if settlement is not None and receipt is not None:
        require(settlement["amount"] <= receipt["amount"], "Settlement amount exceeds destination receipt")
    positive_effect = receipt is not None or settlement is not None or (execution is not None and execution["amount"] > 0)
    require(not (positive_effect and refund), "Destination effect and source refund conflict")
    require(not (positive_effect and terminal), "Destination effect contradicts terminal non-execution")
    if terminal is not None:
        require(terminal["loc"]["timestamp"] >= intent["destinationDeadline"], "Premature terminal witness")
    if refund is not None and terminal is not None:
        require(refund["destinationProof"].lower() == terminal["terminalProof"]["id"].lower(),
                "Refund points to a different terminal witness")

    base = {"order", "escrow", "dispatch"}
    proof = result("NOT_RUN", reason="No synthetic terminal non-execution witness")
    if terminal is not None:
        proof = result("PASS", scope="synthetic closed-state evidence consistency only")
    refund_gate = result("NOT_RUN", reason="No refund record")
    if refund is not None:
        refund_gate = (result("PASS", scope="synthetic refund linkage only") if terminal is not None
                       and base <= events.keys() and policy["status"] == "PASS"
                       else result("BLOCKED", reason="Source history, policy or destination terminal witness absent"))
    if refund_gate["status"] == "PASS":
        lifecycle = "REFUND_RECORDED"
    elif refund is not None:
        lifecycle = "UNCONFIRMED"
    elif settlement is not None and base | {"delivery", "receipt", "execution"} <= events.keys() and policy["status"] == "PASS":
        lifecycle = "SETTLED"
    elif terminal is not None:
        lifecycle = "EXPIRED_TERMINAL"
    elif execution is not None and execution["outcome"] in {"failed", "partial"}:
        lifecycle = execution["outcome"].upper()
    elif late:
        lifecycle = "LATE_ARRIVAL"
    elif execution is not None and execution["outcome"] == "success":
        lifecycle = "EXECUTED_UNSETTLED"
    else:
        lifecycle = "UNCONFIRMED"
    evidence = {kind: result("PASS", scope="synthetic record consistency") if kind in events
                else result("NOT_RUN", reason="Evidence absent") for kind in sorted(KINDS)}
    required = base | ({"terminal_non_execution", "refund"} if refund is not None
                       else {"delivery", "receipt", "execution", "settlement"})
    missing = sorted(required - events.keys())
    overall = "BLOCKED" if refund_gate["status"] == "BLOCKED" else (
        "NOT_RUN" if missing or policy["status"] != "PASS" else "PASS")
    return {
        "source": "SYNTHETIC", "lifecycle": lifecycle, "offlineConsistency": result(overall, missing=missing),
        "evidence": evidence, "lateStages": late, "policyAtDispatch": policy, "terminalWitness": proof,
        "refundEvidence": refund_gate,
    }


def report(case):
    output = {
        "crossChainE2e": result("BLOCKED"), "bsc97CompetitiveIntentE2e": result("BLOCKED"),
        "routeApproval": result("BLOCKED"), "operationalSupport": False,
        "finality": {"source": result("NOT_RUN"), "destination": result("NOT_RUN")},
    }
    try:
        output.update(review(case))
    except KeyError as error:
        output["offlineConsistency"] = result("NOT_RUN", reason=f"Required field absent: {error}")
    except (ValueError, TypeError, AttributeError) as error:
        output["offlineConsistency"] = result("FAIL", reason=str(error))
    return output
