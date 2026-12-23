// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {RwaPreparation as P} from "./RwaPreparation.sol";
import {RwaFinalityGate} from "./RwaFinalityGate.sol";
import {RwaIntentIdentity as I} from "./RwaIntentIdentity.sol";
import {HybridReceiptProof} from "./HybridReceiptProof.sol";
import {SourceApprovalProof} from "./SourceApprovalProof.sol";
import {IProofFinality} from "./RwaProductSettlement.sol";

interface IPreparationVenue {
    function security() external view returns(RwaFinalityGate);
    function account() external view returns(address);
    function authority() external view returns(address);
    function registration(bytes32) external view returns(I.Registration memory);
    function admissionProof() external view returns(HybridReceiptProof);
}
interface IPrepAccountRelay {function relay() external view returns(address);}
interface IPrepRelayQuota {function quotaLink() external view returns(address);}
interface IPrepQuota {
    function relay() external view returns(address);
    function preparedFor(address,uint256) external view returns(bytes32);
    function usedPreparation(address,uint256) external view returns(bytes32);
}
contract RwaPreparedAdmission {
    struct Preparation {P.Record terms;uint256 height;bytes32 hash;}
    IPreparationVenue public immutable venue;
    bytes32 public immutable venueHash;
    RwaFinalityGate public immutable security;
    HybridReceiptProof public immutable proof;
    bytes32 public immutable proofHash;
    IPrepQuota public immutable quota;
    bytes32 public immutable quotaHash;
    mapping(bytes32=>Preparation) private prepared;
    mapping(bytes32=>bool) public preparationConsumed;
    error PreparationHold();
    event PreparationImported(bytes32 indexed id,bytes32 indexed intent);
    event PreparationConsumed(bytes32 indexed id,bytes32 indexed intent,bytes32 orderDigest);

    constructor(IPreparationVenue venue_,IPrepQuota quota_) {
        if(address(venue_).code.length==0)revert PreparationHold();
        RwaFinalityGate s=venue_.security();
        HybridReceiptProof p=venue_.admissionProof();
        if(address(s).code.length==0||address(p).code.length==0||p.remoteChain()!=s.remoteChain())revert PreparationHold();
        if(block.chainid==31337){
            address relay=IPrepAccountRelay(venue_.account()).relay();
            if(address(quota_).code.length==0||quota_.relay()!=relay||
                IPrepRelayQuota(relay).quotaLink()!=address(quota_))revert PreparationHold();
        }else if(block.chainid!=97||address(quota_)!=address(0))revert PreparationHold();
        venue=venue_;venueHash=address(venue_).codehash;security=s;proof=p;proofHash=address(p).codehash;
        quota=quota_;quotaHash=address(quota_).codehash;
    }
    function preparation(bytes32 id) external view returns(Preparation memory){return prepared[id];}

    function admitPreparation(P.Record calldata p,SourceApprovalProof.Evidence calldata evidence) external {
        security.requireLive();
        I.Registration memory r=venue.registration(p.intent);
        bytes32 id=P.id(proof.remoteChain(),proof.emitter(),security.riskScope(),p);
        if(msg.sender!=venue.authority()||r.account!=venue.account()||r.account==address(0)||
            p.registrationHash!=keccak256(abi.encode(r))||prepared[id].hash!=0||
            p.destinationGeneration!=security.generation()||p.sourceGeneration!=security.generation()||
            p.destinationRoute!=security.checkedRiskOracle().routeContext()||p.expires<=block.timestamp||
            address(proof).codehash!=proofHash||address(venue).codehash!=venueHash)revert PreparationHold();
        bytes32[] memory topics=new bytes32[](3);
        topics[0]=keccak256("RiskPrepared(bytes32,bytes32,bytes32)");
        topics[1]=id;topics[2]=p.intent;
        proof.verify(topics,abi.encode(keccak256(abi.encode(p))),evidence);
        prepared[id]=Preparation(p,evidence.height,keccak256(evidence.header));
        emit PreparationImported(id,p.intent);
    }
    function check(bytes32 id,bytes32 intent,uint256 maximumDebit,uint256 quantity,uint256 payment,
        uint256 deadline,bytes32 route,uint256 nonce,bool executing) external view {
        Preparation storage a=prepared[id];
        P.Record storage p=a.terms;
        address verifier=proof.verifier();
        if(msg.sender!=address(venue)||address(venue).codehash!=venueHash||address(proof).codehash!=proofHash||
            a.hash==0||p.intent!=intent||preparationConsumed[id]||p.destinationGeneration!=security.generation()||
            p.sourceGeneration!=security.generation()||p.destinationRoute!=route||p.maximumDebit!=maximumDebit||
            p.quantity!=quantity||payment>p.maximumDebit||deadline>p.expires||
            deadline<=block.timestamp||p.expires<=block.timestamp||verifier.codehash!=proof.verifierHash()||
            !IProofFinality(verifier).isFinalized(proof.remoteChain(),a.height,a.hash))revert PreparationHold();
        if(block.chainid==31337&&(address(quota).codehash!=quotaHash||
            (executing?quota.usedPreparation(venue.account(),nonce):quota.preparedFor(venue.account(),nonce))!=id))
            revert PreparationHold();
    }
    function consume(bytes32 id,bytes32 orderDigest) external {
        if(msg.sender!=address(venue)||address(venue).codehash!=venueHash||prepared[id].hash==0||
            preparationConsumed[id]||orderDigest==0)revert PreparationHold();
        preparationConsumed[id]=true;
        emit PreparationConsumed(id,prepared[id].terms.intent,orderDigest);
    }
}
