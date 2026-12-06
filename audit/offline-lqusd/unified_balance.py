#!/usr/bin/env python3
"""Check synthetic LQUSD holdings and account-scoped multichain views."""
import argparse
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
from types import ModuleType

BASE = "51068a1dfde447f8d4a3cdc831c032a54e90997e"
ACCOUNT = "40626ee9348d065995433cbbecc1322308f8080dfb042a034d17b108a6d8e38a"
CODES = {"PASS": 0, "FAIL": 1, "NOT_RUN": 2, "BLOCKED": 3}
POSITIONS = {"LENDING_DEPOSIT", "LENDING_COLLATERAL", "FUTURES_MARGIN", "ESCROW",
             "PENDING_TRADE", "LOCKED", "IN_TRANSIT", "BURNED_UNPAID", "LP_SHARE"}
HISTORICAL = {"SUBMITTED", "IN_TRANSIT", "BURNED_UNPAID", "SETTLEMENT_RECORDED"}


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def verified(path, expected):
    raw = path.read_bytes()
    need(sha256(raw).hexdigest() == expected, f"Checksum mismatch: {path.name}")
    return raw


def load(repo):
    path = repo / "audit/offline-one-lqc-account/account_review.py"
    account = ModuleType("account_review")
    exec(compile(verified(path, ACCOUNT), str(path), "exec"), account.__dict__)
    account.source_check(repo)
    return account


def label(value):
    need(isinstance(value, str) and value.strip() == value and bool(value), "Invalid record identifier")
    return value


def profiles(rows, account):
    result = {}
    for row in rows:
        chain = account.uint(row["chainId"])
        decimals = account.uint(row["decimals"])
        need(chain > 0 and chain not in result and decimals <= 255, "Invalid chain profile or precision")
        result[chain] = {
            "token": account.address(row["token"]), "decimals": decimals, "identity": label(row["identity"]),
            "claim": label(row["economicClaim"]), "mappingStatus": label(row["mappingStatus"]),
        }
    return result


def select_windows(view, refs, profiles_, account):
    generation = account.uint(view["generation"])
    as_of = account.uint(view["asOf"])
    max_age = account.uint(view["maxAge"])
    max_skew = account.uint(view["maxSkew"])
    latest = {}
    for revision, ref in refs.items():
        need(ref["timestamp"] <= as_of, "Account observation after view cutoff")
        latest[ref["chainId"]] = revision
    active_revision = account.uint(view["activeRevision"])
    need(active_revision == max(refs) and generation > 0, "View is not the current session")
    active = refs[active_revision]
    requested = [account.uint(chain) for chain in view["requestedChainIds"]]
    need(len(set(requested))==len(requested) and all(chain in profiles_ for chain in requested),
         "Invalid requested chain scope")
    windows = {}
    for row in view["windows"]:
        chain = account.uint(row["chainId"])
        revision = account.uint(row["revision"])
        ref = refs[revision]
        checked_at = account.uint(row["observedAt"])
        need(chain in profiles_ and chain not in windows and ref["chainId"] == chain and revision == latest[chain],
             "Chain window duplicate or stale account revision")
        need(ref["wallet"] == active["wallet"] and ref["wallet"] == ref["owner"],
             "Window is outside the current owner wallet")
        need(ref["timestamp"] <= checked_at <= as_of and as_of-ref["timestamp"] <= max_age,
             "Stale or future chain window")
        windows[chain] = (ref, checked_at)
    need(set(windows)<=set(requested),"Unrequested chain window")
    if set(windows)!=set(requested) or active["chainId"] not in windows:
        raise KeyError("complete requested chain window")
    if windows:
        times = [row[0]["timestamp"] for row in windows.values()]
        observed = [row[1] for row in windows.values()]
        need(max(times)-min(times) <= max_skew and max(observed)-min(observed) <= max_skew,
             "Cross-chain windows exceed snapshot skew")
    return generation, windows


def current_row(row, refs, generation, windows, account):
    revision = account.uint(row["revision"])
    ref = refs[revision]
    chain = account.uint(row["chainId"])
    query = account.uint(row["generation"])
    need(query > 0 and query <= generation, "Future or zero query generation")
    need(ref["chainId"] == chain, "Response chain differs from its recorded account context")
    if query != generation or chain not in windows or windows[chain][0]["revision"] != revision:
        return None
    need(ref["chainId"] == chain and account.uint(row["blockNumber"]) == ref["block"]
         and account.hex_id(row["blockHash"], 64) == ref["blockHash"]
         and account.uint(row["observedAt"]) == windows[chain][1], "Response block or time differs from window")
    if row["role"] == "SMART_ACCOUNT":
        need(ref["deployment"] == "DEPLOYED" and account.uint(row["accountNonce"]) == ref["nonce"]
             and account.uint(row["accountEpoch"]) == ref["epoch"], "Smart Account nonce or epoch differs")
    else:
        need(row["role"] == "CONNECTED_WALLET" and "accountNonce" not in row and "accountEpoch" not in row,
             "Connected wallet is not the Smart Account nonce scope")
    return ref


def asset_match(row, profile, account):
    need(account.address(row["token"]) == profile["token"] and account.uint(row["decimals"]) == profile["decimals"],
         "Asset contract or decimals differ")


def project_wallet(rows, refs, generation, windows, assets, account):
    seen, excluded, output = set(), [], []
    available = defaultdict(int)
    gross = defaultdict(int)
    unknown = set()
    for row in rows:
        ref = current_row(row, refs, generation, windows, account)
        if ref is None:
            excluded.append({"revision": row["revision"], "generation": row["generation"], "reason": "STALE_SCOPE"})
            continue
        chain = ref["chainId"]
        asset_match(row, assets[chain], account)
        key = chain, account.address(row["holder"]), assets[chain]["token"]
        need(key not in seen, "Duplicate Wallet/Portfolio holder balance")
        seen.add(key)
        parsed, rejected = account.balances([row],refs,ref)
        need(len(parsed)==1 and not rejected, "Unusable wallet observation")
        value = {**parsed[0], "blockNumber":ref["block"],"observedAt":row["observedAt"],
                 "generation":generation}
        if value["status"] == "KNOWN":
            encumbered = account.uint(row["encumbered"])
            need(encumbered <= value["amount"], "Encumbrance exceeds wallet quantity")
            value.update(encumbered=encumbered,available=value["amount"]-encumbered)
            gross[chain]+=value["amount"]
            available[chain]+=value["available"]
        else:
            need("encumbered" not in row, "Unknown balance carries encumbrance amount")
            unknown.add(chain)
        output.append(value)
    for chain, (ref, _) in windows.items():
        expected = {ref["wallet"]}
        if ref["deployment"] == "DEPLOYED":
            expected.add(ref["account"])
        if not all((chain,holder,assets[chain]["token"]) in seen for holder in expected):
            unknown.add(chain)
    return output, gross, available, unknown, excluded


def positions(rows, refs, generation, windows, profiles_, account):
    ids, exposures, output, excluded = set(), set(), [], []
    for row in rows:
        ref = current_row(row,refs,generation,windows,account)
        if ref is None:
            excluded.append({"revision":row["revision"],"generation":row["generation"],"reason":"STALE_POSITION"})
            continue
        chain = ref["chainId"]
        holder = account.address(row["holder"])
        need(holder == ref["account" if row["role"]=="SMART_ACCOUNT" else "wallet"], "Position holder differs")
        ident = account.hex_id(row["positionId"],64)
        exposure = account.hex_id(row["economicPositionId"],64)
        kind = row["kind"]
        need(kind in POSITIONS and (chain,ident) not in ids and exposure not in exposures,
             "Duplicate financial position or representation")
        ids.add((chain,ident))
        exposures.add(exposure)
        status = row["status"]
        need(status in ("KNOWN","UNKNOWN","FAILED"),"Invalid position query status")
        token = account.address(row["token"])
        decimals = account.uint(row["decimals"])
        if kind == "LP_SHARE":
            need(decimals<=255 and token!=profiles_[chain]["token"] and "underlyingAmount" not in row,
                 "LP cannot carry a second recognized underlying quantity")
        else:
            asset_match(row,profiles_[chain],account)
        amount = account.uint(row["amount"]) if status=="KNOWN" else None
        need(status=="KNOWN" or "amount" not in row, "Unavailable position carries amount")
        output.append({"chainId":chain,"holder":holder,"positionId":ident,"kind":kind,"status":status,
                       "amount":amount,"token":token,"decimals":decimals,"includedInWalletTotals":False})
    return output,excluded


def historical(rows, refs, profiles_, account):
    ids, links, output = set(), set(), []
    for row in rows:
        chain = account.uint(row["chainId"])
        ref = refs[account.uint(row["originRevision"])]
        need(ref["chainId"]==chain and account.address(row["owner"])==ref["owner"]
             and account.address(row["account"])==ref["account"],"Historical record is outside its original account scope")
        kind = row["kind"]
        need(kind in HISTORICAL,"Unsupported historical record")
        ident = account.hex_id(row["id"],64)
        evidence = account.hex_id(row["evidenceId"],64)
        need((chain,ident) not in ids and (chain,evidence) not in links,"Duplicate historical claim or evidence")
        ids.add((chain,ident))
        links.add((chain,evidence))
        asset_match(row,profiles_[chain],account)
        output.append({"chainId":chain,"kind":kind,"id":ident,"evidenceId":evidence,"owner":ref["owner"],
                       "account":ref["account"],"originRevision":ref["revision"],
                       "token":profiles_[chain]["token"],"amount":account.uint(row["amount"]),
                       "decimals":profiles_[chain]["decimals"],"includedInWalletTotals":False})
    return output


def gasless(rows, refs, profiles_, account):
    ids, settled, states, output = set(), set(), {}, []
    for row in rows:
        chain = account.uint(row["chainId"])
        ref = refs[account.uint(row["originRevision"])]
        need(ref["chainId"]==chain and account.address(row["account"])==ref["account"],
             "Gasless cost account scope differs")
        asset_match(row,profiles_[chain],account)
        ident = account.hex_id(row["id"],64)
        payment = account.hex_id(row["paymentId"],64)
        state = row["state"]
        key = chain,payment
        need((chain,ident) not in ids and state in ("RESERVED","SETTLED")
             and (key not in states or states[key]=="RESERVED" and state=="SETTLED"),
             "Duplicate or retroactive Gasless payment state")
        if state=="SETTLED":
            tx = chain,account.hex_id(row["txHash"],64)
            need(tx not in settled, "Duplicate Gasless settlement transaction")
            settled.add(tx)
        ids.add((chain,ident))
        states[key] = state
        output.append({"chainId":chain,"paymentId":payment,"state":state,"amount":account.uint(row["amount"]),
                       "decimals":profiles_[chain]["decimals"],"balanceDeduction":False})
    return output


def summary(windows, assets, gross, available, unavailable, view, account):
    by_chain = [{"chainId":c,"token":assets[c]["token"],"decimals":assets[c]["decimals"],
                 "status":"NOT_RUN" if c in unavailable else "PASS",
                 "confirmedGrossSubtotal":gross.get(c,0) if c not in unavailable or c in gross else None,
                 "confirmedAvailableSubtotal":available.get(c,0) if c not in unavailable or c in available else None}
                for c in sorted(windows)]
    group = view["aggregation"]
    compatible = (group.get("source")=="SYNTHETIC" and group.get("sameClaimApproved") is True
                  and all(assets[c]["mappingStatus"]=="SYNTHETIC_APPROVED" and assets[c]["identity"]=="SYNTHETIC_LQUSD"
                          and assets[c]["claim"]==group.get("economicClaim") for c in windows))
    unified = {"status":"BLOCKED","spendableAcrossChains":False}
    if compatible and unavailable:
        unified["status"]="NOT_RUN"
    elif compatible:
        scale = max(assets[c]["decimals"] for c in windows)
        display = account.uint(view["displayDecimals"])
        need(display<=scale,"Display precision exceeds exact common scale")
        exact = sum(gross.get(c,0)*10**(scale-assets[c]["decimals"]) for c in windows)
        unified.update(status="PASS",exactUnits=exact,decimals=scale,
                       displayUnits=exact//10**(scale-display),displayDecimals=display)
    return by_chain,unified


def review(data, account):
    out = {"status":"NOT_RUN","operations":"BLOCKED","actualBacking":"BLOCKED","actualReserveProof":"NOT_RUN",
           "finality":"NOT_RUN","usdValuation":"BLOCKED","reserveCoverage":"SEPARATE_ACCOUNTING",
           "pegStatus":"NOT_USED_FOR_TOKEN_QUANTITY"}
    try:
        if data["source"]!="SYNTHETIC":
            return {**out,"status":"BLOCKED","reason":"Only explicit synthetic records are supported"}
        need(data["baseline"]==BASE,"Baseline mismatch")
        assets=profiles(data["assets"],account)
        refs,_=account.history(data["accountSnapshots"])
        if not refs:
            return {**out,"reason":"Account snapshots absent"}
        view=data["view"]
        generation,windows=select_windows(view,refs,assets,account)
        balances,gross,available,incomplete,excluded=project_wallet(data["balances"],refs,generation,windows,assets,account)
        positions_,stale_positions=positions(data["positions"],refs,generation,windows,assets,account)
        history=historical(data["history"],refs,assets,account)
        costs=gasless(data["gasless"],refs,assets,account)
        by_chain,unified=summary(windows,assets,gross,available,incomplete,view,account)
        return {**out,"status":unified["status"],"scope":"SYNTHETIC_QUERY_ONLY","byChain":by_chain,
                "unifiedView":unified,"walletBalances":balances,"positions":positions_,"excluded":excluded+stale_positions,
                "preservedHistory":history,"gaslessRecords":costs}
    except KeyError as error:
        return {**out,"reason":f"Evidence missing: {error}"}
    except (ValueError,TypeError,AttributeError) as error:
        return {**out,"status":"FAIL","reason":str(error)}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo",required=True,type=Path)
    parser.add_argument("fixture",type=Path)
    args=parser.parse_args()
    try:
        account=load(args.repo)
        payload=json.loads(args.fixture.read_bytes(),object_pairs_hook=account.unique_object)
        output=review(payload,account)
    except FileNotFoundError as error:
        output={"status":"NOT_RUN","reason":str(error),"operations":"BLOCKED"}
    except (OSError,ValueError) as error:
        output={"status":"FAIL","reason":str(error),"operations":"BLOCKED"}
    print(json.dumps(output,indent=2))
    return CODES[output["status"]]


if __name__=="__main__":
    raise SystemExit(main())
