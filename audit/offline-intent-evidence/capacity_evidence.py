#!/usr/bin/env python3
"""Offline comparison of archived collateral evidence and synthetic accounting records."""

import re

BPS = 10_000


def checked(status, **details):
    return {"status": status, **details}


def uint(value, name, maximum=2**256 - 1):
    if type(value) is not int or not 0 <= value <= maximum:
        raise ValueError(f"Invalid unsigned integer: {name}")
    return value


def identifier(value, length, name):
    if not isinstance(value, str) or not re.fullmatch(fr"0x[0-9a-fA-F]{{{length}}}", value) or not int(value, 16):
        raise ValueError(f"Invalid {name}")
    return value.lower()


def normalized_scope(data):
    if not isinstance(data, dict) or set(data) != {"chainId", "blockNumber", "blockHash", "solver", "asset", "decimals"}:
        raise ValueError("Incomplete snapshot scope")
    return (uint(data["chainId"], "chainId"), uint(data["blockNumber"], "blockNumber"),
            identifier(data["blockHash"], 64, "block hash"), identifier(data["solver"], 40, "Solver"),
            identifier(data["asset"], 40, "asset"), uint(data["decimals"], "decimals", 255))


def same_scope(row, scope):
    if normalized_scope(row.get("scope")) != scope:
        raise ValueError("Different chain, block, Solver or asset unit")


def snapshot_capacity(bundle, scope):
    keys = ("registry", "vault", "policy")
    rows = [bundle.get(key) for key in keys]
    for row in rows:
        if row is not None:
            same_scope(row, scope)
    if any(row is None for row in rows):
        return checked("NOT_RUN", reason="Custody, ledger or policy snapshot absent")
    registry, vault, policy = rows
    fields = [(registry, "custody"), (registry, "ledger"), (registry, "reserved"),
              (vault, "custody"), (vault, "ledger"), (policy, "limit"), (policy, "minimumEach")]
    if any(name not in row for row, name in fields):
        return checked("NOT_RUN", reason="A required amount is absent")
    reg_custody, reg, reserved, vault_custody, vault_amount, limit, minimum = [
        uint(row[name], name) for row, name in fields
    ]
    if reg > reg_custody or vault_amount > vault_custody:
        return checked("FAIL", reason="Solver ledger exceeds its own custody")
    ceiling = min(reg, vault_amount, limit)
    if reserved > ceiling:
        return checked("FAIL", reason="Existing reservations exceed the same-asset limit")
    available = ceiling - reserved
    reported = policy.get("reportedAvailable")
    if reported is not None and uint(reported, "reportedAvailable") != available:
        summed = min(reg + vault_amount, limit) - reserved
        reason = "Reported capacity matches unsupported ledger addition" if reported == summed else "Reported capacity differs"
        return checked("FAIL", reason=reason, expected=available, reported=reported)
    return checked("PASS", available=available, ceiling=ceiling, reserved=reserved,
                   minimumEachSatisfied=reg >= minimum and vault_amount >= minimum,
                   scope="same-asset accounting only")


def ordered_events(history, scope, expected_kinds):
    if not isinstance(history, list):
        raise ValueError("Expected an ordered event list")
    previous = None
    for event in history:
        same_scope(event, scope)
        index = uint(event["logIndex"], "logIndex")
        if previous is not None and index <= previous:
            raise ValueError("Duplicate or out-of-order log index")
        if event["kind"] not in expected_kinds:
            raise ValueError("Unexpected event kind")
        identifier(event["txHash"], 64, "transaction hash")
        previous = index
        yield event


def replay_exposure(bundle, scope, capacity):
    journal = bundle.get("exposureJournal")
    if journal is None or journal.get("complete") is not True or any(
        key not in journal for key in ("opening", "events", "ceiling")
    ):
        return checked("NOT_RUN", reason="Opening reservations, fixed ceiling or complete journal absent")
    same_scope(journal, scope)
    ceiling = uint(journal["ceiling"], "journal ceiling")
    if capacity["status"] != "PASS":
        return checked("BLOCKED", reason="Same-asset closing capacity is unavailable")
    if ceiling != capacity["ceiling"]:
        return checked("FAIL", reason="Fixed journal ceiling differs from closing capacity")
    live, ended = {}, set()
    for event in journal["opening"]:
        same_scope(event, scope)
        key = identifier(event["intentDigest"], 64, "Intent digest")
        amount = uint(event["amount"], "opening amount")
        if key in live or not amount:
            return checked("FAIL", reason="Duplicate or zero opening reservation")
        live[key] = amount
    total = sum(live.values())
    if total > ceiling:
        return checked("FAIL", reason="Opening reservations exceed fixed ceiling")
    for event in ordered_events(journal["events"], scope, {"reserve", "release", "withdraw"}):
        if event["kind"] == "withdraw":
            if type(event["succeeded"]) is not bool or event["ledger"] not in {"registry", "vault"}:
                return checked("FAIL", reason="Invalid withdrawal outcome")
            if total and event["succeeded"]:
                return checked("FAIL", reason="Successful protected-asset withdrawal with live exposure")
            if event["succeeded"]:
                return checked("BLOCKED", reason="Successful withdrawal requires a separate capacity interval")
            continue
        key = identifier(event["intentDigest"], 64, "Intent digest")
        amount = uint(event["amount"], "exposure amount")
        if event["kind"] == "reserve":
            if key in live or key in ended or not amount:
                return checked("FAIL", reason="Duplicate or zero reservation", intentDigest=key)
            live[key] = amount
            total += amount
            if total > ceiling:
                return checked("FAIL", reason="Concurrent reservations exceed available collateral or policy limit")
        else:
            if key not in live or live[key] != amount:
                return checked("FAIL", reason="Duplicate, missing or mismatched release", intentDigest=key)
            del live[key]
            ended.add(key)
            total -= amount
    if total != capacity["reserved"]:
        return checked("FAIL", reason="Closing cumulative exposure differs", reconstructed=total)
    return checked("PASS", closing=total, outstandingIntentDigests=sorted(live))


def replay_weights(bundle, scope):
    ledger = bundle.get("weightedLedger")
    required = {"openingBalance", "openingWeighted", "openingBps", "closingBalance", "closingWeighted", "events"}
    if ledger is None or not required <= ledger.keys():
        return checked("NOT_RUN", reason="Policy/accounting history absent")
    same_scope(ledger, scope)
    balance = uint(ledger["openingBalance"], "opening balance")
    weighted = uint(ledger["openingWeighted"], "opening weighted")
    rate = uint(ledger["openingBps"], "opening BPS", BPS)
    if not rate:
        return checked("FAIL", reason="Zero opening coefficient")
    rates_differ, unknown_booking, policy_changed = False, False, False
    for event in ordered_events(ledger["events"], scope, {"policy", "deposit", "withdraw"}):
        applied = uint(event["bps"], "event BPS", BPS)
        if not applied:
            return checked("FAIL", reason="Zero policy coefficient")
        if event["kind"] == "policy":
            policy_changed |= rate != applied
            rate = applied
            continue
        if applied != rate:
            return checked("FAIL", reason="Applied coefficient differs from active policy")
        amount = uint(event["amount"], "token amount")
        delta = amount * applied // BPS
        if not amount:
            return checked("FAIL", reason="Zero movement amount")
        if event["kind"] == "deposit":
            balance += amount
            weighted += delta
        else:
            if "bookedBps" in event:
                booked = uint(event["bookedBps"], "booked BPS", BPS)
                if not booked:
                    return checked("FAIL", reason="Zero booking coefficient")
                rates_differ |= booked != applied
            else:
                unknown_booking |= policy_changed
            if amount > balance or delta > weighted:
                return checked("FAIL", reason="Withdrawal exceeds raw or weighted ledger", changedCoefficient=rates_differ)
            balance -= amount
            weighted -= delta
    reported = (uint(ledger["closingBalance"], "closing balance"), uint(ledger["closingWeighted"], "closing weighted"))
    if (balance, weighted) != reported:
        return checked("FAIL", reason="Reported weighted ledger does not match replay", balance=balance, weighted=weighted)
    if rates_differ or (balance == 0 and weighted != 0):
        return checked("FAIL", reason="Different booking and exit coefficients or residual weight; policy reconciliation required",
                       balance=balance, weighted=weighted)
    if unknown_booking:
        return checked("NOT_RUN", reason="Booking coefficient absent after policy change",
                       balance=balance, weighted=weighted)
    return checked("PASS", balance=balance, weighted=weighted, scope="single-asset nominal integer arithmetic")


def review_fixture(bundle):
    if not isinstance(bundle, dict) or bundle.get("source") != "SYNTHETIC":
        raise ValueError("External normalized input must be marked SYNTHETIC")
    scope = normalized_scope(bundle.get("scope"))
    checks = {}
    for name, run in [
        ("capacity", lambda: snapshot_capacity(bundle, scope)),
        ("exposure", lambda: replay_exposure(bundle, scope, checks["capacity"])),
        ("weights", lambda: replay_weights(bundle, scope)),
    ]:
        try:
            checks[name] = run()
        except (ValueError, TypeError, KeyError, AttributeError) as error:
            checks[name] = checked("FAIL", reason=str(error))
    samples = bundle.get("reputationSamples")
    reputation = checked("NOT_RUN", reason="Sample history absent")
    if samples is not None:
        try:
            count = uint(samples, "reputationSamples")
            reputation = checked("PASS", interpretation="DEFAULT_WITH_NO_RESULTS" if count == 0 else "COUNT_ONLY",
                                 samples=count, performanceVerified=False)
        except ValueError as error:
            reputation = checked("FAIL", reason=str(error))
    checks["reputation"] = reputation
    return {"source": "SYNTHETIC", "checks": checks,
            "commonCollateralValuation": checked("BLOCKED", reason="No approved valuation inputs"),
            "formalLqcStablePolicy": checked("BLOCKED"), "bsc97CompetitiveIntent": checked("BLOCKED")}
