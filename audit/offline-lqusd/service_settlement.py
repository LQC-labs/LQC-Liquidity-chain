#!/usr/bin/env python3
"""Compare synthetic financial-service settlement evidence and a closing journal."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path

import reserve_accounting
import re

BASE = "51068a1dfde447f8d4a3cdc831c032a54e90997e"
CODES = {"PASS": 0, "FAIL": 1, "NOT_RUN": 2, "BLOCKED": 3}
MAX = 2**256 - 1


class ApprovalMissing(ValueError):
    pass


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def number(value, signed=False):
    need(type(value) is int and (-MAX if signed else 0) <= value <= MAX, "Expected exact integer quantity")
    return value


def name(value):
    need(isinstance(value,str) and re.fullmatch(r"[A-Z0-9][A-Z0-9_.:-]{0,79}",value), "Invalid synthetic reference")
    return value


def hex_id(value, size):
    need(isinstance(value,str) and re.fullmatch(r"0x[0-9a-fA-F]{%d}" % (size*2),value)
         and int(value,16)!=0,"Invalid address or hash")
    return value.lower()


def unique(pairs):
    result={}
    for key,value in pairs:
        need(key not in result,"Duplicate JSON field")
        result[key]=value
    return result


def checksum(payload):
    return sha256(json.dumps(payload,sort_keys=True,separators=(",",":"),ensure_ascii=True).encode()).hexdigest()


class Journal:
    def __init__(self,data):
        self.from_at,self.as_of=number(data["fromAt"]),number(data["asOf"])
        need(self.from_at<self.as_of,"Invalid accounting window")
        self.assets={}
        for row in data["assets"]:
            asset=name(row["id"])
            chain,decimals=number(row["chainId"]),number(row["decimals"])
            contract=hex_id(row["contract"],20)
            need(asset not in self.assets and chain>0 and decimals<=255
                 and not any((chain,contract)==(value[0],value[1]) for value in self.assets.values()),
                 "Duplicate or malformed asset profile")
            if row["scope"]!="SYNTHETIC_CANDIDATE":
                raise ApprovalMissing("Asset scope lacks synthetic approval")
            self.assets[asset]=(chain,contract,decimals)
        if not self.assets:
            raise KeyError("asset profiles")
        self.amounts=self.statement(data["opening"])
        self.ids,self.obligations,self.movements,self.slots=set(),set(),set(),set()
        self.blocks,self.heights,self.transactions={},{},{}
        self.gasless={}
        self.carry=self.read_carry(data["priorClosing"])
        self.obligations.update(self.carry)
        self.settlement_refs=set()
        self.launches={}
        self.counts=Counter()

    def unit(self,row):
        asset=name(row["asset"])
        chain,token,decimals=self.assets[asset]
        need((number(row["chainId"]),hex_id(row["token"],20),number(row["decimals"]))==(chain,token,decimals),
             "Posting or balance unit disagrees with asset profile")
        return asset

    def statement(self,rows):
        out={}
        for row in rows:
            key=(name(row["account"]),self.unit(row))
            need(key not in out,"Duplicate account balance")
            out[key]=number(row["amount"])
        return out

    def read_carry(self,previous):
        need(number(previous["asOf"])==self.from_at,"Previous closing cutoff mismatch")
        need(checksum(previous["items"])==previous["itemsSha256"],"Previous closing carry checksum mismatch")
        carried={}
        for row in previous["items"]:
            obligation=name(row["obligationId"])
            need(obligation not in carried and row["state"]=="IN_TRANSIT" and number(row["amount"])>0,
                 "Duplicate or invalid opening Cross-chain carry")
            source,destination=name(row["sourceAsset"]),name(row["destinationAsset"])
            need(self.assets[source][0]!=self.assets[destination][0],"Carry assets use the same chain")
            name(row["messageId"])
            need(all(x["messageId"]!=row["messageId"] for x in carried.values()),"Duplicate carried message")
            carried[obligation]=dict(row)
        return carried

    def consume(self,category,reference):
        key=category,reference
        need(key not in self.settlement_refs,"Duplicate settlement reference")
        self.settlement_refs.add(key)

    def anchor(self,row,asset):
        chain=number(row["chainId"])
        height=number(row["blockNumber"])
        block=hex_id(row["blockHash"],32)
        tx=hex_id(row["txHash"],32)
        log=number(row["logIndex"])
        leg=number(row["legIndex"])
        slot=(chain,block,log,leg)
        move=(chain,name(row["movementId"]))
        need(chain==self.assets[asset][0] and slot not in self.slots and move not in self.movements
             and self.blocks.setdefault((chain,height),block)==block
             and self.heights.setdefault((chain,block),height)==height
             and self.transactions.setdefault((chain,tx),block)==block,"Duplicate or conflicting movement evidence")
        self.slots.add(slot)
        self.movements.add(move)

    def apply(self,row):
        event=name(row["id"])
        service=name(row["service"])
        obligation=name(row["obligationId"])
        need(event not in self.ids and self.from_at<number(row["at"])<=self.as_of,
             "Duplicate record or settlement outside window")
        self.ids.add(event)
        handler=HANDLERS.get(service)
        need(handler is not None,"Unsupported service")
        if service not in ("GASLESS","CROSS_CHAIN","LAUNCHPAD"):
            need(obligation not in self.obligations,"Duplicate economic obligation across services")
            self.obligations.add(obligation)
        expected=handler(self,row)
        seen=[]
        for posting in row["postings"]:
            asset=self.unit(posting)
            payer,receiver=name(posting["from"]),name(posting["to"])
            amount=number(posting["amount"])
            need(payer!=receiver and amount>0,"Invalid transfer")
            self.anchor(posting,asset)
            seen.append((asset,payer,receiver,amount))
        need(Counter(seen)==Counter(expected),"Posted movements differ from service calculation")
        for asset,payer,receiver,amount in seen:
            debit,credit=(payer,asset),(receiver,asset)
            if debit not in self.amounts or credit not in self.amounts:
                raise KeyError("opening balance for posting account")
            need(self.amounts[debit]>=amount,"Posting overdraws supplied balance")
            self.amounts[debit]-=amount
            self.amounts[credit]=number(self.amounts[credit]+amount)
        self.counts[service]+=1


def parties(row):
    return name(row["user"]),name(row["counterparty"]),name(row["feeAccount"])


def trade(journal,row):
    user,venue,fee_account=parties(row)
    asset_in,asset_out=name(row["assetIn"]),name(row["assetOut"])
    need(asset_in!=asset_out and journal.assets[asset_in][0]==journal.assets[asset_out][0],
         "Trade assets must be distinct and share a chain")
    paid,received,fee=(number(row[key]) for key in ("principal","received","fee"))
    need(paid>0 and received>0 and received>=number(row["minimumReceived"]), "Invalid trade amounts")
    need(number(row["totalDebit"])==paid+fee,"Trade debit does not reconcile")
    return [(asset_in,user,venue,paid),(asset_out,venue,user,received)] + (
        [(asset_in,user,fee_account,fee)] if fee else [])


def futures(journal,row):
    user,vault,_=parties(row)
    asset=name(row["asset"])
    opening,released,closing=(number(row[key]) for key in ("marginOpening","marginReleased","marginClosing"))
    realized=number(row["realizedPnl"],signed=True)
    funding=number(row["funding"],signed=True)
    need(opening-released==closing and number(row["netToUser"],signed=True)==released+realized+funding,
         "Futures margin, realized PnL or funding differs")
    # Distinct ledger accounts preserve the PnL and funding evidence.
    pnl,fund=name(row["pnlAccount"]),name(row["fundingAccount"])
    need(len({user,vault,pnl,fund})==4,"Futures accounting roles overlap")
    return [(asset,source if value>=0 else user,user if value>=0 else source,abs(value))
            for source,value in ((vault,released),(pnl,realized),(fund,funding)) if value]


def lending(journal,row):
    user,pool,_=parties(row)
    principal,interest,paid_principal,paid_interest,opening,closing,released=(
        number(row[key]) for key in ("principalOpening","interestDue","principalPaid","interestPaid",
                                     "collateralOpening","collateralClosing","collateralReleased"))
    debt,collateral=name(row["debtAsset"]),name(row["collateralAsset"])
    need(journal.assets[debt][0]==journal.assets[collateral][0]
         and paid_principal<=principal and paid_interest<=interest and opening-released==closing
         and principal-paid_principal==number(row["principalClosing"])
         and interest-paid_interest==number(row["interestClosing"]),"Lending principal, interest or collateral differs")
    need(not released or (principal==paid_principal and interest==paid_interest),
         "Collateral release requires cleared debt in this synthetic profile")
    interest_account,collateral_account=name(row["interestAccount"]),name(row["collateralAccount"])
    need(len({user,pool,interest_account,collateral_account})==4,"Lending accounting roles overlap")
    return [entry for entry in ((debt,user,pool,paid_principal),(debt,user,interest_account,paid_interest),
                                (collateral,collateral_account,user,released)) if entry[3]]


def intent(journal,row):
    for key in ("intentDigest","quoteHash","receiptHash","settlementId"):
        hex_id(row[key],32)
    need(name(row["selectedSolver"])==name(row["executingSolver"])
         and row["intentDigest"].lower()==hex_id(row["assignedDigest"],32)
         and row["quoteHash"].lower()==hex_id(row["assignedQuote"],32)
         and row["receiptHash"].lower()==hex_id(row["settledReceipt"],32),
         "Intent execution or settlement linkage differs")
    for key in ("intentDigest","receiptHash","settlementId"):
        journal.consume(key,hex_id(row[key],32))
    return trade(journal,row)


def gasless(journal,row):
    key=name(row["obligationId"])
    mode=row["state"]
    asset,user,sponsor,receiver=(name(row[key]) for key in ("asset","user","sponsor","feeAccount"))
    need(len({user,sponsor,receiver})==3,"Gasless accounting roles overlap")
    maximum=number(row["reserved"])
    scope=asset,user,sponsor,receiver,maximum
    if mode=="RESERVED":
        need(key not in journal.gasless and key not in journal.obligations and maximum>0,"Duplicate Gasless reservation")
        journal.obligations.add(key)
        journal.gasless[key]=(scope,"RESERVED")
        return []
    need(mode=="SETTLED" and journal.gasless.get(key)==(scope,"RESERVED"),"Missing or mismatched Gasless reservation")
    actual,subsidy,direct=(number(row[key]) for key in ("actual","sponsorPaid","userPaid"))
    need(actual==subsidy+direct and actual<=maximum and number(row["released"])==maximum-actual,
         "Gasless allocation or reservation release differs")
    if direct and row.get("separateUserConsent") is not True:
        raise ApprovalMissing("Separate Gasless direct-cost consent missing")
    journal.consume("sponsoredExpense",name(row["expenseId"]))
    journal.gasless[key]=(scope,"SETTLED")
    return [entry for entry in ((asset,sponsor,receiver,subsidy),(asset,user,receiver,direct)) if entry[3]]


def cross_chain(journal,row):
    key=name(row["obligationId"])
    item=journal.carry[key]
    state=row["state"]
    need(item["state"]=="IN_TRANSIT" and row["messageId"]==item["messageId"]
         and number(row["amount"])==item["amount"],"Repeated or conflicting Cross-chain disposition")
    need(state in ("IN_TRANSIT","DESTINATION_RECORDED","SOURCE_REFUNDED"),"Invalid Cross-chain state")
    proof=row.get("destinationEvidence")
    if state!="IN_TRANSIT":
        if proof is None:
            raise KeyError("Cross-chain terminal evidence")
        needed="SYNTHETIC_EXECUTED" if state=="DESTINATION_RECORDED" else "SYNTHETIC_NO_EXECUTION"
        need(proof["messageId"]==item["messageId"] and number(proof["chainId"])==journal.assets[item["destinationAsset"]][0]
             and proof["state"]==needed and number(proof["at"])<=number(row["at"]),
             "Cross-chain terminal evidence differs")
        hex_id(proof["blockHash"],32)
        item["state"]=state
    # This view stores unresolved obligations and terminals, never an asset transfer.
    return []


def launchpad(journal,row):
    user,escrow,_=parties(row)
    key=name(row["obligationId"])
    asset=name(row["asset"])
    amount=number(row["amount"])
    need(amount>0,"Zero Launchpad movement")
    if row["state"]=="PARTICIPATION":
        need(key not in journal.obligations,"Duplicate Launchpad participation")
        journal.obligations.add(key)
        journal.launches[key]=(asset,user,escrow,amount)
        return [(asset,user,escrow,amount)]
    need(row["state"]=="REFUND","Invalid Launchpad state")
    record=journal.launches.get(key)
    need(record is not None and record[:3]==(asset,user,escrow) and 0<amount<=record[3],"Refund exceeds unsettled participation")
    if row.get("refundEvidence")!="SYNTHETIC_CONFIRMED":
        raise ApprovalMissing("Launchpad refund authorization unavailable")
    journal.consume("refund",name(row["refundId"]))
    journal.launches[key]=(asset,user,escrow,record[3]-amount)
    return [(asset,escrow,user,amount)]


def creator_space(journal,row):
    if row["kind"]=="COLLABORATION":
        need("amount" not in row and not row["postings"],"Nonfinancial collaboration cannot create payment")
        return []
    need(row["kind"]=="PAYOUT","Invalid collaboration classification")
    if row.get("payoutEvidence")!="SYNTHETIC_APPROVED":
        raise ApprovalMissing("Creator or Space payout authorization unavailable")
    journal.consume("payout",name(row["payoutId"]))
    user,payer,_=parties(row)
    amount=number(row["amount"])
    need(amount>0,"Zero payout")
    return [(name(row["asset"]),payer,user,amount)]


HANDLERS={"SPOT":trade,"FUTURES":futures,"LENDING":lending,"INTENT":intent,"GASLESS":gasless,
          "CROSS_CHAIN":cross_chain,"LAUNCHPAD":launchpad,"CREATOR":creator_space,"SPACE":creator_space}


def review(data):
    result={"status":"NOT_RUN","operations":"BLOCKED","actualBacking":"BLOCKED",
            "actualReserveProof":"NOT_RUN","finality":"NOT_RUN","actualSignature":"NOT_RUN",
            "priceConversion":"BLOCKED"}
    try:
        if data["source"]!="SYNTHETIC":
            return {**result,"status":"BLOCKED","reason":"Only synthetic evidence is supported"}
        need(data["baseline"]==BASE,"Baseline mismatch")
        journal=Journal(data)
        clock=journal.from_at
        if not data["records"]:
            raise KeyError("service records")
        for row in data["records"]:
            at=number(row["at"])
            need(at>=clock,"Journal time runs backward")
            clock=at
            journal.apply(row)
        closing=data["closing"]
        need(number(closing["asOf"])==journal.as_of,"Closing cutoff differs")
        need(journal.statement(closing["balances"])==journal.amounts,"Closing balances differ from postings")
        carry={key:item["state"] for key,item in journal.carry.items()}
        need(closing["crossChainStates"]==carry,"Cross-chain closing carry differs")
        outstanding={}
        for item in journal.carry.values():
            if item["state"]=="IN_TRANSIT":
                asset=item["sourceAsset"]
                outstanding[asset]=number(outstanding.get(asset,0)+item["amount"])
        need({name(k):number(v) for k,v in closing["crossChainOutstanding"].items()}==outstanding,
             "Cross-chain carried amount differs")
        result.update(status="PASS",scope="SYNTHETIC_ONLY",serviceRecords=dict(journal.counts),
                      crossChainStates=carry,crossChainOutstanding=outstanding,gaslessStates={k:v[1] for k,v in journal.gasless.items()},
                      transfers=len(journal.movements))
    except ApprovalMissing as error:
        result.update(status="BLOCKED",reason=str(error))
    except KeyError as error:
        result.update(status="NOT_RUN",reason=f"Evidence missing: {error}")
    except (ValueError,TypeError,AttributeError) as error:
        result.update(status="FAIL",reason=str(error))
    return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo",required=True,type=Path)
    parser.add_argument("fixture",type=Path)
    args=parser.parse_args()
    try:
        reserve_accounting.verify(args.repo)
        output=review(json.loads(args.fixture.read_bytes(),object_pairs_hook=unique))
    except FileNotFoundError as error:
        output={"status":"NOT_RUN","operations":"BLOCKED","reason":str(error)}
    except (ValueError,OSError) as error:
        output={"status":"FAIL","operations":"BLOCKED","reason":str(error)}
    print(json.dumps(output,indent=2))
    return CODES[output["status"]]


if __name__=="__main__":
    raise SystemExit(main())
