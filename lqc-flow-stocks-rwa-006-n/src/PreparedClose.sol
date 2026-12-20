// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {RwaFinalityGate} from "./RwaFinalityGate.sol";
import {RwaIntentIdentity as I} from "./RwaIntentIdentity.sol";
import {HybridReceiptProof} from "./HybridReceiptProof.sol";
import {SourceApprovalProof} from "./SourceApprovalProof.sol";

interface IPreparedCloseLedger {
    function preparedForIntent(bytes32 intent) external view returns(bytes32);
    function observedExecution(bytes32 id) external view returns(bytes32);
    function closeTerms(bytes32 intent) external view returns(I.Registration memory);
    function releaseClosed(bytes32 id,bytes32 intent,uint256 amount) external;
}

/// Only exact, pre-cutoff terminal receipts may authorize a later refund.
contract PreparedClose {
    struct ArchivedClose {bytes32 digest;bytes32 blockHash;uint64 height;uint64 generation;uint64 time;bool authorized;bool released;}
    IPreparedCloseLedger public immutable ledger;
    bytes32 public immutable ledgerHash;
    address public immutable providerA;
    address public immutable providerB;
    RwaFinalityGate public immutable gate;
    HybridReceiptProof public immutable nativeProof;
    bytes32 public immutable proofHash;
    mapping(bytes32=>ArchivedClose) public archived;
    error CloseHold();
    event CloseAuthorized(bytes32 indexed intent,bytes32 terminalDigest,bytes32 providerId,uint256 policyVersion,
        uint256 sequence,uint256 filled,uint256 refund,uint256 exposure,uint256 outstanding,bytes32 observation);
    event ResidualReleased(bytes32 indexed intent,uint256 amount);

    constructor(IPreparedCloseLedger ledger_,RwaFinalityGate gate_,HybridReceiptProof native_,
        address a,address b) {
        if(address(ledger_).code.length==0||address(native_).code.length==0||a==address(0)||a==b||
            native_.verifier()!=address(gate_.remoteVerifier())||native_.verifierHash()!=gate_.remoteHash()||
            native_.remoteChain()!=gate_.remoteChain())revert CloseHold();
        ledger=ledger_;ledgerHash=address(ledger_).codehash;gate=gate_;nativeProof=native_;
        proofHash=address(native_).codehash;providerA=a;providerB=b;
    }
    function _pins() private view {
        if(address(nativeProof).codehash!=proofHash||address(ledger).codehash!=ledgerHash||
            gate.riskSettlement()!=address(ledger)||gate.riskSettlementHash()!=ledgerHash)revert CloseHold();
    }
    function _terminal(bytes32 intent,I.Terminal calldata t) private view returns(I.Registration memory r) {
        r=ledger.closeTerms(intent);
        if(r.account==address(0)||t.registrationHash!=keccak256(abi.encode(r))||t.providerId!=r.providerId||
            t.policyVersion!=r.policyVersion||t.sequence!=1||t.filled==0||t.filled>=r.total||t.completed||
            t.payment==0||t.payment>=r.capitalCap||t.spent!=t.payment)revert CloseHold();
    }
    function archive(bytes32 id,bytes32 intent,I.Terminal calldata t,bytes32 quote,bytes32 orderDigest,
        SourceApprovalProof.Evidence calldata fill,SourceApprovalProof.Evidence calldata terminal) external {
        _pins();gate.requireLive();
        I.Registration memory r=_terminal(intent,t);
        if(id==0||id!=ledger.preparedForIntent(intent)||archived[id].blockHash!=0||
            quote==0||orderDigest==0||ledger.observedExecution(id)!=keccak256(fill.header)||
            fill.height>=terminal.height)revert CloseHold();
        (uint256 peerGeneration,,,uint256 peerCutoff)=gate.peer();
        if(r.policyVersion>>64!=peerGeneration-1||fill.height<peerCutoff)revert CloseHold();
        bytes32[] memory topics=new bytes32[](3);
        topics[0]=keccak256("FillAccounting(bytes32,bytes32,bytes32,uint256,uint256,uint256,uint256)");
        topics[1]=intent;topics[2]=quote;
        nativeProof.verify(topics,abi.encode(orderDigest,t.sequence,t.filled,t.spent,t.payment),fill);
        bytes32[] memory closeTopics=new bytes32[](2);
        closeTopics[0]=keccak256("TerminalAccounting(bytes32,bytes32,bytes32,uint256,uint256,uint256,uint256,uint256,bool)");
        closeTopics[1]=intent;
        nativeProof.verify(closeTopics,abi.encode(t),terminal);
        bytes32 hash=keccak256(terminal.header);
        archived[id]=ArchivedClose(I.terminalHash(t),hash,uint64(terminal.height),uint64(peerGeneration),
            gate.remoteVerifier().stateAt(hash).time,false,false);
    }
    function mockDigest(bytes32 id,bytes32 intent,bytes32 observation,uint256 outstanding) public view returns(bytes32){
        ArchivedClose memory a=archived[id];
        return keccak256(abi.encode("LQC isolated two-party provider close",block.chainid,address(this),gate.riskScope(),
            id,intent,a.digest,a.blockHash,observation,outstanding));
    }
    function _signer(bytes32 d,bytes calldata sig) private pure returns(address) {
        if(sig.length!=65)revert CloseHold();
        bytes32 r;bytes32 s;uint8 v;
        assembly ("memory-safe") {r:=calldataload(sig.offset) s:=calldataload(add(sig.offset,32)) v:=byte(0,calldataload(add(sig.offset,64)))}
        if((v!=27&&v!=28)||uint256(s)>0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0)revert CloseHold();
        return ecrecover(d,v,r,s);
    }
    function _ready(ArchivedClose memory a) private view {
        (uint256 generation,,,uint256 cutoff)=gate.peer();
        if(a.blockHash==0||uint256(a.generation)+1!=generation||a.height>=cutoff||
            !gate.clearingReady(a.time)||!gate.remoteVerifier().isFinalized(gate.remoteChain(),a.height,a.blockHash))
            revert CloseHold();
    }
    function authorize(bytes32 id,bytes32 intent,I.Terminal calldata t,bytes32 observation,uint256 outstanding,
        bytes calldata aSig,bytes calldata bSig) external {
        _pins();
        I.Registration memory r=_terminal(intent,t);
        ArchivedClose storage a=archived[id];
        _ready(a);
        if(a.authorized||id!=ledger.preparedForIntent(intent)||a.digest!=I.terminalHash(t)||outstanding!=0||
            observation==0)revert CloseHold();
        bytes32 digest=mockDigest(id,intent,observation,outstanding);
        if(_signer(digest,aSig)!=providerA||_signer(digest,bSig)!=providerB)revert CloseHold();
        a.authorized=true;
        uint256 residual=r.capitalCap-t.payment;
        emit CloseAuthorized(intent,a.digest,t.providerId,t.policyVersion,t.sequence,t.filled,residual,residual,0,observation);
    }
    function release(bytes32 id,bytes32 intent,I.Terminal calldata t,SourceApprovalProof.Evidence calldata refund) external {
        _pins();
        I.Registration memory r=_terminal(intent,t);
        ArchivedClose storage a=archived[id];
        _ready(a);
        (,,,uint256 cutoff)=gate.peer();
        if(!a.authorized||a.released||id!=ledger.preparedForIntent(intent)||a.digest!=I.terminalHash(t)||
            refund.height<cutoff)revert CloseHold();
        bytes32[] memory topics=new bytes32[](2);
        topics[0]=keccak256("Refunded(bytes32,uint256,uint256)");
        topics[1]=intent;
        nativeProof.verify(topics,abi.encode(t.filled,r.capitalCap-t.payment),refund);
        a.released=true;
        ledger.releaseClosed(id,intent,r.exposureCap);
        emit ResidualReleased(intent,r.exposureCap);
    }
}
