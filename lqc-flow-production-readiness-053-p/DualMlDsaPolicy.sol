// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IQShieldVerifier} from "./QShieldAdapter.sol";

/// @notice Separates the two expensive checks into distinct transactions.
contract DualMlDsaPolicy is IQShieldVerifier {
    IQShieldVerifier public immutable primary;
    IQShieldVerifier public immutable independent;
    bytes32 public immutable primaryHash;
    bytes32 public immutable independentHash;
    bool public immutable recovery;

    enum Verdict { Unchecked, Reject, Accept }
    mapping(bytes32=>Verdict) public witness;
    event IndependentVerification(bytes32 indexed proof,Verdict verdict);
    error InvalidIdentity();
    error WitnessRequired();
    error VerifierDisagreement();

    constructor(IQShieldVerifier primary_,bytes32 primaryHash_,IQShieldVerifier independent_,bytes32 independentHash_,bool recovery_) {
        if(address(primary_)==address(independent_)||primaryHash_==independentHash_||
            address(primary_).code.length==0||address(independent_).code.length==0||
            address(primary_).codehash!=primaryHash_||address(independent_).codehash!=independentHash_)
            revert InvalidIdentity();
        primary=primary_;
        independent=independent_;
        primaryHash=primaryHash_;
        independentHash=independentHash_;
        recovery=recovery_;
    }

    function proofId(bytes calldata pk,bytes calldata digest,bytes calldata signature) public view returns(bytes32) {
        return keccak256(abi.encode(block.chainid,address(this),pk,digest,signature));
    }

    function recordIndependent(bytes calldata pk,bytes calldata digest,bytes calldata signature) external {
        _checkIdentity();
        if(!_wellFormed(pk,digest,signature)) revert WitnessRequired();
        bytes32 id=proofId(pk,digest,signature);
        if(witness[id]!=Verdict.Unchecked) revert WitnessRequired();
        Verdict verdict=independent.verify(pk,digest,signature)?Verdict.Accept:Verdict.Reject;
        witness[id]=verdict;
        emit IndependentVerification(id,verdict);
    }

    function verify(bytes calldata pk,bytes calldata digest,bytes calldata signature) external view returns(bool) {
        return _verify(pk,digest,signature);
    }

    function verifyWithContext(bytes calldata pk,bytes calldata digest,bytes calldata signature,bytes calldata context)
        external view returns(bool)
    {
        return context.length==0&&_verify(pk,digest,signature);
    }

    function _verify(bytes calldata pk,bytes calldata digest,bytes calldata signature) private view returns(bool) {
        bool primaryPresent=_checkIdentity();
        if(!_wellFormed(pk,digest,signature)) return false;
        Verdict verdict=witness[proofId(pk,digest,signature)];
        if(verdict==Verdict.Unchecked) revert WitnessRequired();
        bool accepted=verdict==Verdict.Accept;
        if(primaryPresent&&primary.verify(pk,digest,signature)!=accepted) revert VerifierDisagreement();
        return accepted;
    }

    function _checkIdentity() private view returns(bool primaryPresent) {
        if(address(independent).codehash!=independentHash) revert InvalidIdentity();
        primaryPresent=address(primary).code.length!=0;
        if(primaryPresent?address(primary).codehash!=primaryHash:!recovery) revert InvalidIdentity();
    }

    function _wellFormed(bytes calldata pk,bytes calldata digest,bytes calldata signature) private pure returns(bool) {
        return pk.length==1952&&digest.length==32&&signature.length==3309;
    }
}
