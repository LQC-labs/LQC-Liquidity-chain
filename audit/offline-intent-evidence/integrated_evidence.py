#!/usr/bin/env python3
"""Read-only correlation of verified Intent, capacity and settlement inputs."""

import capacity_evidence as capacity
import intent_evidence as intent

EXECUTION = {"router", "receipt", "hub_settlement", "settlement", "exposure_release", "reporter", "reputation", "finality"}


def checked(status, **details):
    return {"status": status, **details}


def combine(statuses):
    for value in ("FAIL", "BLOCKED", "NOT_RUN"):
        if value in statuses:
            return value
    return "PASS"


def location(row, scope=None):
    """Normalized block and log identity. Log indices are block-wide."""
    origin = row if scope is None else scope
    return (origin["chainId"], origin["blockNumber"], origin["blockHash"].lower(),
            row["txHash"].lower(), row["logIndex"])


def bind_windows(payload, records, lifecycle, profile):
    checks = {}
    chain = profile["chainId"]
    profile = {**profile, "quote_book": profile["quoteBook"]}
    registry, vault, asset = (profile[key].lower() for key in ("registry", "bondVault", "asset"))
    chosen = records.get("selection")
    order = records.get("open")
    assigned = records.get("assignment")
    unit = payload.get("orderUnit")
    reference = payload.get("terminal")
    windows = payload.get("capacityWindows")

    if lifecycle != "settled" and EXECUTION & records.keys():
        return {"outcome": checked("FAIL", reason="Cancellation or expiry has settlement records")}
    if lifecycle == "settled" and reference is not None:
        return {"outcome": checked("FAIL", reason="Settlement has a conflicting cancellation or expiry reference")}

    if any(value is None for value in (chosen, order, assigned, unit, windows)):
        return {"crossDomain": checked("NOT_RUN", reason="Order, assignment, asset or accounting window absent")}
    if not isinstance(windows, list):
        raise ValueError("capacityWindows must be a list")
    intent_id = chosen["intentDigest"].lower()
    solver = chosen["solver"].lower()
    unit_fields = {"chainId", "blockNumber", "blockHash", "txHash", "logIndex", "contract", "orderId", "amountIn"}
    if set(unit) != unit_fields | {"asset", "decimals"}:
        raise ValueError("Invalid order unit witness")
    unit = {**unit, **intent.normalize({key: unit[key] for key in unit_fields}, unit_fields)}
    unit_amount = capacity.uint(unit["amountIn"], "order amount")
    decimals = capacity.uint(unit["decimals"], "order decimals", 255)
    if (capacity.identifier(unit["asset"], 40, "input asset") != asset or decimals != 18
            or capacity.identifier(unit["orderId"], 64, "unit order ID") != order["orderId"].lower()
            or unit_amount != order["amountIn"] or location(unit) != location(order)
            or capacity.identifier(unit["contract"], 40, "order contract") != order["contract"].lower()):
        return {"crossDomain": checked("FAIL", reason="Order asset, WBNB unit or order log does not match")}
    checks["crossDomain"] = checked("PASS", intentDigest=intent_id, solver=solver, asset=asset, decimals=decimals)

    seen_blocks, seen_hashes, slot_owners, tx_blocks = {}, {}, {}, {}

    def register(loc, label):
        chain_id, height, block_hash, tx, index = loc
        block = chain_id, height
        if seen_blocks.setdefault(block, block_hash) != block_hash:
            raise ValueError("Conflicting block hashes for the same height")
        if seen_hashes.setdefault((chain_id, block_hash), height) != height:
            raise ValueError("Same block hash used for different heights")
        if tx_blocks.setdefault((chain_id, tx), loc[:3]) != loc[:3]:
            raise ValueError("A transaction appears in different blocks")
        slot = loc[:3] + (index,)
        if slot in slot_owners:
            raise ValueError(f"Duplicate log location: {label} and {slot_owners[slot]}")
        slot_owners[slot] = label

    for stage, record in records.items():
        if stage != "finality":
            register(location(record), stage)

    by_block, target = {}, {"reserve": [], "release": []}
    for window in windows:
        scoped = window["scope"]
        context = capacity.normalized_scope(scoped)
        if (context[0] != chain or context[3:] != (solver, asset, decimals)
                or capacity.identifier(window["registry"].get("contract"), 40, "Registry") != registry
                or capacity.identifier(window["vault"].get("contract"), 40, "Vault") != vault):
            raise ValueError("Accounting chain, Solver, asset unit or contract mismatch")
        key = context[:3]
        if seen_blocks.setdefault(key[:2], key[2]) != key[2]:
            raise ValueError("Accounting window conflicts with known block hash")
        if seen_hashes.setdefault((key[0], key[2]), key[1]) != key[1]:
            raise ValueError("Accounting window uses a block hash at the wrong height")
        if key in by_block:
            raise ValueError("Duplicate accounting window for a block")
        sub = capacity.review_fixture(window)["checks"]
        by_block[key] = window
        window_status = combine([sub["capacity"]["status"], sub["exposure"]["status"]] +
                                [row["status"] for row in sub.values() if row["status"] == "FAIL"])
        checks[f"window_{context[1]}"] = checked(window_status, checks=sub)
        journal = window.get("exposureJournal") or {}
        for event in journal.get("events", []):
            log = location(event, event["scope"])
            kind = event["kind"]
            if kind in target and event["intentDigest"].lower() == intent_id:
                if capacity.identifier(event["contract"], 40, "exposure emitter") != profile["assignment"].lower():
                    raise ValueError("Exposure event emitter mismatch")
                target[kind].append((key, event, log))
                # These aliases are independently compared below. They are not a second log.
                alias = "assignment" if kind == "reserve" else "exposure_release"
                if alias in records and log == location(records[alias]):
                    continue
            register(log, f"accounting {kind}")

    if any(len(events) > 1 for events in target.values()):
        checks["lifecycle"] = checked("FAIL", reason="Duplicate reservation or release for selected Intent")
        return checks
    if not target["reserve"] or not target["release"]:
        checks["lifecycle"] = checked("NOT_RUN", reason="Selected Intent reservation or release absent")
        return checks
    reserve_key, reserve, reserve_log = target["reserve"][0]
    release_key, release, release_log = target["release"][0]
    if (reserve_log != location(assigned) or reserve_key != reserve_log[:3]
            or release_key != release_log[:3] or reserve["amount"] != unit_amount or release["amount"] != unit_amount
            or (reserve_log[1], reserve_log[4]) >= (release_log[1], release_log[4])):
        checks["lifecycle"] = checked("FAIL", reason="Assignment, reservation or release identifiers or amounts disagree")
        return checks
    selection_capacity = checks[f"window_{reserve_key[1]}"]["checks"]["capacity"]
    if selection_capacity["status"] == "PASS" and not selection_capacity["minimumEachSatisfied"]:
        checks["eligibility"] = checked("BLOCKED", reason="Minimum collateral not met in reservation window")
    if len(by_block) != (1 if reserve_key == release_key else 2):
        checks["lifecycle"] = checked("FAIL", reason="Unexpected accounting window outside this lifecycle")
        return checks
    opening = by_block[release_key]["exposureJournal"]["opening"]
    if reserve_key != release_key:
        found = [row for row in opening if row["intentDigest"].lower() == intent_id]
        if not found:
            checks["lifecycle"] = checked("NOT_RUN", reason="Target reservation absent at release-window opening")
            return checks
        if len(found) != 1 or found[0]["amount"] != unit_amount:
            checks["lifecycle"] = checked("FAIL", reason="Target reservation differs at release-window opening")
            return checks

    if lifecycle == "settled":
        if "exposure_release" not in records:
            checks["lifecycle"] = checked("NOT_RUN", reason="Intent settlement release record absent")
            return checks
        matches = release_log == location(records["exposure_release"])
    elif reference is None:
        checks["lifecycle"] = checked("NOT_RUN", reason="Cancellation or expiry cause absent")
        return checks
    else:
        if (capacity.identifier(reference["intentDigest"], 64, "terminal Intent") != intent_id
                or capacity.identifier(reference["orderId"], 64, "terminal order") != order["orderId"].lower()):
            raise ValueError("Terminal cause belongs to a different order or Intent")
        terminal_fields = {"chainId", "blockNumber", "blockHash", "txHash", "logIndex", "contract", "orderId", "intentDigest"}
        terminal_extra = {"event"} if lifecycle == "cancelled" else {"method", "blockTimestamp"}
        if set(reference) != terminal_fields | terminal_extra:
            raise ValueError("Invalid terminal witness")
        normalized = intent.normalize({key: reference[key] for key in terminal_fields}, terminal_fields)
        terminal_log = location(normalized)
        if lifecycle == "cancelled":
            register(terminal_log, "RequestCancelled")
            matches = (reference["contract"].lower() == profile["quote_book"].lower()
                       and reference["event"] == "RequestCancelled"
                       and terminal_log[:4] == release_log[:4] and terminal_log[4] > release_log[4])
        else:
            matches = (reference["contract"].lower() == profile["assignment"].lower()
                       and reference["method"] == "releaseExpired" and terminal_log == release_log
                       and capacity.uint(reference["blockTimestamp"], "block timestamp")
                       >= capacity.uint(reserve["expiresAt"], "assignment expiry") > 0)
    matches &= release.get("reason") == lifecycle
    checks["lifecycle"] = checked("PASS", outcome=lifecycle) if matches else checked(
        "FAIL", reason="Release cause, event order or transaction identity disagrees"
    )
    return checks


def correlate(payload, profile):
    if not isinstance(payload, dict) or payload.get("source") != "SYNTHETIC":
        raise ValueError("External normalized input must be marked SYNTHETIC")
    lifecycle = payload.get("outcome")
    if lifecycle not in ("settled", "cancelled", "expired"):
        raise ValueError("Unknown lifecycle outcome")
    bundle = payload.get("intent")
    if not isinstance(bundle, dict) or bundle.get("source") != "SYNTHETIC":
        raise ValueError("Expected one synthetic Intent bundle")
    result = intent.correlate(bundle, profile)
    checks = result["checks"]
    required = list(checks) if lifecycle == "settled" else [
        "open", "bid", "selection", "assignment", "order_to_bid_to_selection", "quote_and_assignment",
    ]
    statuses = [checks[name]["status"] for name in required]
    if "FAIL" in statuses:
        joined = {"upstream": checked("BLOCKED", reason="Intent input failed verification")}
    else:
        try:
            joined = bind_windows(payload, bundle["records"], lifecycle, profile)
        except (ValueError, TypeError, KeyError, AttributeError) as error:
            joined = {"accounting": checked("FAIL", reason=str(error))}
    overall = combine(statuses + [item["status"] for item in joined.values()])
    return {"source": "SYNTHETIC", "outcome": lifecycle, "intentChecks": checks, "jointChecks": joined,
            "normalizedLifecycle": checked(overall), "settlementLinkage": checked(overall if lifecycle == "settled" else "NOT_RUN")}
