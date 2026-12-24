#!/usr/bin/env python3
"""Offline synthetic Solver-competition evidence review."""

def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def state(status, **fields):
    return {"status": status, **fields}


def outcome_status(checks):
    values = {row["status"] for row in checks.values()}
    return next((value for value in ("FAIL", "BLOCKED", "NOT_RUN") if value in values), "PASS")


def validate_costs(bid, original, chains):
    if bid.get("costs") is None:
        return None
    items = bid["costs"]
    require(isinstance(items, list), "Costs must be a list")
    kinds = set()
    basis = []
    positive_fee = False
    for row in items:
        original.fields(row, "kind chainId asset decimals amount basis", "cost")
        kind = row["kind"]
        require(kind in {"GAS", "BRIDGE_FEE", "SOLVER_FEE"} and kind not in kinds, "Duplicate or unknown cost kind")
        kinds.add(kind)
        chain = original.uint(row["chainId"], "cost chain ID", 1)
        require(chain in chains, "Cost chain is outside route")
        token = original.identifier(row["asset"], 40, "cost asset")
        decimals = original.uint(row["decimals"], "cost decimals", maximum=255)
        amount = original.uint(row["amount"], "cost amount")
        positive_fee |= kind == "SOLVER_FEE" and amount > 0
        require(row["basis"] in {"QUOTED", "RECORDED_ESTIMATE"}, "Unknown cost basis")
        basis.append((kind, chain, token, decimals, row["basis"]))
    # Every compared bid must explicitly describe every cost category, even if zero.
    if kinds != {"GAS", "BRIDGE_FEE", "SOLVER_FEE"}:
        return None
    return sorted(basis), positive_fee


def eligibility(record, solver, case, chain, selection, original, capacity, registry):
    if record is None:
        return state("NOT_RUN", reason="Solver eligibility snapshot absent")
    if not {"at", "active", "eligible", "capacity"} <= record.keys():
        return state("NOT_RUN", reason="Incomplete Solver eligibility snapshot")
    require(registry.same_location(record["at"], selection, original), "Eligibility snapshot differs from selection position")
    source_asset = case["sourceDomain"]["asset"]
    snapshot = record["capacity"]
    require(snapshot.get("source") == "SYNTHETIC", "Capacity witness must be synthetic")
    scope = capacity.normalized_scope(snapshot["scope"])
    require(scope == (chain, selection["blockNumber"], selection["blockHash"].lower(), solver,
                      source_asset["address"].lower(), source_asset["decimals"]), "Solver, chain, block or collateral unit mismatch")
    require(type(record["active"]) is bool and type(record["eligible"]) is bool, "Invalid eligibility flags")
    verdict = capacity.review_fixture(snapshot)["checks"]
    contradictions = [name for name, value in verdict.items() if value["status"] == "FAIL"]
    if contradictions:
        return state("FAIL", reason="Inconsistent Solver accounting", checks=contradictions)
    available = verdict["capacity"]
    if available["status"] != "PASS":
        return available
    if not record["active"] or not record["eligible"] or not available["minimumEachSatisfied"]             or available["available"] < case["intent"]["sourceAmount"]:
        return state("BLOCKED", reason="Solver inactive, ineligible or insufficient same-unit collateral/exposure")
    return state("PASS", available=available["available"], reserved=available["reserved"],
                 scope="synthetic eligibility flags and same-unit collateral only")


def bid_review(bundle, case, selection, position, original, capacity, registry):
    chain = case["sourceDomain"]["chainId"]
    destination = case["destinationDomain"]
    intent = case["intent"]
    order = next((row for row in case["events"] if row["kind"] == "order"), None)
    seen_solvers, seen_quotes, records, ranking, cost_specs = set(), set(), {}, [], []
    bid_list = bundle.get("bids")
    if not bid_list:
        return state("NOT_RUN", reason="Competition bids absent"), records, ranking
    require(isinstance(bid_list, list) and len(bid_list) <= 64, "Invalid bid list")
    if bundle.get("completeBids") is not True:
        ranking_gate = state("NOT_RUN", reason="Complete competing bid set not attested in fixture")
    else:
        ranking_gate = None
    for bid in bid_list:
        solver = original.identifier(bid["solver"], 40, "Solver")
        quote = original.identifier(bid["quoteHash"], 64, "Quote hash")
        require(solver not in seen_solvers and quote not in seen_quotes, "Duplicate Solver or Quote hash")
        seen_solvers.add(solver)
        seen_quotes.add(quote)
        require(original.identifier(bid["intentDigest"], 64, "bid Intent") == intent["digest"].lower()
                and original.identifier(bid["messageId"], 64, "bid message") == intent["messageId"].lower(),
                "Bid belongs to another Intent or message")
        require(bid["adapter"] == case["adapter"] and bid["sourceDomain"] == case["sourceDomain"]
                and bid["destinationDomain"] == destination, "Bid route, asset or Adapter binding mismatch")
        require(original.identifier(bid["recipient"], 40, "bid recipient") == intent["recipient"].lower()
                and original.uint(bid["minimumOut"], "bid minimum") == intent["minimumOut"],
                "Bid recipient or minimum condition mismatch")
        guaranteed = original.uint(bid["guaranteedOut"], "guaranteedOut", 1)
        bid_pos = position(bid["at"], chain, "bid")
        require(bid_pos < (selection["blockNumber"], selection["logIndex"]), "Bid must precede selection")
        if order:
            require(bid_pos > (order["loc"]["blockNumber"], order["loc"]["logIndex"]), "Bid precedes order")
        spec = validate_costs(bid, original, {chain, destination["chainId"]})
        gate = eligibility(bid.get("eligibility"), solver, case, chain, selection, original, capacity, registry)
        if gate["status"] == "PASS" and guaranteed < intent["minimumOut"]:
            gate = state("BLOCKED", reason="Guaranteed output below signed minimum")
        if gate["status"] == "PASS":
            ranking.append((guaranteed, solver, quote))
            cost_specs.append(spec)
        records[solver] = {"quoteHash": quote, "guaranteedOut": guaranteed,
                           "eligibility": gate, "costEvidence": (
                               state("NOT_RUN") if spec is None else state("PASS", basis=spec[0], positiveSolverFee=spec[1])
                           )}
    if ranking_gate is not None:
        return ranking_gate, records, ranking
    if any(row["eligibility"]["status"] == "FAIL" for row in records.values()):
        return state("FAIL", reason="At least one Solver has inconsistent evidence"), records, ranking
    if any(row["eligibility"]["status"] == "NOT_RUN" for row in records.values()):
        return state("NOT_RUN", reason="A competing Solver's eligibility is unknown"), records, ranking
    if not ranking:
        return state("BLOCKED", reason="No eligible Solver in supplied set"), records, ranking
    if any(spec is None for spec in cost_specs):
        return state("NOT_RUN", reason="Comparative cost records incomplete"), records, ranking
    if any(spec[1] for spec in cost_specs):
        return state("BLOCKED", reason="Positive Solver fee falls outside zero-fee comparison"), records, ranking
    if any(spec[0] != cost_specs[0][0] for spec in cost_specs):
        return state("BLOCKED", reason="Cost assets, units or bases are incomparable without approved valuation"), records, ranking
    return state("PASS", scope="comparable units and bases; gross guaranteed-output rule only"), records, ranking


def reservations(bundle, assignment, eligibility_check, case, source_chain, position, original, registry, bridge_report):
    records = bundle.get("reservations")
    if records is None:
        return state("NOT_RUN", reason="Reservation evidence absent"), state("NOT_RUN")
    require(isinstance(records, list) and len(records) <= 64, "Invalid reservation evidence list")
    amount = case["intent"]["sourceAmount"]
    seen = {}
    for event in records:
        kind = event["kind"]
        require(kind in {"reserve", "release"} and kind not in seen, "Duplicate or unknown exposure event")
        require(event["intentDigest"].lower() == assignment["intentDigest"].lower()
                and event["messageId"].lower() == assignment["messageId"].lower()
                and event["solver"].lower() == assignment["solver"].lower()
                and event["quoteHash"].lower() == assignment["quoteHash"].lower(), "Exposure event differs from selected Intent or Solver")
        asset = case["sourceDomain"]["asset"]
        require(event["asset"].lower() == asset["address"].lower() and
                original.uint(event["decimals"], "reservation decimals", maximum=255) == asset["decimals"],
                "Reservation unit mismatch")
        original.identifier(event["contract"], 40, "exposure contract")
        require(event["contract"].lower() == assignment["contract"].lower(), "Exposure contract differs from assignment")
        require(original.uint(event["amount"], "reservation amount", 1) == amount, "Exposure amount mismatch")
        before = original.uint(event["exposureBefore"], "exposure before")
        after = original.uint(event["exposureAfter"], "exposure after")
        require((before + amount == after if kind == "reserve" else after + amount == before), "Exposure delta mismatch")
        seen[kind] = event

    reserve = seen.get("reserve")
    if reserve is None:
        return state("NOT_RUN", reason="Reservation absent"), state("NOT_RUN")
    reserve_pos = position(reserve["at"], source_chain, "reserve")
    assignment_pos = (assignment["at"]["blockNumber"], assignment["at"]["logIndex"])
    require(reserve_pos > assignment_pos and reserve["at"]["txHash"].lower() == assignment["at"]["txHash"].lower(),
            "Reservation outside assignment transaction or order")
    dispatch = next((e for e in case["events"] if e["kind"] == "dispatch"), None)
    if dispatch is not None:
        require(reserve_pos < (dispatch["loc"]["blockNumber"], dispatch["loc"]["logIndex"]),
                "Exposure reservation must precede dispatch")
    if eligibility_check["status"] == "PASS":
        require(reserve["exposureBefore"] == eligibility_check["reserved"], "Reservation opening exposure differs from capacity witness")
        reserve_status = state("PASS", scope="synthetic source exposure delta")
    else:
        reserve_status = state(eligibility_check["status"], reason="Eligible capacity at selection not established")
    release = seen.get("release")
    if release is None:
        return reserve_status, state("NOT_RUN", reason="Release evidence absent")
    release_pos = position(release["at"], source_chain, "release")
    require(release_pos > reserve_pos, "Exposure release precedes reservation")
    if dispatch is not None:
        require(release_pos > (dispatch["loc"]["blockNumber"], dispatch["loc"]["logIndex"]), "Exposure release precedes dispatch")
    terminal_kind = {"settled": "settlement", "refunded": "refund"}.get(release.get("reason"))
    require(terminal_kind is not None, "Unknown release reason")
    terminal = next((row for row in case["events"] if row["kind"] == terminal_kind), None)
    if terminal is None or release.get("terminal") is None:
        return reserve_status, state("NOT_RUN", reason="Linked terminal evidence absent")
    require(registry.same_location(release["terminal"], registry.event_position(terminal["loc"]), original),
            "Release refers to a different terminal transaction/log")
    if terminal_kind == "refund":
        require(release_pos > (terminal["loc"]["blockNumber"], terminal["loc"]["logIndex"]),
                "Source exposure release must follow refund log")
    if bridge_report["offlineConsistency"]["status"] != "PASS":
        return reserve_status, state("BLOCKED", reason="Registry or terminal evidence has not cleared")
    require(bridge_report["legacyMessage"]["lifecycle"] == ("SETTLED" if terminal_kind == "settlement" else "REFUND_RECORDED"),
            "Release reason contradicts message lifecycle")
    return reserve_status, state("PASS", scope="synthetic terminal reference; no cross-chain chronological inference")


def inspect(payload, registry, capacity, original, transitions):
    require(payload.get("source") == "SYNTHETIC", "Only explicitly synthetic Solver bundles accepted")
    wrapped = payload["registry"]
    base = registry.report(wrapped, original, transitions)
    checks = {"adapterAndMessage": base["offlineConsistency"]}
    report = {"checks": checks, "registryEvidence": base}
    if checks["adapterAndMessage"]["status"] == "FAIL":
        return report
    case = wrapped["message"]
    chain = case["sourceDomain"]["chainId"]
    observations = {"blocks": {}, "heights": {}, "tx": {}}
    slots = set()

    def position(loc, domain, label):
        point = registry.position(loc, domain, original, observations)
        key = (domain, *point)
        require(key not in slots, "Duplicate or reused log location: " + label)
        slots.add(key)
        return point

    for row in case["events"]:
        position(registry.event_position(row["loc"]), row["loc"]["chainId"], row["kind"])
    chosen_version = None
    for item in wrapped.get("versions", []):
        listed = item["dossier"]["adapter"]
        if listed["id"].lower() == case["adapter"]["id"].lower() and listed["version"] == case["adapter"]["version"]:
            chosen_version = item
        for entry in item.get("history", []):
            position(entry["at"], chain, "Registry transition")

    assignments = payload.get("assignments")
    if assignments is None or assignments == []:
        checks["assignment"] = state("NOT_RUN", reason="Selection record absent")
        return report
    require(isinstance(assignments, list) and len(assignments) == 1, "Duplicate or conflicting assignment")
    assignment = assignments[0]
    selected = original.identifier(assignment["solver"], 40, "selected Solver")
    selected_quote = original.identifier(assignment["quoteHash"], 64, "selected Quote hash")
    original.identifier(assignment["contract"], 40, "Assignment contract")
    intent = case["intent"]
    require(assignment["intentDigest"].lower() == intent["digest"].lower()
            and assignment["messageId"].lower() == intent["messageId"].lower()
            and assignment["adapter"] == case["adapter"], "Assignment differs from Intent, message or Adapter")
    loc = assignment["at"]
    selected_pos = position(loc, chain, "selection")
    order = next((e for e in case["events"] if e["kind"] == "order"), None)
    if order:
        require(selected_pos > (order["loc"]["blockNumber"], order["loc"]["logIndex"]), "Selection precedes order")
    dispatch = next((e for e in case["events"] if e["kind"] == "dispatch"), None)
    if dispatch:
        require(selected_pos < (dispatch["loc"]["blockNumber"], dispatch["loc"]["logIndex"]), "Dispatch precedes selection")
    if chosen_version is None:
        checks["selectionApproval"] = state("BLOCKED", reason="Selected Adapter approval dossier absent")
    elif wrapped.get("sourceThrough") is None:
        checks["selectionApproval"] = state("NOT_RUN", reason="Source approval coverage absent")
    else:
        verdict, history = registry.approvals(chosen_version.get("history", []), chosen_version["dossier"],
                                               chain, transitions, original, observations, set())
        cutoff = registry.position(wrapped["sourceThrough"], chain, original, observations)
        selected_state = registry.status_at(history, selected_pos)
        concurrent = []
        for item in wrapped["versions"]:
            candidate = item["dossier"]["adapter"]
            if candidate["id"].lower() == case["adapter"]["id"].lower():
                _, other_history = registry.approvals(item.get("history", []), item["dossier"], chain, transitions,
                                                       original, observations, set())
                if registry.status_at(other_history, selected_pos) == "ACTIVE":
                    concurrent.append(candidate["version"])
        require(len(concurrent) <= 1, "Conflicting active Adapter versions at selection")
        report["adapterAtSelection"] = selected_state
        if selected_pos > cutoff:
            checks["selectionApproval"] = state("NOT_RUN", reason="Selection outside Registry coverage")
        elif verdict["status"] != "PASS":
            checks["selectionApproval"] = verdict
        else:
            checks["selectionApproval"] = state("PASS" if selected_state == "ACTIVE" else "BLOCKED",
                                                 scope="synthetic selection-time state")
        expected_contract = chosen_version["dossier"].get("assignmentContract")
        if expected_contract is None:
            checks["assignmentContract"] = state("NOT_RUN", reason="Assignment contract binding absent")
        else:
            require(assignment["contract"].lower() == original.identifier(expected_contract, 40, "dossier Assignment"),
                    "Assignment emitter differs from approved dossier")
            checks["assignmentContract"] = state("PASS", scope="synthetic contract binding")
    checks["dispatchApproval"] = base.get("checks", {}).get("approval",
        state("NOT_RUN", reason="Dispatch approval evidence absent"))
    cost, bids, ranking = bid_review(payload, case, loc, position, original, capacity, registry)
    checks["competitionComparison"] = cost
    report["bids"] = bids
    report["riskAdjustedBestExecution"] = state("BLOCKED", reason="No approved multichain score policy or weights")
    bound = bids.get(selected)
    if bound is None:
        checks["assignment"] = state("NOT_RUN", reason="Selected Solver bid absent")
        return report
    require(bound["quoteHash"] == selected_quote, "Selected Quote hash differs from bid")
    execution = next((event for event in case["events"] if event["kind"] == "execution"), None)
    if execution is not None and execution["outcome"] == "success":
        require(execution["amount"] >= bound["guaranteedOut"], "Successful execution is below selected guarantee")
    if payload.get("selectionRule") != "HIGHEST_GUARANTEED_OUTPUT":
        checks["assignment"] = state("BLOCKED", reason="Unapproved or unspecified selection rule")
    elif cost["status"] != "PASS":
        checks["assignment"] = cost
    else:
        # Existing QuoteBook rule: largest amount, then lowest numeric address.
        winner = min(ranking, key=lambda row: (-row[0], row[1]))
        require(winner[1:] == (selected, selected_quote), "Selection differs from highest guaranteed-output comparator")
        checks["assignment"] = state("PASS", scope="synthetic reference comparator; not a multichain policy approval")
    for event in payload.get("reservations") or []:
        if wrapped.get("sourceThrough") and registry.position(event["at"], chain, original, observations) > registry.position(
            wrapped["sourceThrough"], chain, original, observations
        ):
            checks["exposureCoverage"] = state("NOT_RUN", reason="Exposure event outside source window")
    checks["reservation"], checks["release"] = reservations(
        payload, assignment, bound["eligibility"], case, chain, position, original, registry, base)
    return report


def report(payload, modules):
    output = {"source": "SYNTHETIC", "operationalSupport": False, "crossChainE2e": state("BLOCKED"),
              "bsc97CompetitiveIntentE2e": state("BLOCKED"), "gates": {"sameChainPrerequisite": state("BLOCKED")},
              "chainFinality": {"source": state("NOT_RUN"), "destination": state("NOT_RUN")}}
    try:
        output.update(inspect(payload, *modules))
        output["offlineConsistency"] = state(outcome_status(output["checks"]))
    except (ValueError, TypeError, KeyError, AttributeError) as error:
        output["offlineConsistency"] = state("FAIL", reason=str(error))
    return output
