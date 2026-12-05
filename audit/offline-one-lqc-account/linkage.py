#!/usr/bin/env python3
"""Check synthetic Smart Account to same-chain Intent record linkage."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
from types import ModuleType

import account_review as account

AUDIT = Path("audit/offline-intent-evidence")
BASE = "6d0b8c01488e7a174827719bb9f55f2c53c055b9"
PINS = {
    "intent_evidence.py": "1576b1ca5b29ab4f21882413a743fc7b19709884dfabd5adf1fd49d79c6c5ba0",
    "profile.json": "eec0554e847d65581e369e22c43c685948ceb4f3c611fca7590e8b499caffab2",
    "LQCSignedIntentHub.sol": "d1f4187d65071324743322137a9ba8948ec42896a45c2dc6a2fc346b499c2afa",
}
STATUS = {"PASS": 0, "FAIL": 1, "NOT_RUN": 2, "BLOCKED": 3}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def verified(path, expected):
    raw = path.read_bytes()
    require(sha256(raw).hexdigest() == expected, f"Checksum mismatch: {path.name}")
    return raw


def module(path, raw):
    loaded = ModuleType(path.stem)
    loaded.__file__ = str(path)
    exec(compile(raw, str(path), "exec"), loaded.__dict__)
    return loaded


def load(repo):
    account.source_check(repo)
    path = repo / AUDIT / "intent_evidence.py"
    intent = module(path, verified(path, PINS[path.name]))
    path = repo / AUDIT / "profile.json"
    profile = json.loads(verified(path, PINS[path.name]), object_pairs_hook=account.unique_object)
    path = repo / account.SOURCE / "intent-v1/LQCSignedIntentHub.sol"
    verified(path, PINS[path.name])
    return account, intent, profile


def status(value, **fields):
    return {"status": value, **fields}


def epochs(row, tools):
    return tuple(tools.uint(row[name]) for name in ("hub", "registry", "risk"))


def account_key(row):
    return tuple(row[name] for name in ("chainId", "factory", "account", "runtimeHash"))


def commit_ref(row, tools):
    return tools.uint(row["blockNumber"]), tools.hex_id(row["blockHash"], 64), tools.hex_id(row["txHash"], 64)


def inspect(data, tools, intent, profile, out):
    if data["source"] != "SYNTHETIC" or data["intent"]["kind"] != "COMPETITIVE_INTENT":
        return {"scope": status("BLOCKED", reason="Only synthetic competitive Intent records supported")}
    require(data["baseline"] == BASE, "Baseline differs")
    bundle = data["intent"]
    checked = intent.correlate(bundle, profile)
    out["intentEvidence"] = checked
    checks = checked["checks"]
    if any(row["status"] == "FAIL" for row in checks.values()):
        return {"intentRecords": status("FAIL", reason="Intent records disagree")}
    refs, last = tools.history(data["snapshots"])
    auth = data["authorization"]
    approved = refs[tools.uint(auth["revision"])]
    current = refs[last]
    require(approved["deployment"] == "DEPLOYED", "Predicted account has no ERC-1271 authorization context")
    require(tools.uint(auth["chainId"]) == approved["chainId"] == profile["chainId"]
            and tools.address(auth["factory"]) == approved["factory"]
            and tools.address(auth["account"]) == approved["account"]
            and tools.hex_id(auth["runtimeHash"], 64) == approved["runtimeHash"]
            and tools.address(auth["owner"]) == approved["owner"]
            and tools.uint(auth["accountNonce"]) == approved["nonce"]
            and tools.uint(auth["accountEpoch"]) == approved["epoch"], "Authorization account binding mismatch")
    require(auth["interface"] == "ERC1271" and tools.address(auth["hub"]) == profile["hub"].lower()
            and tools.address(auth["router"]) == profile["router"].lower(), "Wrong signature interface or domain")
    digest = tools.hex_id(auth["intentDigest"], 64)
    quote = tools.hex_id(auth["quoteHash"], 64)
    solver = tools.address(auth["solver"])
    recipient = tools.address(auth["recipient"])
    intent_nonce, deadline = tools.uint(auth["intentNonce"]), tools.uint(auth["deadline"])
    quote_expiry = tools.uint(auth["quoteExpiry"])
    require(approved["timestamp"] <= quote_expiry <= deadline and approved["timestamp"] < deadline,
            "Invalid recorded deadline or quote lifetime")
    auth_epochs = epochs(auth["protocolEpochs"], tools)
    records = bundle["records"]
    for name, row in records.items():
        for key, expected, validate in (("intentDigest", digest, lambda v: tools.hex_id(v, 64)),
                                         ("quoteHash", quote, lambda v: tools.hex_id(v, 64)),
                                         ("solver", solver, tools.address)):
            if key in row:
                require(validate(row[key]) == expected, f"Authorization {key} mismatch at {name}")
    require(tools.address(records["open"]["user"]) == approved["account"], "Order user is not the Smart Account")
    usable = (current["deployment"] == "DEPLOYED" and account_key(current) == account_key(approved)
              and current["owner"] == approved["owner"] and current["epoch"] == approved["epoch"]
              and current["wallet"] == approved["wallet"] and current["revision"] == approved["revision"])
    out["currentApprovalCache"] = status("NOT_RUN" if usable else "BLOCKED",
        reason="Actual ERC-1271 verification unavailable" if usable else "Account state or session revision changed")
    if "execution" not in data:
        return {"historicalExecution": status("NOT_RUN", reason="Execution context absent")}
    entry = data["execution"]
    execution = refs[tools.uint(entry["revision"])]
    require(execution["deployment"] == "DEPLOYED" and account_key(execution) == account_key(approved)
            and execution["block"] >= approved["block"] and execution["revision"] >= approved["revision"],
            "Execution account context mismatch")
    require(execution["epoch"] == approved["epoch"] and execution["owner"] == approved["owner"],
            "Execution claims authorization from an invalidated owner or epoch")
    require(execution["timestamp"] < deadline and execution["timestamp"] <= quote_expiry,
            "Execution timestamp exceeds authorization window")
    require(epochs(entry["protocolEpochs"], tools) == auth_epochs, "Hub, Registry or Risk epoch changed")
    require(tools.address(entry["hubCaller"]) == solver and tools.address(entry["recipient"]) == recipient,
            "Wrong Hub caller or recipient")
    require(tools.uint(entry["intentNonce"]) == intent_nonce and entry["intentNonceUnusedBeforeExecution"] is True,
            "Intent nonce mismatch or replay")
    record_statuses = [checks[name]["status"] for name in
                       ("order_to_bid_to_selection", "quote_and_assignment", "atomic_execution")]
    if any(value != "PASS" for value in record_statuses):
        return {"historicalExecution": status("NOT_RUN", reason="Selection or atomic settlement records missing")}
    router, settled = records["router"], records["settlement"]
    block, block_hash, tx = commit_ref(router, tools)
    require((execution["block"], execution["blockHash"]) == (block, block_hash)
            and tools.hex_id(entry["txHash"], 64) == tx, "Execution and Router log anchors differ")
    out["walletPortfolioReference"] = {
        "source": "SYNTHETIC", "scope": "SETTLEMENT_REFERENCE_ONLY",
        "chainId": approved["chainId"], "account": approved["account"], "recipient": recipient,
        "intentDigest": digest, "solver": solver, "receiptHash": settled["receiptHash"],
        "settlementId": settled["settlementId"], "blockHash": block_hash, "txHash": tx,
    }
    gasless = data.get("gasless")
    if gasless is not None:
        require(tools.address(gasless["executor"]) == tools.address(gasless["authorizedExecutor"])
                and tools.address(gasless["account"]) == approved["account"]
                and tools.uint(gasless["chainId"]) == approved["chainId"]
                and tools.hex_id(gasless["intentDigest"], 64) == digest
                and tools.uint(gasless["accountNonce"]) == approved["nonce"]
                and execution["timestamp"] <= tools.uint(gasless["expiry"]) <= deadline
                and tools.uint(gasless["cost"]) <= tools.uint(gasless["costCap"]), "Gasless record mismatch")
        tools.address(gasless["sponsor"])
        tools.address(gasless["costAsset"])
        tools.uint(gasless["sponsorNonce"])
        require(gasless["sponsorNonceUnused"] is True, "Gasless sponsor nonce replay")
        out["gasless"] = status("BLOCKED", reason="Sponsor and cost policy approval unavailable")
    return {"historicalExecution": status("PASS", scope="synthetic linkage")}


def review(data, loaded):
    out = {"actualSignature": status("NOT_RUN"), "digestRecalculation": status("NOT_RUN"),
           "finality": status("NOT_RUN"), "operations": status("BLOCKED"),
           "gasless": status("NOT_RUN"), "pendingIntentState": "UNCHANGED"}
    try:
        checks = inspect(data, *loaded, out)
        out["checks"] = checks
        out["status"] = next(code for code in ("FAIL", "BLOCKED", "NOT_RUN", "PASS")
                             if any(row["status"] == code for row in checks.values()))
    except KeyError as error:
        out.update(status="NOT_RUN", reason=f"Evidence absent: {error}")
    except (ValueError, TypeError, AttributeError) as error:
        out.update(status="FAIL", reason=str(error))
    if out["status"] != "PASS":
        out.pop("walletPortfolioReference", None)
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, type=Path)
    parser.add_argument("fixture", type=Path)
    args = parser.parse_args()
    try:
        loaded = load(args.repo)
        result = review(json.loads(args.fixture.read_bytes(), object_pairs_hook=loaded[0].unique_object), loaded)
    except FileNotFoundError as error:
        result = status("NOT_RUN", operations=status("BLOCKED"), reason=str(error))
    except (OSError, ValueError) as error:
        result = status("FAIL", operations=status("BLOCKED"), reason=str(error))
    print(json.dumps(result, indent=2))
    return STATUS[result["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
