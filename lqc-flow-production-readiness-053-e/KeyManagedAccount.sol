// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {HybridSmartAccount,IProtectedToken} from "./HybridSmartAccount.sol";
import {IQShieldVerifier} from "./QShieldAdapter.sol";

/// @notice Local staged rotation and trustee recovery for the 053-C hybrid account.
contract KeyManagedAccount is HybridSmartAccount {
    bytes32 private constant POSSESSION=keccak256("KeyPossession(bytes32 requestId)");
    bytes32 private constant RECOVERY=keccak256(
        "RecoverKeys(bytes32 nextKeyHash,address nextOwner,bytes32 activeKeyHash,uint256 epoch,uint256 sequence,uint256 deadline)"
    );

    bytes32 private constant VOTE=keccak256("RecoveryVote(bytes32 requestId,uint8 guardian,uint256 voteNonce)");

    struct Pending {
        bytes32 id;
        bytes32 nextKeyHash;
        address nextOwner;
        uint256 deadline;
        uint256 activateAfter;
        uint8 approvals;
        bool recovery;
        bool proven;
    }

    bytes32[3] public recoveryKeys;
    uint256 public immutable recoveryDelay;
    uint256 public constant MAX_REQUEST_WINDOW=7 days;
    uint256 public sequence;
    uint256 public recoveryRound;
    bytes32[3] public guardianVotes;
    uint256[3] public guardianNonces;
    mapping(bytes32=>bool) public previouslyActive;
    Pending public pending;

    event KeyRequest(bytes32 indexed id,bytes32 indexed nextKeyHash,address indexed nextOwner,bool recovery);
    event GuardianApproved(bytes32 indexed id,uint8 indexed guardian);
    event PossessionProven(bytes32 indexed id);
    event KeyActivated(bytes32 indexed id,uint256 indexed epoch);
    event KeyRequestExpired(bytes32 indexed id);

    constructor(address owner_,IProtectedToken token_,IQShieldVerifier verifier_,bytes32 runtimeHash,
        bytes memory initial,bytes32[3] memory guardians,uint256 delay_,address router_,address lending_,bytes32 market_)
        HybridSmartAccount(owner_,token_,verifier_,runtimeHash,initial,router_,lending_,market_)
    {
        if(delay_==0) revert InvalidConfiguration();
        recoveryDelay=delay_;
        previouslyActive[publicKeyHash]=true;
        // Zero slots may disable recovery. Two distinct, registered slots are required.
        for(uint256 i;i<3;++i){
            bytes32 key=guardians[i];
            if(key==bytes32(0)) continue;
            if(key==publicKeyHash) revert InvalidConfiguration();
            for(uint256 j;j<i;++j) if(guardians[j]==key) revert InvalidConfiguration();
            recoveryKeys[i]=key;
        }
    }

    function startRotation(bytes32 next,Authorization calldata auth,bytes calldata classical,
        bytes calldata current,bytes calldata signature) external guarded
    {
        checkAuthorization(auth);
        checkNewRequest(next,owner,auth.deadline);
        if(auth.callsHash!=next) revert InvalidAuthorization();
        bytes32 request=rotationDigest(auth);
        checkProof(request,classical,current,signature);
        ++nonce;
        openRequest(request,next,owner,auth.deadline,false);
    }

    function recoveryDigest(bytes32 next,address nextOwner,uint256 deadline) public view returns(bytes32) {
        return typed(keccak256(abi.encode(RECOVERY,next,nextOwner,publicKeyHash,epoch,recoveryRound,deadline)));
    }

    function recoveryVoteDigest(bytes32 request,uint8 guardian,uint256 voteNonce) public view returns(bytes32) {
        return typed(keccak256(abi.encode(VOTE,request,guardian,voteNonce)));
    }

    function voteRecovery(bytes32 next,address nextOwner,uint256 deadline,uint8 guardian,uint256 voteNonce,
        bytes calldata key,bytes calldata signature) external guarded
    {
        checkCandidate(next,nextOwner,deadline);
        if((pending.id!=bytes32(0) && pending.recovery) || guardian>=3 ||
            guardianNonces[guardian]!=voteNonce || deadline<=block.timestamp+recoveryDelay ||
            registeredCount()<2) revert InvalidAuthorization();
        bytes32 request=recoveryDigest(next,nextOwner,deadline);
        if(guardianVotes[guardian]==request) revert InvalidAuthorization();
        checkGuardian(recoveryVoteDigest(request,guardian,voteNonce),guardian,key,signature);
        guardianNonces[guardian]=voteNonce+1;
        guardianVotes[guardian]=request;
        emit GuardianApproved(request,guardian);
        uint8 approvals;
        uint256 tally;
        for(uint8 i;i<3;++i) if(guardianVotes[i]==request){
            approvals|=uint8(1<<i);
            ++tally;
        }
        if(tally<2) return;
        ++recoveryRound;
        openRequest(request,next,nextOwner,deadline,true);
        pending.approvals=approvals;
        pending.activateAfter=block.timestamp+recoveryDelay;
    }

    function possessionDigest(bytes32 request) public view returns(bytes32) {
        return typed(keccak256(abi.encode(POSSESSION,request)));
    }

    function provePossession(bytes32 request,bytes calldata classical,bytes calldata key,bytes calldata signature)
        external guarded
    {
        checkPending(request);
        if(pending.proven) revert InvalidAuthorization();
        bytes32 digest=possessionDigest(request);
        checkClassical(digest,classical,pending.nextOwner);
        checkPq(digest,key,signature,pending.nextKeyHash);
        pending.proven=true;
        emit PossessionProven(request);
    }

    function activate(bytes32 request) external guarded {
        checkPending(request);
        Pending memory approved=pending;
        if(!approved.proven || (approved.recovery &&
            (approved.activateAfter==0 || block.timestamp<approved.activateAfter))) revert InvalidAuthorization();
        delete pending;
        publicKeyHash=approved.nextKeyHash;
        previouslyActive[approved.nextKeyHash]=true;
        owner=approved.nextOwner;
        ++epoch;
        emit KeyChanged(epoch,publicKeyHash);
        emit KeyActivated(request,epoch);
    }

    function clearExpired() external guarded {
        bytes32 request=pending.id;
        if(request==bytes32(0) || block.timestamp<=pending.deadline) revert InvalidAuthorization();
        delete pending;
        emit KeyRequestExpired(request);
    }

    function checkPending(bytes32 request) private view {
        if(request==bytes32(0) || request!=pending.id || block.timestamp>pending.deadline) revert InvalidAuthorization();
    }

    function checkNewRequest(bytes32 next,address nextOwner,uint256 deadline) private view {
        if(pending.id!=bytes32(0)) revert InvalidAuthorization();
        checkCandidate(next,nextOwner,deadline);
    }

    function checkCandidate(bytes32 next,address nextOwner,uint256 deadline) private view {
        if(next==bytes32(0) || previouslyActive[next] ||
            nextOwner==address(0) || nextOwner==address(this) || deadline<=block.timestamp || deadline>block.timestamp+MAX_REQUEST_WINDOW) revert InvalidAuthorization();
        for(uint256 i;i<3;++i) if(recoveryKeys[i]==next) revert InvalidAuthorization();
    }

    function checkGuardian(bytes32 request,uint8 guardian,bytes calldata key,bytes calldata signature) private view {
        if(guardian>=3 || recoveryKeys[guardian]==bytes32(0)) revert InvalidAuthorization();
        checkPq(request,key,signature,recoveryKeys[guardian]);
    }

    function registeredCount() private view returns(uint256 count) {
        for(uint256 i;i<3;++i) if(recoveryKeys[i]!=bytes32(0)) ++count;
    }

    function openRequest(bytes32 request,bytes32 next,address nextOwner,uint256 deadline,bool recovery) private {
        ++sequence;
        pending=Pending(request,next,nextOwner,deadline,0,0,recovery,false);
        emit KeyRequest(request,next,nextOwner,recovery);
    }
}
