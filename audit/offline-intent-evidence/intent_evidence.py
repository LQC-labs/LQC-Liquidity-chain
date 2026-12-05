#!/usr/bin/env python3
"""Validate archived Intent evidence offline. No RPC or transaction operations."""

import json
import re

ADDRESS = re.compile(r"0x[0-9a-f]{40}", re.I)
HASH = re.compile(r"0x[0-9a-f]{64}", re.I)
SHA = re.compile(r"[0-9a-f]{64}")

# These are normalized review fields. Some fields are sourced from state reads
# or receipts in addition to the named event.
SCHEMA = {
    "open": ("quote_book", "orderId user amountIn"),
    "bid": ("quote_book", "orderId solver guaranteedOut"),
    "selection": ("quote_book", "orderId intentDigest solver quoteHash guaranteedOut"),
    "assignment": ("assignment", "intentDigest solver quoteHash guaranteedOut"),
    "router": ("router", "intentDigest executionHash routeId amountIn amountOut"),
    "receipt": ("receipt", "intentDigest executionHash routeId receiptHash amountOut receiptSolver"),
    "hub_settlement": ("hub", "intentDigest solver quoteHash receiptHash amountOut"),
    "settlement": ("verifier", "intentDigest solver receiptHash settlementId amountOut"),
    "exposure_release": ("assignment", "intentDigest amountIn"),
    "reporter": ("reporter", "intentDigest solver receiptHash settlementId amountOut settledBlockHash"),
    "reputation": ("reputation", "settlementId solver successDelta totalDelta"),
    "finality": ("verifier", "settlementId settledBlockHash inclusionProofSha256"),
}
AMOUNTS = {"amountIn", "amountOut", "guaranteedOut", "successDelta", "totalDelta"}
ADDRESSES = {"user", "solver", "receiptSolver", "contract"}


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate JSON key: {key}")
        result[key] = value
    return result


def decode(data):
    return json.loads(data, object_pairs_hook=unique_object)


def normalize(record, required):
    if set(record) != required:
        raise ValueError(f"Field mismatch: missing {sorted(required - record.keys())}; "
                         f"unexpected {sorted(record.keys() - required)}")
    values = {}
    for key, value in record.items():
        if key in AMOUNTS or key in {"chainId", "blockNumber", "logIndex"}:
            if type(value) is not int or not 0 <= value < 2**256:
                raise ValueError(f"Invalid unsigned integer: {key}")
            if key in AMOUNTS and value == 0:
                raise ValueError(f"Zero value: {key}")
            values[key] = value
            continue
        pattern = ADDRESS if key in ADDRESSES else SHA if key == "inclusionProofSha256" else HASH
        if not isinstance(value, str) or not pattern.fullmatch(value) or not int(value, 16):
            raise ValueError(f"Invalid identifier: {key}")
        values[key] = value.lower()
    return values


def correlate(bundle, profile):
    if not isinstance(bundle, dict) or set(bundle) != {"source", "kind", "records"}:
        raise ValueError("Expected one competitive Intent bundle with source, kind and records")
    source, kind, records = bundle["source"], bundle["kind"], bundle["records"]
    if not isinstance(source, str) or source != "SYNTHETIC" or kind != "COMPETITIVE_INTENT":
        raise ValueError("Expected one competitive Intent bundle with an explicit source")
    if not isinstance(records, dict) or records.keys() - SCHEMA.keys():
        raise ValueError("Unknown records")
    chain = profile["chainId"]
    profile = {**profile, "quote_book": profile["quoteBook"], "internal_solver": profile["receiptSolver"],
               "receipt": profile["receiptContract"]}
    validated, checks, slots = {}, {}, set()
    blocks, transactions = {}, {}
    for stage, (role, fields) in SCHEMA.items():
        if stage not in records:
            checks[stage] = {"status": "NOT_RUN", "reason": "Evidence absent"}
            continue
        try:
            record = records[stage]
            if not isinstance(record, dict):
                raise ValueError("Expected a single record")
            required = set(fields.split()) | {"chainId", "contract"}
            if stage != "finality":
                required |= {"txHash", "blockHash", "blockNumber", "logIndex"}
            entry = normalize(record, required)
            if entry["chainId"] != chain or entry["contract"] != profile[role].lower():
                raise ValueError("Chain or expected contract mismatch")
            if stage != "finality":
                height, block_hash, tx = entry["blockNumber"], entry["blockHash"], entry["txHash"]
                if blocks.get(height, block_hash) != block_hash:
                    raise ValueError("Conflicting hashes for the same block height")
                if transactions.get(tx, height) != height:
                    raise ValueError("Transaction appears in conflicting blocks")
                slot = (block_hash, entry["logIndex"])
                if slot in slots:
                    raise ValueError("Duplicate log location")
                slots.add(slot)
                blocks[height] = block_hash
                transactions[tx] = height
            validated[stage] = entry
            checks[stage] = {"status": "PASS", "scope": "record format and pinned domain"}
        except (ValueError, TypeError, KeyError) as error:
            checks[stage] = {"status": "FAIL", "reason": str(error)}

    def link(name, stages, predicate):
        if any(checks[stage]["status"] == "FAIL" for stage in stages):
            checks[name] = {"status": "BLOCKED", "reason": "Malformed or inconsistent input record"}
        elif any(stage not in validated for stage in stages):
            checks[name] = {"status": "NOT_RUN", "reason": "Required evidence absent"}
        elif predicate(*(validated[stage] for stage in stages)):
            checks[name] = {"status": "PASS", "scope": "normalized record consistency"}
        else:
            checks[name] = {"status": "FAIL", "reason": "Records disagree"}

    def same(fields, *rows):
        return all(len({row[field] for row in rows}) == 1 for field in fields.split())

    def position(row):
        return row["blockNumber"], row["logIndex"]

    link("order_to_bid_to_selection", ("open", "bid", "selection"), lambda o, b, s:
         same("orderId", o, b, s) and same("solver guaranteedOut", b, s)
         and position(o) < position(b) < position(s))
    link("quote_and_assignment", ("selection", "assignment"), lambda s, a:
         same("intentDigest solver quoteHash guaranteedOut txHash blockHash blockNumber", s, a)
         and position(a) < position(s))
    link("atomic_execution", ("open", "selection", "router", "receipt", "hub_settlement", "settlement"), lambda o, s, r, e, h, v:
         same("orderId", o, s) and same("amountIn", o, r)
         and same("intentDigest", s, r, e, h, v) and same("solver", s, h, v)
         and same("quoteHash", s, h) and same("executionHash routeId", r, e)
         and same("receiptHash", e, h, v)
         and same("amountOut txHash blockHash blockNumber", r, e, h, v)
         and e["receiptSolver"] == profile["internal_solver"].lower()
         and e["amountOut"] >= s["guaranteedOut"] and position(s) < position(r)
         and position(r) < position(e) < position(v) < position(h))
    link("exposure_release_link", ("open", "selection", "hub_settlement", "exposure_release"), lambda o, s, h, x:
         same("orderId", o, s) and same("intentDigest", s, h, x)
         and same("amountIn", o, x) and same("txHash blockHash blockNumber", h, x) and position(x) < position(h))
    link("reporter_once", ("settlement", "reporter", "reputation"), lambda s, r, p:
         same("intentDigest solver receiptHash settlementId amountOut", s, r)
         and same("solver settlementId txHash blockHash blockNumber", r, p)
         and r["settledBlockHash"] == s["blockHash"] and position(s) < position(r)
         and position(r) < position(p) and p["successDelta"] == p["totalDelta"] == 1)
    link("finality_reference", ("settlement", "finality"), lambda s, f:
         same("settlementId", s, f) and s["blockHash"] == f["settledBlockHash"])
    proof = {"status": "NOT_RUN", "archivedBytes": False, "reason": "Proof bytes absent from the reviewed evidence"}
    if "finality" in validated and source == "SYNTHETIC":
        proof["reason"] = "Synthetic proof reference is a fixture identifier"
    return {"source": source, "checks": checks, "proofVerification": proof,
            "bsc97E2e": {"status": "BLOCKED", "reason": "Record comparison cannot establish canonical finality or E2E"}}
