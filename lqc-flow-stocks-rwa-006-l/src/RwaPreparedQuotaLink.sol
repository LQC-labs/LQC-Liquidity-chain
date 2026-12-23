// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {QuotaTicket,RemoteQuotaTickets} from "./QuotaTickets.sol";
import {SourceApprovalProof} from "./SourceApprovalProof.sol";

/// Uses the existing canonical counter and receipt-backed one-time gate.
/// In this new link the ticket commits to a preparation ID. The relay
/// supplies the verified final budget, and the venue checks the same ID.
contract RwaPreparedQuotaLink {
    RemoteQuotaTickets public immutable gate;
    bytes32 public immutable gateHash;
    address public immutable relay;
    bytes32 public immutable relayHash;
    address public immutable policy;
    bytes32 public immutable policyHash;
    mapping(address=>mapping(uint256=>QuotaTicket.Terms)) private byAccountNonce;
    mapping(address=>mapping(uint256=>bytes32)) public usedPreparation;
    mapping(bytes32=>bytes32) public finalBudgetPreparation;
    error QuotaHold();

    constructor(RemoteQuotaTickets gate_,address relay_,address policy_) {
        if(block.chainid!=31337||address(gate_).code.length==0||relay_.code.length==0||policy_.code.length==0) revert QuotaHold();
        gate=gate_;gateHash=address(gate_).codehash;relay=relay_;relayHash=relay_.codehash;policy=policy_;policyHash=policy_.codehash;
    }
    function ready() public view returns(bool) {
        return address(gate).codehash==gateHash&&relay.codehash==relayHash&&policy.codehash==policyHash&&
            gate.consumer()==address(this)&&gate.consumerHash()==address(this).codehash&&gate.remoteRelay()==relay&&
            gate.relayHash()==relayHash&&gate.remotePolicy()==policy&&gate.policyHash()==policyHash;
    }
    function importTicket(QuotaTicket.Terms calldata t,SourceApprovalProof.Evidence calldata e) external {
        if(!ready()||t.remoteRelay!=relay||t.remotePolicy!=policy||
            byAccountNonce[t.remoteAccount][t.remoteNonce].wallet!=address(0)) revert QuotaHold();
        bytes32 id=QuotaTicket.id(gate.scope(),t);
        bytes32 registered=gate.byBudget(t.budgetDigest);
        if(registered==0)gate.importTicket(t,e);
        else if(registered!=id)revert QuotaHold();
        byAccountNonce[t.remoteAccount][t.remoteNonce]=t;
    }
    function preparedFor(address account,uint256 nonce) external view returns(bytes32) {
        return byAccountNonce[account][nonce].budgetDigest;
    }
    function consumeBudget(address wallet,address account,bytes32 budget,uint256 nonce,uint256 epoch,uint256 cost,uint256 deadline) external {
        if(msg.sender!=relay||!ready()||budget==0||finalBudgetPreparation[budget]!=0||usedPreparation[account][nonce]!=0)
            revert QuotaHold();
        QuotaTicket.Terms storage t=byAccountNonce[account][nonce];
        bytes32 id=t.budgetDigest;
        if(id==0||t.wallet!=wallet||t.remoteAccount!=account||t.remoteNonce!=nonce||
            t.remoteKeyEpoch!=epoch||t.maxCost!=cost||deadline>t.expires||deadline<=block.timestamp) revert QuotaHold();
        gate.consume(t,wallet,relay,policy,account,id,nonce,epoch,cost);
        usedPreparation[account][nonce]=id;
        finalBudgetPreparation[budget]=id;
    }
}
