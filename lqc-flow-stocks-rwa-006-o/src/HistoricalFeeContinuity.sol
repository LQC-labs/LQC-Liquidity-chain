// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {RwaFinalityGate} from "./RwaFinalityGate.sol";
import {RwaRiskOracle} from "./RwaRiskOracle.sol";
import {LQCGaslessCostSettlement as Costs} from "./LQCGaslessCostSettlement.sol";

interface IContinuityRelay {
    function costSettlement() external view returns(Costs);
    function settlementAuthority() external view returns(address);
    function paused() external view returns(bool);
    function settlementHalted() external view returns(bool);
}
interface IContinuityParser {
    function relay() external view returns(IContinuityRelay);
    function continuity() external view returns(address);
}

/// Candidate-only seam for recording an exact pre-cutoff expense. The existing
/// receipt parser verifies full inclusion, signed transaction, and accounting.
contract HistoricalFeeContinuity {
    struct ArchivedExpense {
        bytes32 envelope;
        bytes32 blockHash;
        uint64 height;
        uint64 generation;
        bool settled;
    }
    RwaFinalityGate public immutable gate;
    address public immutable installer;
    IContinuityParser public parser;
    bytes32 public parserHash;
    IContinuityRelay public relay;
    bytes32 public relayHash;
    mapping(bytes32=>ArchivedExpense) public archived;
    mapping(bytes32=>uint64) public carriedGeneration;
    error HistoricalFeeHold();
    event ExpenseArchived(bytes32 indexed transaction,bytes32 indexed envelope,uint256 height,uint256 generation);
    event HistoricalExpenseAuthorized(bytes32 indexed transaction,uint256 earlierGeneration,uint256 currentGeneration);
    event HistoricalExpenseCarried(bytes32 indexed transaction,uint256 previousGeneration,uint256 currentGeneration);

    constructor(RwaFinalityGate gate_) {
        if(block.chainid!=31337||address(gate_).code.length==0||gate_.remoteChain()!=97)revert HistoricalFeeHold();
        gate=gate_;installer=msg.sender;
    }
    function bind(IContinuityParser parser_) external {
        if(msg.sender!=installer||address(parser)!=address(0)||address(parser_).code.length==0||
            parser_.continuity()!=address(this))revert HistoricalFeeHold();
        IContinuityRelay candidate=parser_.relay();
        if(address(candidate).code.length==0||candidate.settlementAuthority()!=address(parser_))revert HistoricalFeeHold();
        parser=parser_;parserHash=address(parser_).codehash;
        relay=candidate;relayHash=address(candidate).codehash;
    }
    function requireArchiveGate(uint256 height,bytes32 hash) external view {
        _pins();
        if(!gate.live()||height<gate.cutoff()||block.timestamp-gate.localStatusTime()>gate.leaseSeconds()||
            !gate.localVerifier().isFinalized(block.chainid,height,hash)) revert HistoricalFeeHold();
    }
    function _pins() private view {
        if(msg.sender!=address(parser)||parserHash==0||address(parser).codehash!=parserHash||
            address(relay).codehash!=relayHash||relay.settlementAuthority()!=msg.sender||
            relay.paused()||relay.settlementHalted())revert HistoricalFeeHold();
    }
    function accept(uint8 mode,bytes32 envelope,Costs.ReceiptCost calldata p,address account) external {
        _pins();
        RwaRiskOracle.Route memory route;
        (route.venue,route.relay,route.accountHash,route.venueHash,route.relayHash,route.active)=
            gate.checkedRiskOracle().routes(account);
        if(!route.active||route.relay!=address(relay)||account.codehash!=route.accountHash||
            route.venue.codehash!=route.venueHash||route.relayHash!=relayHash)revert HistoricalFeeHold();
        (address payer,address user,uint256 day,uint256 limit,Costs.Outcome outcome,bool settled)=
            relay.costSettlement().reservations(p.digest);
        if(p.outcome!=Costs.Outcome.SUCCESS||outcome!=p.outcome||settled||payer!=p.payer||user==address(0)||
            day!=p.blockTimestamp/1 days||limit!=p.signedMaximum||p.gasUsed*p.effectiveGasPrice>limit||
            relay.costSettlement().settledReceipt(p.txHash))revert HistoricalFeeHold();
        ArchivedExpense storage old=archived[p.txHash];
        if(mode==1){
            if(old.envelope!=0||!gate.live()||p.blockNumber<gate.cutoff()||
                block.timestamp-gate.localStatusTime()>gate.leaseSeconds()||
                !gate.localVerifier().isFinalized(block.chainid,p.blockNumber,p.blockHash))revert HistoricalFeeHold();
            archived[p.txHash]=ArchivedExpense(envelope,p.blockHash,uint64(p.blockNumber),uint64(gate.generation()),false);
            emit ExpenseArchived(p.txHash,envelope,p.blockNumber,gate.generation());
        }else{
            uint64 previous=carriedGeneration[p.txHash];
            if(previous==0)previous=old.generation;
            uint256 current=gate.generation();
            bool eligibleGeneration=uint256(previous)+1==current||
                (mode==2&&previous==current&&carriedGeneration[p.txHash]!=0);
            if((mode!=2&&mode!=3)||old.settled||old.envelope==0||old.envelope!=envelope||old.height!=p.blockNumber||
                old.blockHash!=p.blockHash||!eligibleGeneration||p.blockNumber>=gate.cutoff()||
                !gate.clearingReady(p.blockTimestamp)||!gate.localVerifier().isFinalized(block.chainid,p.blockNumber,p.blockHash))
                revert HistoricalFeeHold();
            if(mode==3){
                carriedGeneration[p.txHash]=uint64(current);
                emit HistoricalExpenseCarried(p.txHash,previous,current);
            }else{
                old.settled=true;
                emit HistoricalExpenseAuthorized(p.txHash,old.generation,current);
            }
        }
    }
}
