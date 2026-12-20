// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {HybridReceiptProof} from "./HybridReceiptProof.sol";
import {SourceApprovalProof} from "./SourceApprovalProof.sol";

interface IRwaNativeFinality {
    struct Record {
        bytes32 parent;bytes32 skip;bytes32 committee;bytes32 pendingCommittee;bytes32 justified;bytes32 finalized;
        uint64 height;uint64 time;uint64 epochLength;uint128 totalDifficulty;address signer;
    }
    function stateAt(bytes32 hash) external view returns(Record memory);
    function isFinalized(uint256 chainId,uint256 height,bytes32 blockHash) external view returns (bool);
    function checkpoint() external view returns (bytes32);
    function checkpointCommitment() external view returns (bytes32);
}

/// Controls one fresh installation. A stale or unproved peer lease fails closed.
/// The native verifier remains the only authority for receipt finality.
contract RwaFinalityGate {
    struct Anchor {IRwaNativeFinality verifier; bytes32 checkpoint; uint256 chain;}
    struct PeerState {uint256 generation; bool armed; uint256 issuedAt; uint256 cutoff;}
    address public immutable installer;
    address public immutable guardian;
    IRwaNativeFinality public immutable localVerifier;
    IRwaNativeFinality public immutable remoteVerifier;
    bytes32 public immutable localHash;
    bytes32 public immutable remoteHash;
    bytes32 public immutable localCheckpoint;
    bytes32 public immutable remoteCheckpoint;
    uint256 public immutable remoteChain;
    uint256 public constant anchorHeight=497;
    uint256 public constant leaseSeconds=120;
    address public governance;
    bytes32 public governanceHash;
    HybridReceiptProof public peerProof;
    bytes32 public peerProofHash;
    uint256 public generation=1;
    uint256 public cutoff;
    uint256 public peerHeight;
    bytes32 public peerBlockHash;
    uint256 public localStatusHeight;
    uint256 public localStatusTime;
    uint256 public constant fillSeconds=12;
    uint256 public constant clearingClockMargin=4;
    bool public armed=true;
    PeerState public peer;
    error FinalityHold();
    event GateStatus(uint256 indexed generation,bool armed,uint256 issuedAt,uint256 cutoff);

    constructor(address guardian_,Anchor memory local,Anchor memory remote){
        if(guardian_==address(0)||local.chain!=block.chainid||remote.chain==local.chain||
            local.checkpoint==0||remote.checkpoint==0||address(local.verifier).code.length==0||address(remote.verifier).code.length==0||
            local.verifier.checkpoint()!=local.checkpoint||remote.verifier.checkpoint()!=remote.checkpoint)revert FinalityHold();
        installer=msg.sender;guardian=guardian_;localVerifier=local.verifier;remoteVerifier=remote.verifier;
        localHash=address(local.verifier).codehash;remoteHash=address(remote.verifier).codehash;
        localCheckpoint=local.checkpoint;remoteCheckpoint=remote.checkpoint;remoteChain=remote.chain;
    }

    function bind(HybridReceiptProof proof,address governance_) external {
        if(msg.sender!=installer||address(peerProof)!=address(0)||address(proof).code.length==0||governance_.code.length==0||
            proof.remoteChain()!=remoteChain||proof.verifier()!=address(remoteVerifier)||proof.verifierHash()!=remoteHash)revert FinalityHold();
        peerProof=proof;peerProofHash=address(proof).codehash;governance=governance_;governanceHash=governance_.codehash;
    }

    function healthy() public view returns(bool){
        return address(localVerifier).codehash==localHash&&address(remoteVerifier).codehash==remoteHash&&
            localVerifier.isFinalized(block.chainid,anchorHeight,localCheckpoint)&&
            remoteVerifier.isFinalized(remoteChain,anchorHeight,remoteCheckpoint);
    }

    function live() public view returns(bool){
        return armed&&governance!=address(0)&&governance.codehash==governanceHash&&address(peerProof).codehash==peerProofHash&&
            peer.generation==generation&&peer.armed&&peer.issuedAt<=block.timestamp&&
            block.timestamp-peer.issuedAt<=leaseSeconds&&healthy();
    }

    function executionContext() public view returns(bytes32){
        return keccak256(abi.encode(block.chainid,address(this),localCheckpoint,remoteChain,remoteCheckpoint,
            generation,peerHeight,peerBlockHash,peer.generation,peer.issuedAt+leaseSeconds,fillSeconds));
    }

    function clearingReady(uint256 evidenceTime) external view returns(bool){
        if(!live()||evidenceTime==0||localStatusHeight<=cutoff||localStatusTime<=evidenceTime+clearingClockMargin||
            peer.issuedAt<=evidenceTime+clearingClockMargin||localStatusTime>block.timestamp||
            block.timestamp-localStatusTime>leaseSeconds)return false;
        bytes32 observed=blockhash(localStatusHeight);
        return observed!=0&&localVerifier.isFinalized(block.chainid,localStatusHeight,observed);
    }

    function requireLive() external view { if(!live())revert FinalityHold(); }

    function freeze() external {
        if(msg.sender!=guardian||!armed)revert FinalityHold();
        ++generation;armed=false;cutoff=block.number;
        _publish();
    }

    function publish() external { _publish(); }

    function _publish() private {
        if(armed&&!healthy())revert FinalityHold();
        if(armed){localStatusHeight=block.number;localStatusTime=block.timestamp;}
        emit GateStatus(generation,armed,block.timestamp,cutoff);
    }

    function importPeer(PeerState calldata status,SourceApprovalProof.Evidence calldata proof) external {
        if(address(peerProof).codehash!=peerProofHash||proof.height<=peerHeight||status.generation<generation||
            status.issuedAt>block.timestamp||status.cutoff>proof.height)revert FinalityHold();
        bytes32[] memory topics=new bytes32[](2);
        topics[0]=keccak256("GateStatus(uint256,bool,uint256,uint256)");topics[1]=bytes32(status.generation);
        peerProof.verify(topics,abi.encode(status.armed,status.issuedAt,status.cutoff),proof);
        if(status.generation>generation){
            if(status.armed)revert FinalityHold();
            generation=status.generation;armed=false;cutoff=block.number;_publish();
        }
        peer=status;peerHeight=proof.height;peerBlockHash=keccak256(proof.header);
    }

    function recover(uint256 expectedGeneration) external {
        if(msg.sender!=governance||governance.codehash!=governanceHash||armed||expectedGeneration!=generation||
            peer.generation!=generation||peer.armed||!healthy())revert FinalityHold();
        armed=true;cutoff=block.number;
        _publish();
    }
}

/// Preserves the existing fee/receipt verifier ABI while binding evidence use
/// to the live generation and its cutoff on the chain that emitted the proof.
contract RwaLiveFinality {
    RwaFinalityGate public immutable gate;
    IRwaNativeFinality public immutable nativeVerifier;
    bool public immutable remote;
    bool public immutable clearing;
    constructor(RwaFinalityGate gate_,bool remote_,bool clearing_){
        gate=gate_;remote=remote_;clearing=clearing_;nativeVerifier=remote_?gate_.remoteVerifier():gate_.localVerifier();
    }
    function checkpoint() external view returns(bytes32){return nativeVerifier.checkpoint();}
    function checkpointCommitment() external view returns(bytes32){return nativeVerifier.checkpointCommitment();}
    function isFinalized(uint256 chain,uint256 height,bytes32 hash) external view returns(bool){
        if(!gate.live())return false;
        uint256 start=gate.cutoff();
        if(remote){(,,,start)=gate.peer();}
        if(height<start||!nativeVerifier.isFinalized(chain,height,hash))return false;
        return !clearing||gate.clearingReady(nativeVerifier.stateAt(hash).time);
    }
}
