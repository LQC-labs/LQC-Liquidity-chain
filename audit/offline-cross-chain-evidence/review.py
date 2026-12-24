#!/usr/bin/env python3
"""Run candidate Cross-chain checks on explicit offline synthetic fixtures."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
from types import ModuleType

import cross_chain_review
import registry_evidence
import registry_model
import settlement_evidence
import solver_evidence

CAPACITY_SHA256 = "95a40bc774cc1e733952eb4b2ba2e498338904671a2cf837e8d585089f255d81"
MODES = ("message", "registry-model", "adapter", "solver", "settlement")
STATUS_CODES = {"PASS": 0, "FAIL": 1, "NOT_RUN": 2, "BLOCKED": 3}


def capacity_module():
    path = Path(__file__).resolve().parent.parent / "offline-intent-evidence" / "capacity_evidence.py"
    data = path.read_bytes()
    if sha256(data).hexdigest() != CAPACITY_SHA256:
        raise ValueError("Baseline capacity checker SHA-256 mismatch")
    module = ModuleType("baseline_capacity_evidence")
    exec(compile(data, str(path), "exec"), module.__dict__)
    return module


def detail(mode, fixture):
    if mode == "message":
        return cross_chain_review.report(fixture)
    if mode == "registry-model":
        return registry_model.review(fixture)
    transitions = registry_model.tables()
    if mode == "adapter":
        return registry_evidence.report(fixture, cross_chain_review, transitions)
    dependencies = registry_evidence, capacity_module(), cross_chain_review, transitions
    if mode == "solver":
        return solver_evidence.report(fixture, dependencies)
    return settlement_evidence.review(fixture, (solver_evidence, dependencies))


def outcome(mode, fixture):
    if not isinstance(fixture, dict):
        return {"status": "FAIL", "reason": "Fixture must be an object"}
    if "source" not in fixture:
        return {"status": "NOT_RUN", "reason": "Provenance missing"}
    if fixture["source"] != "SYNTHETIC":
        return {"status": "BLOCKED", "reason": "Only explicit synthetic evidence is supported"}
    try:
        checked = detail(mode, fixture)
        offline = ({"status": checked["model"], "reason": checked["reason"]}
                   if mode == "registry-model" else checked["offlineConsistency"])
    except (FileNotFoundError, KeyError) as error:
        return {"status": "NOT_RUN", "reason": str(error)}
    except (OSError, TypeError, ValueError, AttributeError) as error:
        return {"status": "FAIL", "reason": str(error)}
    lifecycle = checked.get("lifecycle")
    if mode == "adapter":
        lifecycle = checked.get("legacyMessage", {}).get("lifecycle")
    elif mode == "solver":
        lifecycle = checked.get("registryEvidence", {}).get("legacyMessage", {}).get("lifecycle")
    if lifecycle == "PARTIAL" and offline["status"] != "FAIL":
        offline = {"status": "BLOCKED", "reason": "Partial execution policy lacks approval"}
    return {**offline, "detail": checked}


def envelope(mode, checked):
    return {"mode": mode, "scope": "SYNTHETIC_OFFLINE_ONLY",
            "offlineConsistency": checked, "operationalSupport": False,
            "crossChainE2e": {"status": "BLOCKED"},
            "bsc97CompetitiveIntentE2e": {"status": "BLOCKED"},
            "actualSignatures": {"status": "NOT_RUN"},
            "proofs": {side: {key: {"status": "NOT_RUN"} for key in
                             ("transactionInclusion", "receiptInclusion", "trustedAnchor", "canonicality", "finality")}
                       for side in ("source", "destination")}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=MODES)
    parser.add_argument("fixture", type=Path)
    args = parser.parse_args()
    try:
        fixture = json.loads(args.fixture.read_bytes(), object_pairs_hook=cross_chain_review.unique_object)
        checked = outcome(args.mode, fixture)
    except FileNotFoundError as error:
        checked = {"status": "NOT_RUN", "reason": str(error)}
    except (OSError, ValueError) as error:
        checked = {"status": "FAIL", "reason": str(error)}
    print(json.dumps(envelope(args.mode, checked), indent=2, ensure_ascii=False))
    return STATUS_CODES[checked["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
