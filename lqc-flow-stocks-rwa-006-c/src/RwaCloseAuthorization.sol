// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {RwaIntentIdentity as I} from "./RwaIntentIdentity.sol";
import {HybridReceiptProof} from "./HybridReceiptProof.sol";
import {SourceApprovalProof} from "./SourceApprovalProof.sol";

interface ICloseFinality {function isFinalized(uint256,uint256,bytes32) external view returns(bool);}
interface ICloseVenue {function escrow() external view returns(address);function terminal(bytes32) external view returns(I.Terminal memory);function registration(bytes32) external view returns(I.Registration memory);}
interface ICloseEscrow {function remaining(bytes32 intent) external view returns(uint256);}

/// A refund must have both the source terminal receipt and a finalized
/// settlement-side authorization, emitted only after supplier reconciliation
/// is complete. The same venue and existing proof verifiers remain pinned.
contract RwaCloseAuthorization {
    struct Grant {bytes32 terminalDigest;uint256 refund;uint256 height;bytes32 blockHash;}
    HybridReceiptProof public immutable localProof;
    HybridReceiptProof public immutable remoteProof;
    address public immutable emitter;
    address public immutable verifier;
    bytes32 public immutable verifierHash;
    uint256 public immutable remoteChain;
    bytes32 public immutable localHash;
    bytes32 public immutable remoteHash;
    address public immutable escrow;
    bytes32 public immutable escrowHash;
    mapping(bytes32=>Grant) public grants;
    error InvalidClose();
    constructor(HybridReceiptProof local_,HybridReceiptProof remote_){
        if(address(local_).code.length==0||address(remote_).code.length==0||
            local_.remoteChain()!=block.chainid||remote_.remoteChain()==block.chainid||
            local_.emitter().code.length==0||local_.verifier().codehash!=local_.verifierHash()||
            remote_.verifier().codehash!=remote_.verifierHash())revert InvalidClose();
        localProof=local_;remoteProof=remote_;emitter=local_.emitter();verifier=local_.verifier();
        verifierHash=local_.verifierHash();remoteChain=block.chainid;localHash=address(local_).codehash;remoteHash=address(remote_).codehash;
        escrow=ICloseVenue(emitter).escrow();escrowHash=escrow.codehash;
        if(escrow.code.length==0)revert InvalidClose();
    }
    function authorize(bytes32 intent,I.Terminal calldata t,uint256 refund,uint256 exposure,uint256 outstanding,
        bytes32 observation,SourceApprovalProof.Evidence calldata e) external {
        I.Registration memory r=ICloseVenue(emitter).registration(intent);
        bytes32 digest=I.terminalHash(t);
        if(intent==0||grants[intent].blockHash!=0||address(remoteProof).codehash!=remoteHash||
            digest!=I.terminalHash(ICloseVenue(emitter).terminal(intent))||
            t.registrationHash!=keccak256(abi.encode(r))||t.providerId!=r.providerId||t.policyVersion!=r.policyVersion||
            outstanding!=0||observation==0||refund!=ICloseEscrow(escrow).remaining(intent)||
            t.payment>r.exposureCap||exposure!=r.exposureCap-t.payment)revert InvalidClose();
        bytes32[] memory topics=new bytes32[](2);
        topics[0]=keccak256("CloseAuthorized(bytes32,bytes32,bytes32,uint256,uint256,uint256,uint256,uint256,uint256,bytes32)");topics[1]=intent;
        remoteProof.verify(topics,abi.encode(digest,t.providerId,t.policyVersion,t.sequence,t.filled,refund,exposure,outstanding,observation),e);
        grants[intent]=Grant(digest,refund,e.height,keccak256(e.header));
    }
    function verify(bytes32[] calldata topics,bytes calldata data,SourceApprovalProof.Evidence calldata e) external view {
        if(msg.sender!=emitter||topics.length!=2||address(localProof).codehash!=localHash||
            address(remoteProof).codehash!=remoteHash||escrow.codehash!=escrowHash)revert InvalidClose();
        Grant memory g=grants[topics[1]];address remoteVerifier=remoteProof.verifier();
        if(g.blockHash==0||topics[0]!=keccak256("TerminalAccounting(bytes32,bytes32,bytes32,uint256,uint256,uint256,uint256,uint256,bool)")||
            keccak256(data)!=g.terminalDigest||ICloseEscrow(escrow).remaining(topics[1])!=g.refund||
            remoteVerifier.codehash!=remoteProof.verifierHash()||
            !ICloseFinality(remoteVerifier).isFinalized(remoteProof.remoteChain(),g.height,g.blockHash))revert InvalidClose();
        localProof.verify(topics,data,e);
    }
}
