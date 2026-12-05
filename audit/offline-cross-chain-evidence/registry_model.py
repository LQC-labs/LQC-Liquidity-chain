"""Synthetic lint for the candidate Bridge Adapter Registry state table."""

import csv
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RESIDUALS = {"messages", "custody", "claims", "exposure", "unreconciled"}
SEPARATE = {"PROPOSER", "REVIEWER", "GOVERNANCE", "EXECUTOR", "RISK", "GUARDIAN"}


def rows(name):
    with (ROOT / name).open(encoding="utf-8") as file:
        return list(csv.DictReader(file, delimiter="\t"))


def tables():
    gates = {row["gate"] for row in rows("approval-gates.tsv")}
    transitions = {}
    for row in rows("state-transitions.tsv"):
        key = (row["from"], row["action"], row["role"])
        needed = set(row["gates"].split(","))
        if key in transitions or not needed <= gates:
            raise ValueError("Invalid or duplicate state table row")
        transitions[key] = row["to"], needed
    return transitions


def review(fixture):
    if fixture.get("source") != "SYNTHETIC":
        return {"model": "FAIL", "reason": "Only explicit synthetic fixtures are accepted", "operation": "BLOCKED"}
    transitions = tables()
    current = "DRAFT"
    identity = fixture["dossier"]
    actors, results = {}, []

    def emit(status, reason):
        return {"model": status, "reason": reason, "state": current, "transitions": results, "operation": "BLOCKED"}

    for step in fixture["steps"]:
        action, role, actor = (step[name] for name in ("action", "role", "actor"))
        if step["dossier"] != identity:
            return emit("FAIL", "Route, Adapter version or policy identity changed")
        if role not in SEPARATE:
            return emit("FAIL", "Unknown review role")
        if not isinstance(actor, str) or not actor or any(
            existing == actor and other != role for other, existing in actors.items()
        ):
            return emit("FAIL", "Synthetic role separation conflict")
        if role in actors and actors[role] != actor:
            return emit("BLOCKED", "Role transfer requires a separate approved record")
        if action == "new_dispatch":
            return emit("BLOCKED", "Model provides no operating authorization")
        transition = transitions.get((current, action, role))
        if transition is None:
            return emit("FAIL", "Transition or role is not allowed")
        next_state, required = transition
        evidence = step.get("gates", {})
        if not required <= evidence.keys():
            return emit("BLOCKED", "Missing approval or review gate")
        if any(evidence[gate] != identity for gate in required):
            return emit("FAIL", "Gate is bound to a different dossier")
        if action == "retire":
            residuals = step.get("residuals", {})
            if not RESIDUALS <= residuals.keys():
                return emit("BLOCKED", "Terminal reconciliation evidence incomplete")
            for key in RESIDUALS:
                if type(residuals[key]) is not int or residuals[key] < 0:
                    return emit("FAIL", "Invalid residual accounting count")
            if any(residuals[key] for key in RESIDUALS):
                return emit("BLOCKED", "Unresolved messages, assets, claims or exposure")
            if step.get("archiveAndReplayTombstones") is not True:
                return emit("BLOCKED", "Archive or replay prevention is absent")
        actors[role] = actor
        results.append({"from": current, "action": action, "to": next_state, "scope": "SYNTHETIC"})
        current = next_state
    if not results:
        return emit("NOT_RUN", "No synthetic transition evidence")
    return emit("PASS", "Synthetic state-table consistency")


def sample():
    identity = "fixture-route/adapter-a/v1/policy-a"
    transitions = tables()
    steps = []
    current = "DRAFT"
    for action, role in (("submit", "PROPOSER"), ("review", "REVIEWER"),
                         ("approve", "GOVERNANCE"), ("activate", "EXECUTOR"),
                         ("stop_new", "RISK"), ("emergency_stop", "GUARDIAN"),
                         ("recover_to_drain", "EXECUTOR"), ("retire", "GOVERNANCE")):
        next_state, gates = transitions[(current, action, role)]
        step = dict(action=action, role=role, actor="synthetic-" + role.lower(),
                    dossier=identity, gates={gate: identity for gate in sorted(gates)})
        if action == "retire":
            step.update(residuals=dict.fromkeys(sorted(RESIDUALS), 0), archiveAndReplayTombstones=True)
        steps.append(step)
        current = next_state
    return {"source": "SYNTHETIC", "dossier": identity, "steps": steps}
