#!/usr/bin/env python3
"""Read-only comparison of synthetic Adapter approval and message evidence."""

from hashlib import sha256
import json

RESIDUALS = {"messages", "custody", "claims", "exposure", "unreconciled"}


def digest(data):
    return sha256(data).hexdigest()


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def state(status, **details):
    return {"status": status, **details}


def dossier_hash(dossier):
    # Fixture checksum only, not a protocol commitment or approval.
    data = json.dumps(dossier, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode()
    return digest(data)


def position(loc, chain, original, observed):
    original.fields(loc, "chainId blockNumber blockHash txHash logIndex", "position")
    require(original.uint(loc["chainId"], "chain ID", 1) == chain, "Position on wrong chain")
    height = original.uint(loc["blockNumber"], "block number")
    block = original.identifier(loc["blockHash"], 64, "block hash")
    tx = original.identifier(loc["txHash"], 64, "transaction hash")
    index = original.uint(loc["logIndex"], "log index")
    require(observed["blocks"].setdefault((chain, height), block) == block, "Conflicting chain-local block hash")
    require(observed["heights"].setdefault((chain, block), height) == height, "Block hash reused across heights")
    require(observed["tx"].setdefault((chain, tx), block) == block, "Transaction attributed to different blocks")
    return height, index


def event_position(loc):
    return {key: loc[key] for key in ("chainId", "blockNumber", "blockHash", "txHash", "logIndex")}


def same_location(a, b, original):
    if not isinstance(a, dict) or set(a) != set(b):
        return False
    for key, value in b.items():
        if key in {"blockHash", "txHash"}:
            if original.identifier(a[key], 64, key) != original.identifier(value, 64, key):
                return False
        elif original.uint(a[key], key) != original.uint(value, key):
            return False
    return True


def deployment_check(dossier, witness, case, original, observed):
    dispatch = next((row["loc"] for row in case["events"] if row["kind"] == "dispatch"), None)
    delivery = next((row["loc"] for row in case["events"] if row["kind"] == "delivery"), None)
    missing = []
    for side, event in (("source", dispatch), ("destination", delivery)):
        expected = dossier["deployments"].get(side)
        actual = witness.get(side)
        if expected is None or actual is None or event is None:
            missing.append(side + " runtime witness")
            continue
        mode = expected.get("mode")
        require(mode in {"DIRECT", "PROXY", "BEACON", "DIAMOND"}, "Unknown deployment mode")
        fields = ["address", "runtimeHash", "mode"]
        if mode == "PROXY":
            fields += ["implementation", "implementationHash", "upgradeAuthority"]
        elif mode == "BEACON":
            fields += ["implementation", "implementationHash", "beacon", "beaconHash", "upgradeAuthority"]
        elif mode == "DIAMOND":
            fields += ["facets", "selectorMapHash", "upgradeAuthority"]
        if any(expected.get(key) is None or actual.get(key) is None for key in fields):
            missing.append(side + " implementation or upgrade evidence")
            continue
        role = "dispatch" if side == "source" else "delivery"
        require(original.identifier(expected["address"], 40, "Adapter address")
                == case[side + "Domain"]["contracts"][role].lower(), "Dossier Adapter address differs from role")
        for key in fields:
            if key == "mode":
                require(actual[key] == mode, "Deployment mode mismatch")
            elif key == "facets":
                def facets(value):
                    require(isinstance(value, list) and value, "Missing facets")
                    pairs = [(original.identifier(item["address"], 40, "facet address"),
                              original.identifier(item["runtimeHash"], 64, "facet runtime hash")) for item in value]
                    require(len({address for address, _ in pairs}) == len(pairs), "Duplicate facet")
                    return sorted(pairs)
                require(facets(expected[key]) == facets(actual[key]), "Facet binding mismatch")
            else:
                width = 64 if key.endswith("Hash") else 40
                require(original.identifier(expected[key], width, key) == original.identifier(actual[key], width, key),
                        side + " " + key + " mismatch")
        if actual.get("at") is None:
            missing.append(side + " witness location")
        else:
            position(actual["at"], event["chainId"], original, observed)
            require(same_location(actual["at"], event_position(event), original), "Runtime witness not at corresponding event")
    return state("NOT_RUN", missing=missing) if missing else state("PASS", scope="synthetic event-position code binding")


def approvals(history, dossier, chain, transitions, original, observed, used_slots):
    current = "DRAFT"
    timeline = []
    last = None
    actors = {}
    approved_dossier = dossier_hash(dossier)
    role_names = {"PROPOSER", "REVIEWER", "GOVERNANCE", "EXECUTOR", "RISK", "GUARDIAN"}
    for action in history:
        loc = position(action["at"], chain, original, observed)
        require(last is None or last < loc, "Out-of-order approval history")
        last = loc
        slot = (chain, *loc)
        if slot in used_slots:
            # A single transaction/log may only claim one state transition.
            return state("FAIL", reason="Duplicate approval log location"), timeline
        used_slots.add(slot)
        require(action["dossierHash"] == approved_dossier, "Approval or activation dossier hash mismatch")
        role, actor = action["role"], action["actor"]
        require(role in role_names and isinstance(actor, str) and actor and
                all(previous != actor or other == role for other, previous in actors.items()),
                "Approval role separation violation")
        if role in actors and actor != actors[role]:
            return state("BLOCKED", reason="Role transfer is outside fixture review"), timeline
        key = current, action["action"], role
        if key not in transitions:
            return state("FAIL", reason="Unauthorized Registry role or transition",
                         action=action["action"]), timeline
        to, gates = transitions[key]
        evidence = action.get("gates", {})
        require(isinstance(evidence, dict), "Malformed approval gates")
        if not gates <= evidence.keys():
            return state("BLOCKED", reason="Missing required approval gates", missing=sorted(gates-evidence.keys())), timeline
        require(all(evidence[gate] == approved_dossier for gate in gates), "Approval gate references another dossier")
        if action["action"] == "retire":
            residuals = action.get("residuals", {})
            if not RESIDUALS <= residuals.keys():
                return state("BLOCKED", reason="Terminal reconciliation is incomplete"), timeline
            if any(original.uint(residuals[key], key) for key in RESIDUALS):
                return state("BLOCKED", reason="Unresolved assets, exposure, claims or reconciliation"), timeline
            if action.get("archiveAndReplayTombstones") is not True:
                return state("BLOCKED", reason="Missing archive or replay tombstone"), timeline
        actors[role] = actor
        current = to
        timeline.append((loc, to, action["at"]))
    return (state("PASS", transitions=len(timeline)) if timeline else state("NOT_RUN")), timeline


def status_at(timeline, loc):
    current = "DRAFT"
    for event, status, _ in timeline:
        if event >= loc:
            break
        current = status
    return current


def value_gate(case, timeline, destination_view, original, observed):
    controls = []
    destination = case["destinationDomain"]["chainId"]
    source = case["sourceDomain"]["chainId"]
    value_events = [row for row in case["events"] if row["kind"] in {"refund", "receipt", "execution", "settlement"}
                    and row["amount"] > 0]
    sources = [row for row in value_events if row["kind"] == "refund"]
    for row in sources:
        loc = position(event_position(row["loc"]), source, original, observed)
        require(all(loc != event for event, _, _ in timeline), "Source value event shares Registry log location")
        require(status_at(timeline, loc) in {"ACTIVE", "DRAINING"}, "Source value effect during quarantine or closed state")
    destinations = [row for row in value_events if row["kind"] != "refund"]
    if not destinations:
        return state("PASS" if sources else "NOT_RUN", scope="synthetic control windows")
    if not destination_view or destination_view.get("complete") is not True:
        return state("NOT_RUN", reason="Destination-local control history absent")
    last = None
    linked = set()
    previous_origin = None
    destination_slots = {position(event_position(row["loc"]), destination, original, observed)
                         for row in case["events"] if row["loc"]["chainId"] == destination}
    for control in destination_view["controls"]:
        loc = position(control["at"], destination, original, observed)
        origin = position(control["sourceControl"], source, original, observed)
        matches = [status for p, status, ref in timeline if p == origin
                   and same_location(control["sourceControl"], ref, original)]
        require(matches == [control["state"]], "Destination control does not link to source transition")
        require(loc not in destination_slots and origin not in linked and (last is None or last < loc)
                and (previous_origin is None or previous_origin < origin), "Duplicate or unordered destination control")
        previous_origin = origin
        linked.add(origin)
        last = loc
        controls.append((loc, control["state"], control["at"]))
    if linked != {loc for loc, status, _ in timeline if status in {"ACTIVE", "DRAINING", "QUARANTINED", "RETIRED"}}:
        return state("NOT_RUN", reason="Incomplete mirrored controls in supplied synthetic interval")
    watermark = position(destination_view["through"], destination, original, observed)
    require(last is None or last <= watermark, "Control event after coverage watermark")
    for row in destinations:
        loc = position(event_position(row["loc"]), destination, original, observed)
        if loc > watermark:
            return state("NOT_RUN", reason="Destination-local control coverage stops before value event")
        require(all(loc != event for event, _, _ in controls), "Destination value event shares control log location")
        require(status_at(controls, loc) in {"ACTIVE", "DRAINING"}, "Destination value effect during quarantine or closed state")
    return state("PASS", scope="synthetic control windows only")


def risk_check(dossier, record, dispatch, original):
    policy = dossier.get("risk")
    if policy is None or record is None:
        return state("NOT_RUN", reason="Risk policy or usage snapshot missing")
    if policy.get("priceDependent") is True:
        return state("BLOCKED", reason="No approved Oracle evaluation in this offline stage")
    require(policy.get("priceDependent") is False, "Unclassified risk limit unit")
    if any(key not in policy for key in ("perTx", "window", "outstanding")) or any(
        key not in record for key in ("at", "asset", "decimals", "windowId", "windowBefore", "windowAfter", "exposureBefore", "exposureAfter")
    ):
        return state("NOT_RUN", reason="Incomplete risk window or exposure record")
    require(same_location(record["at"], event_position(dispatch["loc"]), original), "Risk witness detached from dispatch")
    require(original.identifier(record["asset"], 40, "usage asset") == dispatch["asset"].lower()
            and original.uint(record["decimals"], "usage decimals", maximum=255) == dispatch["decimals"],
            "Risk usage asset or unit mismatch")
    original.identifier(record["windowId"], 64, "usage window ID")
    amount = dispatch["amount"]
    limits = [original.uint(policy[key], key, 1) for key in ("perTx", "window", "outstanding")]
    for before, after in (("windowBefore", "windowAfter"), ("exposureBefore", "exposureAfter")):
        require(original.uint(record[before], before) + amount == original.uint(record[after], after),
                "Risk usage arithmetic mismatch")
    if any(value > limit for value, limit in zip((amount, record["windowAfter"], record["exposureAfter"]), limits)):
        return state("BLOCKED", reason="Synthetic dispatch exceeds recorded limit")
    return state("PASS", scope="same source asset snapshot arithmetic")


def inspect(bundle, original, transitions):
    require(bundle.get("source") == "SYNTHETIC", "Only explicit synthetic bundle accepted")
    case = bundle["message"]
    require(case.get("source") == "SYNTHETIC", "Message evidence must be synthetic")
    message = original.report(case)
    checks = {"message": message["offlineConsistency"]}
    result = {"checks": checks, "legacyMessage": message,
              "intentDigest": case.get("intent", {}).get("digest"), "messageId": case.get("intent", {}).get("messageId")}
    if checks["message"]["status"] == "FAIL":
        return result
    binding = case["adapter"]
    chain = case["sourceDomain"]["chainId"]
    indexed = {}
    for row in bundle.get("versions", []):
        dossier = row["dossier"]
        adapter = dossier["adapter"]
        original.identifier(adapter["id"], 64, "Adapter ID")
        original.uint(adapter["version"], "version", 1)
        original.identifier(adapter["policyHash"], 64, "policy hash")
        require(dossier["sourceDomain"] == case["sourceDomain"] and dossier["destinationDomain"] == case["destinationDomain"],
                "Dossier route chain, asset, role contracts or decimals differ")
        key = adapter["id"].lower(), adapter["version"]
        require(key not in indexed, "Duplicate or conflicting Adapter version in route")
        indexed[key] = row
    chosen = indexed.get((binding["id"].lower(), binding["version"]))
    if not chosen:
        checks["approval"] = state("BLOCKED", reason="No approved dossier for bound version")
        return result
    dossier = chosen["dossier"]
    require(dossier["adapter"]["policyHash"].lower() == binding["policyHash"].lower(), "Dispatch policy version mismatch")
    observed = {"blocks": {}, "heights": {}, "tx": {}}
    used_slots = set()
    for event in case["events"]:
        location = event_position(event["loc"])
        event_chain = location["chainId"]
        used_slots.add((event_chain, *position(location, event_chain, original, observed)))
    histories = {}
    for key, row in indexed.items():
        verdict, timeline = approvals(row.get("history", []), row["dossier"], chain, transitions, original, observed, used_slots)
        histories[key] = timeline
        checks["history_" + str(key[1]) + "_" + key[0]] = verdict
    timeline = histories[(binding["id"].lower(), binding["version"])]
    dispatch = next((row for row in case["events"] if row["kind"] == "dispatch"), None)
    if dispatch is None or bundle.get("sourceThrough") is None:
        checks["approval"] = state("NOT_RUN", reason="Dispatch or source coverage watermark absent")
        return result
    pos = position(event_position(dispatch["loc"]), chain, original, observed)
    through = position(bundle["sourceThrough"], chain, original, observed)
    require(all(p <= through for p, _, _ in timeline), "Selected lifecycle exceeds source coverage watermark")
    require(all(p <= through for t in histories.values() for p, _, _ in t), "Registry history exceeds source coverage watermark")
    source_covered = all(position(event_position(event["loc"]), chain, original, observed) <= through
                         for event in case["events"] if event["loc"]["chainId"] == chain)
    dispatch_state = status_at(timeline, pos)
    current = next((s for p, s, _ in reversed(timeline) if p <= through), "DRAFT")
    result["versionAtDispatch"] = {"version": binding["version"], "policyHash": binding["policyHash"], "state": dispatch_state}
    result["boundVersionAtSourceWatermark"] = {"version": binding["version"], "state": current}
    result["activeVersionsAtSourceWatermark"] = [version for (adapter, version), items in histories.items()
        if adapter == binding["id"].lower() and next((s for p, s, _ in reversed(items) if p <= through), "DRAFT") == "ACTIVE"]
    active = [version for (adapter, version), items in histories.items()
              if adapter == binding["id"].lower() and status_at(items, pos) == "ACTIVE"]
    if len(active) > 1 or len(result["activeVersionsAtSourceWatermark"]) > 1:
        checks["approval"] = state("FAIL", reason="Conflicting active versions at dispatch")
    elif not source_covered:
        checks["approval"] = state("NOT_RUN", reason="Dispatch outside the source coverage watermark")
    elif dispatch_state != "ACTIVE":
        checks["approval"] = state("BLOCKED", reason="Bound version was not active at dispatch")
    else:
        checks["approval"] = state("PASS", scope="synthetic dispatch-time acceptance only")
    checks["deployment"] = deployment_check(dossier, bundle.get("runtime", {}), case, original, observed)
    checks["effects"] = value_gate(case, timeline, bundle.get("destinationView"), original, observed)
    retirement = next((step for step in chosen.get("history", []) if step["action"] == "retire"), None)
    if current == "RETIRED" and retirement is not None:
        terminal = next((event for event in case["events"] if event["kind"] in {"settlement", "refund"}), None)
        ref = retirement.get("messageResolution")
        if terminal is None or ref is None:
            checks["retirement"] = state("BLOCKED", reason="No resolution reference for the reviewed message")
        elif (ref.get("intentDigest", "").lower() != case["intent"]["digest"].lower()
              or ref.get("messageId", "").lower() != case["intent"]["messageId"].lower()
              or not same_location(ref.get("at"), event_position(terminal["loc"]), original)):
            checks["retirement"] = state("FAIL", reason="Retirement resolution differs from reviewed message")
        elif (checks["message"]["status"] != "PASS" or checks["effects"]["status"] != "PASS"):
            checks["retirement"] = state("BLOCKED", reason="Message resolution consistency is unavailable")
        else:
            checks["retirement"] = state("PASS", scope="synthetic message resolution reference")
    checks["risk"] = risk_check(dossier, bundle.get("riskUsage"), dispatch, original)
    return result


def report(bundle, original, transitions):
    output = {"operationalSupport": False, "crossChainE2e": state("BLOCKED"),
              "bsc97CompetitiveIntentE2e": state("BLOCKED"),
              "trustAnchors": {"source": state("NOT_RUN"), "destination": state("NOT_RUN")},
              "finality": {"source": state("NOT_RUN"), "destination": state("NOT_RUN")}}
    try:
        output.update(inspect(bundle, original, transitions))
        values = {row["status"] for row in output["checks"].values()}
        output["offlineConsistency"] = state(next((s for s in ("FAIL", "BLOCKED", "NOT_RUN") if s in values), "PASS"))
    except KeyError as error:
        output["offlineConsistency"] = state("NOT_RUN", reason=f"Required field absent: {error}")
    except (TypeError, ValueError, AttributeError) as error:
        output["offlineConsistency"] = state("FAIL", reason=str(error))
    return output
