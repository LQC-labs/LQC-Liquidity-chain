// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {RwaPreparation as P} from "./RwaPreparation.sol";
import {RwaFinalityGate} from "./RwaFinalityGate.sol";
import {RwaIntentIdentity as I} from "./RwaIntentIdentity.sol";
import {ISolverExposure,IProductIntentHub,IProductBondVault,IProofFinality} from "./RwaProductSettlement.sol";
import {HybridReceiptProof} from "./HybridReceiptProof.sol";
import {SourceApprovalProof} from "./SourceApprovalProof.sol";

/// Fresh trial ledger. Preparation and receipt observation never move assets.
contract RwaPreparedRisk {
    struct Stamp {uint256 height; bytes32 hash;}
    address public immutable authority;
    ISolverExposure public immutable registry;
    IProductIntentHub public immutable hub;
    IProductBondVault public immutable bondVault;
    RwaFinalityGate public immutable security;
    HybridReceiptProof public immutable proof;
    bytes32 private immutable dependencyHash;
    uint256 public outstandingExposure;
    uint256 public outstandingStockUnits;
    mapping(address=>uint256) public walletExposure;
    mapping(address=>uint256) public solverNonce;
    mapping(bytes32=>bytes32) public preparedForIntent;
    mapping(bytes32=>P.Record) private preparations;
    mapping(bytes32=>Stamp) private registrationProof;
    mapping(bytes32=>I.Registration) private registrations;
    mapping(bytes32=>bytes32) public observedExecution;
    address public closeAuthority;
    bytes32 public closeAuthorityHash;
    mapping(bytes32=>bool) public releasedPreparation;
    error PreparationHold();
    event RiskPrepared(bytes32 indexed id,bytes32 indexed intent,bytes32 recordHash);
    event PreparationExecutionObserved(bytes32 indexed id,bytes32 orderDigest,bytes32 blockHash);

    constructor(address admin, ISolverExposure registry_, HybridReceiptProof proof_, IProductIntentHub hub_,
        IProductBondVault vault_, RwaFinalityGate gate_) {
        if(admin==address(0)||address(registry_).code.length==0||address(proof_).code.length==0||
            address(hub_).code.length==0||address(vault_).code.length==0||address(gate_).code.length==0||
            vault_.exposureRegistry()!=address(registry_)||proof_.remoteChain()!=gate_.remoteChain()) revert PreparationHold();
        authority=admin;registry=registry_;proof=proof_;hub=hub_;bondVault=vault_;security=gate_;
        dependencyHash=keccak256(abi.encode(address(registry_).codehash,address(proof_).codehash,address(hub_).codehash,
            address(vault_).codehash,address(gate_).codehash));
    }
    function _pinned() private view {
        security.requireLive();
        security.requireRiskSettlement();
        if(dependencyHash!=keccak256(abi.encode(address(registry).codehash,address(proof).codehash,address(hub).codehash,
            address(bondVault).codehash,address(security).codehash))||
            registry.exposureManager()!=address(this)||hub.solver()!=address(this)||hub.executionBinding()!=address(this)||
            bondVault.exposureRegistry()!=address(registry)||registry.paused()||hub.paused()||bondVault.paused()) revert PreparationHold();
    }

    function importRegistration(I.Registration calldata r,SourceApprovalProof.Evidence calldata e) external {
        _pinned();
        bytes32 intent=I.id(r);
        if(registrations[intent].account!=address(0)||r.chainId!=proof.remoteChain()||r.venue!=proof.emitter()||
            r.account==address(0)||r.wallet==address(0)||r.total==0||r.exposureCap==0||r.capitalCap==0||
            r.providerId==0||r.productId==0||r.side!=0||r.capitalCap!=r.exposureCap) revert PreparationHold();
        bytes32[] memory topics=new bytes32[](4);
        topics[0]=keccak256("OrderRegistered(bytes32,address,bytes32,bytes32)");
        topics[1]=intent;topics[2]=bytes32(uint256(uint160(r.account)));topics[3]=r.providerId;
        proof.verify(topics,abi.encode(keccak256(abi.encode(r))),e);
        registrationProof[intent]=Stamp(e.height,keccak256(e.header));
        registrations[intent]=r;
    }

    function preparationId(P.Record calldata p) public view returns(bytes32) {
        return P.id(block.chainid,address(this),security.riskScope(),p);
    }
    function solverDigest(P.Record calldata p) public view returns(bytes32) {
        bytes32 domain=keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("LQC RWA Solver Preparation"),keccak256("1"),block.chainid,address(this)));
        return keccak256(abi.encodePacked(hex"1901",domain,keccak256(abi.encode(
            keccak256("Prepare(bytes32 id)"),preparationId(p)))));
    }

    function prepare(P.Record calldata p,bytes calldata signature) external {
        _pinned();
        I.Registration memory r=registrations[p.intent];
        Stamp memory stamp=registrationProof[p.intent];
        address verifier=proof.verifier();
        if(msg.sender!=authority||signature.length!=65||r.account==address(0)||p.registrationHash!=keccak256(abi.encode(r))||
            preparedForIntent[p.intent]!=0||p.solver==address(0)||p.solverNonce!=solverNonce[p.solver]||
            p.registryEpoch!=registry.restrictionEpoch()||p.sourceGeneration!=security.generation()||
            p.destinationGeneration!=security.generation()||p.destinationRoute==0||p.expires<=block.timestamp||
            p.expires>block.timestamp+security.leaseSeconds()||p.maximumDebit!=r.capitalCap||
            p.quantity==0||p.quantity>r.total||p.observedPayment==0||p.observedPayment>p.maximumDebit||
            verifier.codehash!=proof.verifierHash()||
            !IProofFinality(verifier).isFinalized(r.chainId,stamp.height,stamp.hash)) revert PreparationHold();
        (,uint256 exposure,bool active)=registry.solvers(p.solver);
        uint256 limit=security.localExposureLimit();
        if(!active||p.maximumDebit+exposure>bondVault.weightedBond(p.solver)||p.maximumDebit+outstandingExposure>limit||
            p.maximumDebit+walletExposure[r.wallet]>limit) revert PreparationHold();
        bytes32 rSig;bytes32 sSig;uint8 v;
        assembly ("memory-safe") {rSig:=calldataload(signature.offset) sSig:=calldataload(add(signature.offset,32)) v:=byte(0,calldataload(add(signature.offset,64)))}
        if((v!=27&&v!=28)||uint256(sSig)>0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0||
            ecrecover(solverDigest(p),v,rSig,sSig)!=p.solver) revert PreparationHold();
        security.checkedRiskOracle().checkReserve(outstandingExposure+p.maximumDebit,outstandingStockUnits+r.total,
            p.observedPayment,p.quantity);
        bytes32 id=preparationId(p);
        preparations[id]=p;
        preparedForIntent[p.intent]=id;
        ++solverNonce[p.solver];
        outstandingExposure+=p.maximumDebit;
        outstandingStockUnits+=r.total;
        walletExposure[r.wallet]+=p.maximumDebit;
        registry.increaseExposure(p.solver,p.maximumDebit);
        emit RiskPrepared(id,p.intent,keccak256(abi.encode(p)));
    }

    // Evidence can be registered after execution. Exposure stays reserved.
    function observeExecution(bytes32 id,bytes32 orderDigest,SourceApprovalProof.Evidence calldata e) external {
        _pinned();
        bytes32 intent=preparations[id].intent;
        if(intent==0||orderDigest==0||observedExecution[id]!=0) revert PreparationHold();
        bytes32[] memory topics=new bytes32[](3);
        topics[0]=keccak256("PreparationConsumed(bytes32,bytes32,bytes32)");
        topics[1]=id;topics[2]=intent;
        proof.verify(topics,abi.encode(orderDigest),e);
        bytes32 hash=keccak256(e.header);
        observedExecution[id]=hash;
        emit PreparationExecutionObserved(id,orderDigest,hash);
    }

    function bindCloseAuthority(address candidate) external {
        if(msg.sender!=authority||closeAuthority!=address(0)||candidate.code.length==0)revert PreparationHold();
        closeAuthority=candidate;closeAuthorityHash=candidate.codehash;
    }
    function closeTerms(bytes32 intent) external view returns(I.Registration memory){return registrations[intent];}
    function releaseClosed(bytes32 id,bytes32 intent,uint256 amount) external {
        _pinned();
        P.Record storage p=preparations[id];
        I.Registration storage r=registrations[intent];
        if(msg.sender!=closeAuthority||msg.sender.codehash!=closeAuthorityHash||id==0||amount==0||
            preparedForIntent[intent]!=id||p.intent!=intent||releasedPreparation[id]||
            observedExecution[id]==0||p.maximumDebit!=amount||r.exposureCap!=amount)revert PreparationHold();
        releasedPreparation[id]=true;
        outstandingExposure-=amount;
        outstandingStockUnits-=r.total;
        walletExposure[r.wallet]-=amount;
        registry.decreaseExposure(p.solver,amount);
    }
}
