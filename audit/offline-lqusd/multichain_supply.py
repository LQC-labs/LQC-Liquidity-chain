#!/usr/bin/env python3
"""Reconcile synthetic LQUSD supply, transfers, claims and wallet views."""
import argparse
import json
from pathlib import Path
import lqusd_review
import reserve_accounting
import unified_balance

BASE = "51068a1dfde447f8d4a3cdc831c032a54e90997e"
CODES = {"PASS": 0, "FAIL": 1, "NOT_RUN": 2, "BLOCKED": 3}
ORIGINS = {"BRIDGE_LOCK", "BRIDGE_BURN"}
TERMINALS = {"BRIDGE_MINT", "BRIDGE_RELEASE", "BRIDGE_REFUND"}


class Unapproved(ValueError):
    pass


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def load(repo):
    account, cross = lqusd_review.load(repo)
    account.source_check(repo)
    return account, unified_balance, reserve_accounting, cross


def loc(row, account):
    return (account.uint(row["chainId"]),account.uint(row["blockNumber"]),
            account.hex_id(row["blockHash"],64),account.hex_id(row["txHash"],64),
            account.uint(row["logIndex"]))


def supply_scope(book, wallet, account):
    cutoff = account.uint(book["asOf"])
    need(cutoff == account.uint(book["closing"]["asOf"]) == account.uint(wallet["view"]["asOf"]),
         "Reserve, supply, claims and wallet cutoff differ")
    refs, _ = account.history(wallet["accountSnapshots"])
    windows = {w["chainId"]:refs[w["revision"]] for w in wallet["view"]["windows"]}
    assets = {r["chainId"]:r for r in wallet["assets"]}
    result = {}
    for row in book["closing"]["supplies"]:
        chain = account.uint(row["chainId"])
        ref, asset = windows[chain],assets[chain]
        amount = account.uint(row["amount"]) if row["status"]=="KNOWN" else None
        need(chain not in result and account.address(row["token"])==account.address(asset["token"])
             and account.uint(row["decimals"])==account.uint(asset["decimals"])
             and account.uint(row["blockNumber"])==ref["block"]
             and account.hex_id(row["blockHash"],64)==ref["blockHash"],
             "Closing supply does not match wallet chain, unit or block")
        if amount is None:
            need(row["status"] in ("UNKNOWN","FAILED") and "amount" not in row,
                 "Unverified supply carries a quantity")
            raise KeyError("known closing supply")
        result[chain] = {"amount":amount,"decimals":asset["decimals"],"blockNumber":ref["block"],
                         "blockHash":ref["blockHash"],"token":account.address(asset["token"])}
    if set(result)!=set(windows):
        raise KeyError("closing supply for all queried chains")
    return cutoff,result


def events_by_message(book, account):
    # The integration requires the observed lifecycle from origin within the supplied window.
    if book["openingBridges"]:
        raise KeyError("opening bridge lifecycle anchor")
    messages = {}
    ids = set()
    for event in book["journal"]:
        if event["kind"] not in ORIGINS | TERMINALS:
            continue
        key=account.hex_id(event["messageId"],64)
        part="origin" if event["kind"] in ORIGINS else "terminal"
        entry=messages.setdefault(key,{})
        need(part not in entry and event["eventId"] not in ids,"Duplicate bridge origin or terminal ledger entry")
        ids.add(event["eventId"])
        entry[part]=event
    return messages


def bind_ledger(event, observed, case, account, cutoff):
    need(loc(event["location"],account)==loc(observed["loc"],account)
         and account.uint(observed["loc"]["timestamp"])<=account.uint(event["at"])<=cutoff,
         "Ledger event differs from audited transaction, block, log or time")
    need(account.uint(event["chainId"])==account.uint(observed["loc"]["chainId"])
         and account.address(event["token"])==account.address(observed["asset"])
         and account.uint(event["decimals"])==account.uint(observed["decimals"])
         and account.uint(event["amount"])==account.uint(observed["amount"])
         and account.address(event["recipient"])==account.address(case["intent"]["recipient"])
         and account.hex_id(event["intentId"],64)==account.hex_id(case["intent"]["orderId"],64)
         and account.hex_id(event["intentDigest"],64)==account.hex_id(case["intent"]["digest"],64),
         "Ledger token, amount, Intent or recipient differs")


def bridge_checks(cases, book, cutoff, chains, account, cross):
    journals=events_by_message(book,account)
    seen, orders, intents, slots, blocks, heights, tx_blocks = set(),set(),set(),set(),{},{},{}
    results=[]
    for case in cases:
        need(case["source"]=="SYNTHETIC","Mixed bridge provenance")
        message=account.hex_id(case["intent"]["messageId"],64)
        need(message not in seen,"Duplicate bridge evidence message")
        seen.add(message)
        order=account.hex_id(case["intent"]["orderId"],64)
        intent_digest=account.hex_id(case["intent"]["digest"],64)
        need(order not in orders and intent_digest not in intents,"Repeated Intent across bridge messages")
        orders.add(order)
        intents.add(intent_digest)
        entries=journals[message]
        origin=entries["origin"]
        terminal=entries.get("terminal")
        result=cross.report(case)
        state=result["offlineConsistency"]["status"]
        need(state!="FAIL",f"Cross-chain audit mismatch: {result['offlineConsistency'].get('reason','')}")
        events={e["kind"]:e for e in case["events"]}
        src,dst=case["sourceDomain"]["chainId"],case["destinationDomain"]["chainId"]
        need(src==origin["chainId"] and dst==origin["destination"] and src!=dst,"Bridge direction differs")
        for domain,chain in ((case["sourceDomain"],src),(case["destinationDomain"],dst)):
            need(account.address(domain["asset"]["address"])==chains[chain]["token"]
                 and account.uint(domain["asset"]["decimals"])==chains[chain]["decimals"],
                 "Bridge domain token or precision differs")
        for event in events.values():
            chain,height,block,tx,idx=loc(event["loc"],account)
            slot=(chain,block,idx)
            closing=chains[chain]
            need(height<=closing["blockNumber"] and (height!=closing["blockNumber"] or block==closing["blockHash"])
                 and account.uint(event["loc"]["timestamp"])<=cutoff and slot not in slots
                 and blocks.setdefault((chain,height),block)==block and heights.setdefault((chain,block),height)==height
                 and tx_blocks.setdefault((chain,tx),block)==block,"Duplicate or conflicting bridge event anchor")
            slots.add(slot)
        bind_ledger(origin,events["escrow"],case,account,cutoff)
        if result.get("policyAtDispatch",{}).get("status")!="PASS":
            raise KeyError("effective synthetic dispatch policy")
        if terminal is None:
            need(not ({"receipt","settlement","refund"} & events.keys())
                 and not (events.get("execution",{}).get("amount",0)>0),
                 "Destination effect or refund absent from supply ledger")
            phase="IN_TRANSIT"
        elif terminal["kind"]=="BRIDGE_MINT":
            if state!="PASS" or result.get("lifecycle")!="SETTLED":
                raise KeyError("matched destination settlement")
            receipt=events["receipt"]
            settlement=events["settlement"]
            bind_ledger(terminal,receipt,case,account,cutoff)
            need(receipt["amount"]==settlement["amount"],"Destination receipt and settlement quantity differ")
            phase="MINTED"
        else:
            if state!="PASS" or result.get("lifecycle")!="REFUND_RECORDED":
                raise Unapproved("Refund lacks verified synthetic destination non-execution")
            bind_ledger(terminal,events["refund"],case,account,cutoff)
            witness=events["terminal_non_execution"]["terminalProof"]
            need(account.hex_id(terminal["destinationNonExecution"]["id"],64)==account.hex_id(witness["id"],64)
                 and account.uint(terminal["destinationNonExecution"]["observedAt"])
                     ==account.uint(events["terminal_non_execution"]["loc"]["timestamp"]),
                 "Refund witness differs from ledger")
            phase="RELEASED"
        results.append({"messageId":message,"intentId":case["intent"]["orderId"],"intentDigest":case["intent"]["digest"],
                        "recipient":case["intent"]["recipient"],"source":src,"destination":dst,"state":phase,
                        "sourceEvent":origin["location"],"terminalEvent":terminal["location"] if terminal else None,
                        "lockedAtSource":origin["amount"] if origin["kind"]=="BRIDGE_LOCK" and phase!="RELEASED" else 0,
                        "includedInAvailable":False})
    if seen!=set(journals):
        raise KeyError("Cross-chain references for every ledger message")
    return results


def supply_summary(book, chains):
    opening={row["chainId"]:row["amount"] for row in book["openingSupply"]}
    increases={"ISSUE","BRIDGE_MINT"}
    decreases={"SUPPLY_BURN","REDEMPTION_BURN","BRIDGE_BURN"}
    return [{"chainId":chain,**scope,"opening":opening[chain],
             "minted":sum(row["amount"] for row in book["journal"]
                          if row.get("chainId")==chain and row["kind"] in increases),
             "burned":sum(row["amount"] for row in book["journal"]
                          if row.get("chainId")==chain and row["kind"] in decreases)}
            for chain,scope in sorted(chains.items())]


def review(data, loaded):
    account,balance,ledger,cross=loaded
    out={"status":"NOT_RUN","actualReserveProof":"NOT_RUN","chainFinality":"NOT_RUN",
         "actualBacking":"BLOCKED","priceConversion":"BLOCKED","operations":"BLOCKED"}
    try:
        if data["source"]!="SYNTHETIC":
            return {**out,"status":"BLOCKED","reason":"Only synthetic inputs supported"}
        need(data["baseline"]==BASE,"Baseline mismatch")
        book,wallet=data["accounting"],data["wallet"]
        need(book["source"]==wallet["source"]=="SYNTHETIC","Mixed input provenance")
        cutoff,chains=supply_scope(book,wallet,account)
        transfers=bridge_checks(data["bridgeEvidence"],book,cutoff,chains,account,cross)
        accounting=ledger.review(book)
        wallet_view=balance.review(wallet,account)
        out.update(accounting=accounting,wallet=wallet_view,bridges=transfers,cutoff=cutoff)
        statuses={accounting["status"],wallet_view["status"]}
        if wallet_view["status"]=="PASS":
            for row in wallet_view["byChain"]:
                chain=row["chainId"]
                locked=sum(t["lockedAtSource"] for t in transfers if t["source"]==chain)
                need(row["confirmedGrossSubtotal"]<=chains[chain]["amount"]-locked,
                     "Observed wallet holdings exceed chain supply net of bridge locks")
        out["status"]=next(state for state in ("FAIL","BLOCKED","NOT_RUN","PASS") if state in statuses)
        if accounting["status"]=="PASS":
            out["supplyByChain"]=supply_summary(book,chains)
        out["scope"]="SYNTHETIC_INTEGRATION_ONLY"
    except Unapproved as error:
        out.update(status="BLOCKED",reason=str(error))
    except KeyError as error:
        out.update(status="NOT_RUN",reason=f"Evidence missing: {error}")
    except (ValueError,TypeError,AttributeError) as error:
        out.update(status="FAIL",reason=str(error))
    return out


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo",type=Path,required=True)
    parser.add_argument("fixture",type=Path)
    args=parser.parse_args()
    try:
        loaded=load(args.repo)
        data=json.loads(args.fixture.read_bytes(),object_pairs_hook=loaded[0].unique_object)
        result=review(data,loaded)
    except FileNotFoundError as error:
        result={"status":"NOT_RUN","operations":"BLOCKED","reason":str(error)}
    except (OSError,ValueError) as error:
        result={"status":"FAIL","operations":"BLOCKED","reason":str(error)}
    print(json.dumps(result,indent=2))
    return CODES[result["status"]]


if __name__=="__main__":
    raise SystemExit(main())
