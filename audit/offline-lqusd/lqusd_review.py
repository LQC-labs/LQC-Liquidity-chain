#!/usr/bin/env python3
"""Compare synthetic issuance, reserve, redemption and multichain evidence."""
import argparse
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
from types import ModuleType

HERE = Path(__file__).resolve().parent
BASE = "51068a1dfde447f8d4a3cdc831c032a54e90997e"
CODES = {"PASS": 0, "FAIL": 1, "NOT_RUN": 2, "BLOCKED": 3}
PLACES = {"WALLET", "DEPOSIT", "COLLATERAL", "MARGIN", "ESCROW"}
UNIT = "SYNTHETIC_USD_UNIT"


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def load(repo):
    modules = {}
    for line in (HERE / "upstream.sha256").read_text().splitlines():
        expected, name = line.split("  ", 1)
        path = repo / name
        raw = path.read_bytes()
        require(sha256(raw).hexdigest() == expected, f"Upstream checksum mismatch: {name}")
        if path.suffix == ".py":
            module = ModuleType(path.stem)
            exec(compile(raw, str(path), "exec"), module.__dict__)
            modules[path.stem] = module
    return modules["account_review"], modules["cross_chain_review"]


def normalize(amount, decimals, scale):
    require(decimals <= scale <= 255, "Insufficient common precision")
    return amount * 10**(scale-decimals)


class Anchors:
    def __init__(self, account, cross):
        self.account = account
        self.cross = cross
        self.blocks = {}
        self.heights = {}
        self.logs = set()
        self.transactions = {}

    def block(self, row):
        chain = self.account.uint(row["chainId"])
        height = self.account.uint(row["blockNumber"])
        block = self.account.hex_id(row["blockHash"], 64)
        require(chain > 0 and self.blocks.setdefault((chain,height),block) == block and
                self.heights.setdefault((chain,block),height) == height, "Conflicting chain block")
        return chain, height, block

    def event(self, row, snapshot):
        chain, height, block = self.block(row)
        require(chain == snapshot[0] and height <= snapshot[1], "Event outside chain supply snapshot")
        tx = self.account.hex_id(row["txHash"], 64)
        idx = self.cross.uint(row["logIndex"], "logIndex")
        key = chain, block, idx
        require(key not in self.logs and self.transactions.setdefault((chain,tx),block) == block,
                "Duplicate event log or conflicting transaction block")
        self.logs.add(key)
        return height, idx


def supplies(rows, account, anchors, scale):
    tokens = {}
    for row in rows:
        where = anchors.block(row)
        chain = where[0]
        token = account.address(row["token"])
        require(chain not in tokens and row["identity"] == "SYNTHETIC_LQUSD", "Unapproved or duplicate chain token")
        decimals = account.uint(row["decimals"])
        figures = {key: account.uint(row[key]) for key in ("issued", "burned", "outstanding", "circulating", "bridgeLocked")}
        require(figures["issued"] - figures["burned"] == figures["outstanding"]
                and figures["circulating"] + figures["bridgeLocked"] == figures["outstanding"], "Supply reconciliation mismatch")
        amounts = {key: normalize(v, decimals, scale) for key,v in figures.items()}
        tokens[chain] = {"anchor": where, "token": token, "decimals": decimals, "amounts": amounts}
    if not tokens:
        raise KeyError("supply snapshots")
    return tokens


def coin_amount(row, token, account, scale):
    require(account.address(row["token"]) == token["token"]
            and account.uint(row["decimals"]) == token["decimals"], "Token address or precision differs")
    return normalize(account.uint(row["amount"]), token["decimals"], scale)


def redemptions(rows, tokens, account, anchors, scale):
    ids, burn_totals, pending = set(), defaultdict(int), 0
    claims = []
    for row in rows:
        claim = account.hex_id(row["claimId"],64)
        require(claim not in ids, "Duplicate redemption claim")
        ids.add(claim)
        token = tokens[account.uint(row["chainId"])]
        owner = account.address(row["holder"])
        amount = coin_amount(row,token,account,scale)
        require(amount > 0, "Zero redemption")
        phase = row["state"]
        require(phase in ("REQUESTED", "BURNED_UNPAID", "PAID"), "Unrecognized redemption state")
        if phase == "REQUESTED":
            require("burn" not in row and "payment" not in row, "Unburned claim includes burn or payment")
        else:
            burn = row["burn"]
            anchors.event(burn,token["anchor"])
            require(coin_amount(burn,token,account,scale) == amount and account.address(burn["holder"]) == owner,
                    "Redemption burn does not bind to claim")
            burn_totals[token["anchor"][0]] += amount
            if phase == "BURNED_UNPAID":
                require("payment" not in row,"Unpaid claim includes payment")
                pending += amount
            else:
                payment = row["payment"]
                require(account.hex_id(payment["claimId"],64) == claim and account.address(payment["holder"]) == owner
                        and account.uint(payment["claimUnits"]) == amount and payment["source"] == "SYNTHETIC",
                        "Payment record does not bind to claim")
                payment_chain = account.uint(payment["chainId"])
                anchors.event(payment, tokens[payment_chain]["anchor"])
                if payment_chain == burn["chainId"]:
                    require((payment["blockNumber"], payment["logIndex"]) > (burn["blockNumber"], burn["logIndex"]),
                            "Payment precedes recorded burn")
        claims.append({"id":claim,"state":phase,"includedLiability":amount if phase=="BURNED_UNPAID" else 0})
    return pending, burn_totals, claims


def bridge(rows, tokens, account, cross, anchors, scale):
    seen = set()
    locked, burned, minted = defaultdict(int), defaultdict(int), defaultdict(int)
    represented = transit = 0
    for row in rows:
        message = cross.identifier(row["messageId"], 64, "message id")
        require(message not in seen, "Duplicate cross-chain message")
        seen.add(message)
        origin = row["origin"]
        source, destination = account.uint(origin["chainId"]), account.uint(row["destinationChainId"])
        require(source != destination and destination in tokens, "Invalid bridge direction")
        token = tokens[source]
        origin_at = anchors.event(origin, token["anchor"])
        amount = coin_amount(origin,token,account,scale)
        require(account.hex_id(origin["messageId"],64)==message,"Origin message binding differs")
        method, state = row["method"], row["state"]
        require(amount > 0 and method in ("LOCK_MINT","BURN_MINT")
                and state in ("IN_TRANSIT","MINTED","RELEASED")
                and origin["kind"]==("LOCK" if method=="LOCK_MINT" else "BURN"), "Invalid bridge lifecycle")
        if method == "BURN_MINT":
            burned[source] += amount
        elif state != "RELEASED":
            locked[source] += amount
        if state == "IN_TRANSIT":
            require("mint" not in row and "release" not in row, "In-flight transfer contains terminal event")
            if method == "BURN_MINT":
                transit += amount
        elif state == "MINTED":
            require("release" not in row, "Destination mint and source release conflict")
            mint = row["mint"]
            anchors.event(mint,tokens[destination]["anchor"])
            require(mint["kind"]=="MINT" and account.hex_id(mint["messageId"],64)==message
                    and coin_amount(mint,tokens[destination],account,scale)==amount, "Mint binding differs from bridge origin")
            minted[destination] += amount
            if method == "LOCK_MINT":
                represented += amount
        else:
            require(method=="LOCK_MINT" and "mint" not in row, "Release conflicts with bridge disposition")
            release = row["release"]
            require(release["kind"]=="RELEASE" and account.hex_id(release["messageId"],64)==message
                    and anchors.event(release,token["anchor"]) > origin_at
                    and coin_amount(release,token,account,scale)==amount,"Release amount or order differs")
            reference = row["nonExecutionReference"]
            report = cross.report(reference)
            check = report.get("offlineConsistency",{})
            if check.get("status") in ("NOT_RUN","BLOCKED"):
                raise KeyError("synthetic terminal non-execution evidence")
            require(check.get("status")=="PASS" and report.get("lifecycle")=="REFUND_RECORDED"
                    and reference["intent"]["messageId"].lower()==message
                    and reference["sourceDomain"]["chainId"]==source
                    and reference["destinationDomain"]["chainId"]==destination,
                    "Release lacks matching terminal non-execution reference")
            events = {event["kind"]:event for event in reference["events"]}
            for event in events.values():
                observed_chain, height, _ = anchors.block(event["loc"])
                require(height <= tokens[observed_chain]["anchor"][1], "Bridge witness lies after supply snapshot")
            for entry, name in ((origin,"escrow"), (release,"refund")):
                event = events[name]
                loc = event["loc"]
                require(all(str(entry[k]).lower()==str(loc[k]).lower()
                            for k in ("chainId","blockNumber","blockHash","txHash","logIndex"))
                        and account.address(entry["token"])==account.address(event["asset"])
                        and account.uint(entry["amount"])==account.uint(event["amount"])
                        and account.uint(entry["decimals"])==account.uint(event["decimals"]),
                        "Cross-chain release reference does not bind to token event")
    for chain, token in tokens.items():
        require(token["amounts"]["bridgeLocked"] == locked[chain]
                and token["amounts"]["issued"] >= minted[chain], "Bridge inventory or mint accounting disagrees")
    return represented, transit, burned


def wallet(rows, snapshots, tokens, account, anchors, scale):
    refs,_ = account.history(snapshots)
    seen, amounts, output = set(), defaultdict(int), []
    availability = defaultdict(int)
    incomplete = False
    covered = set()
    for row in rows:
        scope = anchors.block(row)
        chain = scope[0]
        covered.add(chain)
        token = tokens[chain]
        require(scope == token["anchor"] and account.address(row["token"]) == token["token"]
                and account.uint(row["decimals"]) == token["decimals"], "Balance snapshot or unit differs")
        revision = account.uint(row["revision"])
        ref = refs[revision]
        require((ref["chainId"],ref["block"],ref["blockHash"])==scope,"Balance account context differs")
        holder, place = account.address(row["holder"]), row["placement"]
        require(place in PLACES, "Unsupported balance placement")
        role = row["role"]
        require(role in ("CONNECTED_WALLET","SMART_ACCOUNT")
                and holder == ref["wallet" if role=="CONNECTED_WALLET" else "account"],
                "Holder and account role differ")
        position = "" if place=="WALLET" else account.hex_id(row["positionId"],64)
        key = chain, token["token"], ("wallet",holder) if place=="WALLET" else ("position",position)
        require(key not in seen, "Duplicate balance or position")
        seen.add(key)
        normalized = None
        if place=="WALLET":
            records, rejected = account.balances([row], refs, ref)
            require(len(records)==1 and not rejected,"Wallet context lacks deployed account")
        status = row["status"]
        require(status in ("KNOWN","UNKNOWN","FAILED"),"Unknown query status")
        if status=="KNOWN":
            normalized=coin_amount(row,token,account,scale)
            amounts[chain]+=normalized
            if place=="WALLET":
                availability[chain]+=normalized
        else:
            require("amount" not in row,"Unverified balance carries an amount")
            incomplete = True
        output.append({"chainId": chain,"holder":holder,"role":role,"placement":place,
                       "status":status,"normalizedAmount":normalized})
    for chain,value in amounts.items():
        require(value<=tokens[chain]["amounts"]["circulating"],"Balances exceed circulating inventory")
    return output, dict(availability), amounts, incomplete or covered!=set(tokens)


def reserves(rows, account, anchors, scale, as_of, complete):
    ids, slots = set(), set()
    inventory, eligible = [], 0
    missing = not rows or complete is not True
    blocked = False
    for row in rows:
        where = anchors.block(row)
        record = account.hex_id(row["inventoryId"],64)
        asset, custody = account.address(row["asset"]), account.address(row["custodianAccount"])
        slot = where[0], asset, custody
        require(record not in ids and slot not in slots,"Duplicate reserve inventory")
        ids.add(record)
        slots.add(slot)
        require(isinstance(row["custodian"],str) and row["custodian"].strip(),"Custodian identity absent")
        require(account.uint(row["observedAt"])<=as_of,"Reserve observed after statement cutoff")
        state, restriction = row["status"], row["restriction"]
        require(state in ("KNOWN","UNKNOWN","FAILED") and restriction in ("FREE","PLEDGED","RESTRICTED"),
                "Invalid reserve observation or restriction")
        class_ = row["class"]
        require(class_ in ("LQC_SECURITY_RESERVE","RESERVE_CANDIDATE"), "Unreviewed reserve classification")
        amount = account.uint(row["amount"]) if state=="KNOWN" else None
        decimals = account.uint(row["decimals"])
        require(decimals<=255 and (state=="KNOWN" or "amount" not in row),"Invalid reserve quantity")
        entry = {"id":record,"chainId":where[0],"blockHash":where[2],"asset":asset,"status":state,
                 "restriction":restriction,"class":class_,"amount":amount,"decimals":decimals,
                 "custodian":row["custodian"],"custodianAccount":custody,"observedAt":row["observedAt"]}
        inventory.append(entry)
        if class_=="LQC_SECURITY_RESERVE" or restriction!="FREE":
            entry["eligibility"]="EXCLUDED"
        elif state!="KNOWN":
            missing=True
            entry["eligibility"]="NOT_RUN"
        elif row.get("valuationBasis")!=UNIT or row.get("syntheticEligibility") is not True:
            blocked=True
            entry["eligibility"]="BLOCKED"
        else:
            # Explicitly denominated synthetic USD units. No market conversion or asset pricing.
            eligible+=normalize(amount,decimals,scale)
            entry["eligibility"]="SYNTHETIC_UNIT_ONLY"
    return inventory, eligible, missing, blocked


def review(data, loaded):
    account,cross=loaded
    out = {"status":"NOT_RUN","operations":"BLOCKED","actualBacking":"BLOCKED",
           "reserveCustodyProof":"NOT_RUN","canonicalFinality":"NOT_RUN","marketPriceConversion":"BLOCKED"}
    try:
        if data["source"]!="SYNTHETIC":
            return {**out,"status":"BLOCKED","reason":"Only explicit synthetic evidence supported"}
        require(data["baseline"]==BASE,"Baseline mismatch")
        scale = account.uint(data["normalizedDecimals"])
        require(scale<=255,"Invalid normalization precision")
        unit = data["valuationUnit"]
        require(unit==UNIT,"Unapproved valuation unit")
        anchors = Anchors(account,cross)
        tokens = supplies(data["supplies"],account,anchors,scale)
        pending, redemption_burns, claims = redemptions(data["redemptions"],tokens,account,anchors,scale)
        represented, transit, bridge_burns = bridge(data["bridges"],tokens,account,cross,anchors,scale)
        for chain, token in tokens.items():
            require(redemption_burns[chain]+bridge_burns[chain]<=token["amounts"]["burned"],
                    "Attributed burns exceed reported supply burns")
        outstanding = sum(token["amounts"]["outstanding"] for token in tokens.values())
        liability = outstanding - represented + transit + pending
        require(liability>=0,"Negative consolidated liability")
        require(account.uint(data["claimedLiability"])==liability,"Supply and claim liability totals disagree")
        balances, availability, amounts, partial = wallet(data["balances"],data["accountSnapshots"],tokens,account,anchors,scale)
        as_of = account.uint(data["asOf"])
        require(all(account.uint(row["timestamp"]) <= as_of for row in data["accountSnapshots"]),
                "Account snapshot after statement cutoff")
        inventory, eligible, missing, blocked = reserves(
            data["reserves"],account,anchors,scale,as_of,data["reservePopulationComplete"])
        out.update(normalizedDecimals=scale,valuationUnit=unit,balances=balances,confirmedAvailableByChain=availability,
                   unifiedView={"status":"NOT_RUN" if partial or not balances else "PASS",
                                "confirmedObservedSubtotal":sum(amounts.values()),"spendableAcrossChains":False},
                   claims=claims,inventory=inventory,liability={"chainOutstanding":outstanding,
                       "lockedAlreadyRepresented":represented,"burnedInTransit":transit,"burnedUnpaid":pending,"total":liability})
        if missing:
            out.update(status="NOT_RUN", reason="Reserve evidence incomplete")
        elif blocked:
            out.update(status="BLOCKED", reason="Reserve eligibility or common valuation unavailable")
        elif eligible<liability:
            out.update(status="FAIL",reason="Synthetic reserve shortfall",
                       reserveComparison={"eligible":eligible,"shortfall":liability-eligible})
        else:
            out.update(status="NOT_RUN" if partial or not balances else "PASS",scope="SYNTHETIC_ONLY",
                       reserveComparison={"eligible":eligible,"shortfall":0})
    except KeyError as error:
        out.update(status="NOT_RUN", reason=f"Evidence missing: {error}")
    except (ValueError,TypeError,AttributeError) as error:
        out.update(status="FAIL",reason=str(error))
    return out


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo",required=True,type=Path)
    parser.add_argument("fixture",type=Path)
    args=parser.parse_args()
    try:
        loaded=load(args.repo)
        result=review(json.loads(args.fixture.read_bytes(),object_pairs_hook=loaded[0].unique_object),loaded)
    except FileNotFoundError as error:
        result={"status":"NOT_RUN","operations":"BLOCKED","reason":str(error)}
    except (OSError,ValueError) as error:
        result={"status":"FAIL","operations":"BLOCKED","reason":str(error)}
    print(json.dumps(result,indent=2))
    return CODES[result["status"]]


if __name__=="__main__":
    raise SystemExit(main())
