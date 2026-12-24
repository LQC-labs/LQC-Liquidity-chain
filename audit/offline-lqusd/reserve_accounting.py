#!/usr/bin/env python3
"""Independently replay synthetic LQUSD reserve and liability journals."""
import argparse
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASE = "51068a1dfde447f8d4a3cdc831c032a54e90997e"
UNIT = "SYNTHETIC_USD_UNIT"
CODES = {"PASS": 0, "FAIL": 1, "NOT_RUN": 2, "BLOCKED": 3}


class Unapproved(ValueError):
    pass


def require(ok, message):
    if not ok:
        raise ValueError(message)


def uint(value):
    require(type(value) is int and 0 <= value < 2**256, "Expected uint256 integer")
    return value


def label(value):
    require(isinstance(value, str) and bool(value.strip()) and value==value.strip(), "Invalid identifier")
    return value


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "Duplicate JSON field")
        result[key] = value
    return result


def check_bytes(path, expected):
    raw = path.read_bytes()
    require(sha256(raw).hexdigest() == expected, f"Upstream SHA-256 mismatch: {path.name}")
    return raw


def verify(repo):
    for line in (HERE / "upstream.sha256").read_text().splitlines():
        checksum,name = line.split("  ",1)
        check_bytes(repo / name,checksum)


def scaled(value, decimals, scale):
    require(uint(decimals)<=scale,"Precision exceeds normalized scale")
    return uint(value)*10**(scale-decimals)


def balance(row):
    status = row["status"]
    require(status in ("KNOWN","UNKNOWN","FAILED"),"Unknown balance status")
    if status != "KNOWN":
        require("amount" not in row,"Unverified balance carries an amount")
        raise KeyError("known balance")
    return uint(row["amount"])


def custody(rows, opening, cutoff, freshness):
    result, slots, rights, sources = {},set(),set(),set()
    for row in rows:
        key = label(row["id"])
        label(row["custodian"])
        slot = label(row["asset"]),label(row["account"])
        right = label(row["propertyRightId"])
        evidence = label(row["evidenceId"])
        require(key not in result and slot not in slots and right not in rights and evidence not in sources,
                "Duplicate reserve asset, ownership right or report row")
        require(row["asOf"] == opening, "Reserve opening cutoff differs")
        seen = uint(row["observedAt"])
        require(seen <= opening and opening-seen <= freshness,"Stale opening reserve evidence")
        category = row["category"]
        require(category in ("LQC_SECURITY","RESERVE_CANDIDATE"),"Invalid reserve category")
        restriction = row["restriction"]
        require(restriction in ("FREE","PLEDGED","RESTRICTED","DUPLICATE_RIGHT"),"Invalid reservation restriction")
        result[key] = dict(row, amount=balance(row))
        slots.add(slot)
        rights.add(right)
        sources.add(evidence)
    require(opening <= cutoff,"Invalid accounting window")
    return result


class Ledger:
    def __init__(self, data):
        self.scale = uint(data["scale"])
        require(self.scale<=255 and data["unit"]==UNIT,"Unapproved normalization unit")
        self.opening,self.cutoff = uint(data["openingAt"]),uint(data["asOf"])
        self.freshness = uint(data["maxEvidenceAge"])
        require(self.freshness>0 and self.opening<=self.cutoff,"Invalid accounting window")
        self.custody = custody(data["openingReserves"],self.opening,self.cutoff,self.freshness)
        self.supply = {}
        self.tokens = {}
        for row in data["openingSupply"]:
            chain = uint(row["chainId"])
            require(chain>0 and chain not in self.tokens and row["identity"]=="SYNTHETIC_LQUSD"
                    and row["asOf"]==self.opening,"Invalid supply profile or cutoff")
            self.tokens[chain] = label(row["token"]),uint(row["decimals"])
            self.supply[chain] = scaled(balance(row),row["decimals"],self.scale)
        if not self.tokens:
            raise KeyError("opening supply scope")
        self.deposits, self.claims, self.bridges = {},{},{}
        self.clock = self.opening
        self.references = {row["evidenceId"] for row in self.custody.values()}
        self.events = set()
        for row in data["openingClaims"]:
            require(row["state"] in ("REQUESTED","BURNED_UNPAID"),"Invalid opening claim state")
            key = label(row["claimId"])
            chain,amount = self.quantity(row)
            remaining = uint(row["remainingNormalized"])
            require(key not in self.claims and 0<remaining<=amount
                    and (row["state"]!="REQUESTED" or remaining==amount),"Invalid opening claim")
            self.proof(row,"evidenceId")
            self.claims[key] = {"chainId":chain,"amount":amount,"remaining":remaining,
                                "holder":label(row["holder"]),"burned":row["state"]=="BURNED_UNPAID"}
        for row in data["openingBridges"]:
            key = label(row["messageId"])
            source, amount = self.quantity(row)
            destination = uint(row["destination"])
            method, state = row["method"], row["state"]
            require(key not in self.bridges and destination in self.tokens and destination!=source
                    and method in ("LOCK","BURN") and (state=="IN_TRANSIT" or (method=="LOCK" and state=="MINTED")),
                    "Invalid opening bridge inventory")
            self.proof(row,"evidenceId")
            self.bridges[key] = {"source":source,"destination":destination,
                                 "amount":amount,"method":method,"state":state}
        self.check_inventory()

    def proof(self,row,field):
        key=label(row[field])
        require(key not in self.references,"Duplicate evidence reference")
        self.references.add(key)

    def quantity(self,row):
        chain=uint(row["chainId"])
        token,decimals=self.tokens[chain]
        require(label(row["token"])==token and uint(row["decimals"])==decimals,"Incorrect chain token or unit")
        amount=scaled(row["amount"],decimals,self.scale)
        require(amount>0,"Zero movement")
        return chain,amount

    def eligible(self, key):
        row=self.custody[key]
        if row["category"]=="LQC_SECURITY" or row["restriction"]!="FREE":
            return False
        if (row.get("syntheticEligibility") is not True or row.get("ownershipEvidence")!="SYNTHETIC_CONFIRMED"
                or row.get("redemptionRightEvidence")!="SYNTHETIC_CONFIRMED"):
            raise Unapproved("Reserve eligibility, ownership or redemption rights unavailable")
        if row.get("valuationUnit")!=UNIT or row.get("valuationAsOf") != self.cutoff:
            raise Unapproved("Reserve valuation unit or cutoff unapproved")
        return True

    def value(self,key,amount):
        return scaled(amount,self.custody[key]["decimals"],self.scale)

    def eligible_total(self):
        return sum(self.value(key,row["amount"]) for key,row in self.custody.items() if self.eligible(key))

    def liability(self):
        represented=sum(b["amount"] for b in self.bridges.values() if b["method"]=="LOCK" and b["state"]=="MINTED")
        transit=sum(b["amount"] for b in self.bridges.values() if b["method"]=="BURN" and b["state"]=="IN_TRANSIT")
        unpaid=sum(c["remaining"] for c in self.claims.values() if c["burned"])
        issued=sum(self.supply.values())
        return {"outstanding":issued,"representedLocks":represented,"burnedInTransit":transit,
                "burnedUnpaid":unpaid,"total":issued-represented+transit+unpaid}

    def check_inventory(self):
        locked=defaultdict(int)
        for item in self.bridges.values():
            if item["method"]=="LOCK" and item["state"] in ("IN_TRANSIT","MINTED"):
                locked[item["source"]]+=item["amount"]
        require(all(self.supply[chain]>=amount for chain,amount in locked.items()) and self.liability()["total"]>=0,
                "Bridge locked inventory exceeds circulating token capacity")

    def reserve_move(self,row,deposit):
        key=label(row["reserveId"])
        item=self.custody[key]
        require(item["category"]=="RESERVE_CANDIDATE" and label(row["asset"])==item["asset"]
                and label(row["account"])==item["account"] and uint(row["decimals"])==item["decimals"],
                "Reserve movement is outside LQUSD custody")
        self.proof(row,"confirmationId")
        amount=uint(row["amount"])
        require(amount>0,"Zero reserve movement")
        if deposit:
            item["amount"]+=amount
            self.deposits[row["eventId"]]=(key,self.value(key,amount))
        else:
            require(item["amount"]>=amount,"Withdrawal exceeds reserve balance")
            item["amount"]-=amount
            # Funds are fungible within custody. A withdrawal invalidates unused issuance credits.
            for deposit_id,(account,_) in list(self.deposits.items()):
                if account==key:
                    del self.deposits[deposit_id]
        return key,amount

    def issue(self,row):
        chain,amount=self.quantity(row)
        deposit = label(row["depositEventId"])
        require(deposit in self.deposits,"Issuance has no unwithdrawn confirmed deposit")
        key, credit=self.deposits[deposit]
        require(self.eligible(key) and credit>=amount,"Confirmed eligible deposit is insufficient for issuance")
        require(self.eligible_total()>=self.liability()["total"]+amount,"Synthetic backing insufficient for new issuance")
        self.proof(row,"confirmationId")
        self.deposits[deposit]=(key,credit-amount)
        self.supply[chain]+=amount

    def redemption(self, row, kind):
        key = label(row["claimId"])
        if kind=="CLAIM":
            chain,amount=self.quantity(row)
            require(key not in self.claims,"Duplicate redemption claim")
            self.claims[key]={"chainId":chain,"amount":amount,"remaining":amount,
                              "holder":label(row["holder"]),"burned":False}
            return
        claim=self.claims[key]
        require(label(row["holder"])==claim["holder"],"Redemption holder mismatch")
        if kind=="REDEMPTION_BURN":
            chain,amount=self.quantity(row)
            require(not claim["burned"] and chain==claim["chainId"] and amount==claim["amount"]
                    and amount<=self.supply[chain],"Duplicate or inconsistent redemption burn")
            self.proof(row,"confirmationId")
            self.supply[chain]-=amount
            claim["burned"]=True
        else:
            require(claim["burned"] and claim["remaining"]>0,"Payment before burn or duplicate final payment")
            require(self.eligible(label(row["reserveId"])),"Redemption payment lacks eligible reserve")
            account,amount=self.reserve_move(row,False)
            amount=self.value(account,amount)
            require(amount<=claim["remaining"],"Payment exceeds outstanding claim")
            claim["remaining"]-=amount

    def bridge(self,row,kind):
        key=label(row["messageId"])
        chain,amount=self.quantity(row)
        if kind in ("BRIDGE_LOCK","BRIDGE_BURN"):
            dest=uint(row["destination"])
            require(key not in self.bridges and chain!=dest and dest in self.tokens and self.supply[chain]>=amount,
                    "Duplicate bridge or invalid source inventory")
            method="LOCK" if kind=="BRIDGE_LOCK" else "BURN"
            self.bridges[key]={"source":chain,"destination":dest,"amount":amount,
                               "method":method,"state":"IN_TRANSIT"}
            if method=="BURN":
                self.supply[chain]-=amount
        else:
            record=self.bridges[key]
            require(record["state"]=="IN_TRANSIT" and amount==record["amount"],"Duplicate or mismatched bridge terminal")
            if kind=="BRIDGE_MINT":
                require(chain==record["destination"],"Wrong bridge mint chain")
                record["state"]="MINTED"
                self.supply[chain]+=amount
            else:
                require(chain==record["source"] and record["method"]=="LOCK","Wrong release origin or bridge method")
                terminal=row["destinationNonExecution"]
                require(label(terminal["messageId"])==key and uint(terminal["chainId"])==record["destination"]
                        and terminal["disposition"]=="SYNTHETIC_NO_DESTINATION_MINT"
                        and uint(terminal["observedAt"])<=uint(row["at"]),
                        "Refund or release has conflicting terminal evidence")
                self.proof(terminal,"id")
                record["state"]="RELEASED"
        self.proof(row,"confirmationId")

    def apply(self,row):
        ident=label(row["eventId"])
        at=uint(row["at"])
        require(ident not in self.events and self.clock<=at<=self.cutoff,"Duplicate event or invalid chronology")
        self.events.add(ident)
        self.clock=at
        kind=row["kind"]
        if kind=="DEPOSIT":
            self.reserve_move(row,True)
        elif kind=="WITHDRAW":
            self.reserve_move(row,False)
        elif kind=="ISSUE":
            self.issue(row)
        elif kind=="SUPPLY_BURN":
            chain,amount=self.quantity(row)
            require(self.supply[chain]>=amount,"Burn exceeds outstanding supply")
            self.proof(row,"confirmationId")
            self.supply[chain]-=amount
        elif kind in ("CLAIM","REDEMPTION_BURN","PAY"):
            self.redemption(row,kind)
        elif kind in ("BRIDGE_LOCK","BRIDGE_BURN","BRIDGE_MINT","BRIDGE_RELEASE","BRIDGE_REFUND"):
            self.bridge(row,kind)
        else:
            raise ValueError("Unsupported journal event")
        self.check_inventory()

    def statement(self, closing):
        require(closing["asOf"]==self.cutoff,"Closing cutoff differs")
        observations={}
        for row in closing["reserves"]:
            ident=label(row["id"])
            opening=self.custody[ident]
            require(ident not in observations and all(row[k]==opening[k] for k in ("asset","custodian","account","decimals")),
                    "Duplicate or conflicting closing reserve record")
            self.proof(row,"evidenceId")
            seen=uint(row["observedAt"])
            require(row["asOf"]==self.cutoff and seen<=self.cutoff and self.cutoff-seen<=self.freshness,
                    "Stale or mismatched closing reserve evidence")
            require(seen>=self.clock,"Reserve observation precedes journal cutoff event")
            observations[ident]=balance(row)
        if observations.keys()!=self.custody.keys():
            raise KeyError("closing reserve scope")
        require(all(observations[k]==v["amount"] for k,v in self.custody.items()),"Reserve closing balance differs")
        observed_supply={}
        for row in closing["supplies"]:
            chain=uint(row["chainId"])
            identity,decimals=self.tokens[chain]
            require(chain not in observed_supply and row["asOf"]==self.cutoff and row["token"]==identity
                    and row["decimals"]==decimals,"Closing supply scope or cutoff differs")
            observed_supply[chain]=scaled(balance(row),decimals,self.scale)
        if observed_supply.keys()!=self.supply.keys():
            raise KeyError("closing supply scope")
        require(observed_supply==self.supply,"Closing supply differs from independent replay")
        liability = self.liability()
        require(uint(closing["claimedLiability"])==liability["total"],"Closing liability differs")
        require({key:uint(value) for key,value in closing["claimRemaining"].items()}
                =={key:row["remaining"] for key,row in self.claims.items()},
                "Closing redemption schedule differs")
        require(closing["bridgeStates"]=={key:row["state"] for key,row in self.bridges.items()},
                "Closing bridge schedule differs")
        if closing["reservePopulationComplete"] is not True:
            raise KeyError("complete closing reserve scope")
        assets=self.eligible_total()
        return {"eligibleSyntheticReserve":assets,"liability":liability,"shortfall":max(liability["total"]-assets,0),
                "remainingClaims":{key:row["remaining"] for key,row in self.claims.items()},
                "bridgeStates":{key:row["state"] for key,row in self.bridges.items()},
                "unit":UNIT,"normalizedDecimals":self.scale}


def review(data):
    out={"status":"NOT_RUN","operations":"BLOCKED","actualBacking":"BLOCKED","actualReserveProof":"NOT_RUN",
         "finality":"NOT_RUN","marketConversion":"BLOCKED","newIssuance":"BLOCKED","depegging":"NOT_RUN"}
    try:
        if data["source"]!="SYNTHETIC":
            return {**out,"status":"BLOCKED","reason":"Only synthetic accounting records supported"}
        require(data["baseline"]==BASE,"Baseline mismatch")
        ledger=Ledger(data)
        for row in data["journal"]:
            ledger.apply(row)
        statement=ledger.statement(data["closing"])
        out["statement"]=statement
        market=data.get("syntheticMarketObservation")
        if market is not None:
            require(market["unit"]==UNIT and market["asOf"]==ledger.cutoff,"Market observation scope differs")
            price,target,tolerance=(uint(market[k]) for k in ("price","target","tolerance"))
            require(price>0 and target>0,"Invalid synthetic peg parameters")
            out["depegging"]="SYNTHETIC_DEPEG" if abs(price-target)>tolerance else "SYNTHETIC_WITHIN_BAND"
        if statement["shortfall"]:
            out.update(status="FAIL",reason="Synthetic reserve shortfall")
        else:
            out.update(status="PASS",scope="SYNTHETIC_INDEPENDENT_REPLAY")
    except KeyError as error:
        out.update(status="NOT_RUN",reason=f"Evidence missing: {error}")
    except Unapproved as error:
        out.update(status="BLOCKED",reason=str(error))
    except (ValueError,TypeError,AttributeError) as error:
        out.update(status="FAIL",reason=str(error))
    return out


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo",required=True,type=Path)
    parser.add_argument("fixture",type=Path)
    args=parser.parse_args()
    try:
        verify(args.repo)
        result=review(json.loads(args.fixture.read_bytes(),object_pairs_hook=unique))
    except FileNotFoundError as error:
        result={"status":"NOT_RUN","reason":str(error),"operations":"BLOCKED"}
    except (OSError,ValueError) as error:
        result={"status":"FAIL","reason":str(error),"operations":"BLOCKED"}
    print(json.dumps(result,indent=2))
    return CODES[result["status"]]


if __name__=="__main__":
    raise SystemExit(main())
