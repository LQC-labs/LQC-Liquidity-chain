// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BranchFinality} from "./BranchFinality.sol";
import {ParliaHeader as H} from "./ParliaHeader.sol";
import {LQCReceiptInclusion as R} from "./LQCReceiptInclusion.sol";
import {ForkProfiles as Forks} from "./ForkProfiles.sol";
import {ValidatorStateProof} from "./ValidatorStateProof.sol";

/// @notice Rejects epoch announcements without a completed proof of their exact parent state.
contract ProofBoundFinality is BranchFinality {
    error StateProofRequired();
    error InvalidCheckpoint();

    ValidatorStateProof public immutable stateProof;
    bytes32 public immutable stateProofRuntimeHash;
    bytes32 public immutable trustedStateRoot;
    uint64 public immutable trustedHeight;
    uint64 public immutable checkpointEpoch;
    bytes32 public immutable checkpointCommitment;
    mapping(bytes32 => bytes32) public stateSessions;

    constructor(bytes32 anchor,uint64 height,bytes32 root,bytes32 committee,uint64 activeEpoch,
        ValidatorStateProof verifier,bytes32 expectedRuntime)
        BranchFinality(anchor,committee)
    {
        if (root == bytes32(0) || address(verifier).codehash != expectedRuntime ||
            expectedRuntime != keccak256(type(ValidatorStateProof).runtimeCode)) revert InvalidCheckpoint();
        uint64 time = 1700000000 + 4*height;
        if (Forks.checkpointEpochAt(height,time) != activeEpoch) revert InvalidCheckpoint();
        stateProof = verifier;
        stateProofRuntimeHash = expectedRuntime;
        trustedStateRoot = root;
        trustedHeight = height;
        checkpointEpoch = activeEpoch;
        checkpointCommitment = keccak256(abi.encode(uint256(97),height,anchor,root,committee,activeEpoch,Forks.SCHEDULE));
    }

    function openState(uint256 chainId,bytes calldata raw,ValidatorStateProof.MetaProof calldata proof) external {
        if (chainId != 97 || conflictingFinality != bytes32(0)) revert StateProofRequired();
        bytes32 hash = keccak256(raw);
        (uint64 height,uint64 time,bytes32 root) = _stateFields(raw);
        if (hash == checkpoint) {
            if (height != trustedHeight || root != trustedStateRoot) revert InvalidCheckpoint();
        } else {
            BlockRecord memory parent = this.stateAt(hash);
            if (parent.committee == bytes32(0) || parent.height != height || (height+1)%parent.epochLength != 0)
                revert StateProofRequired();
        }
        stateSessions[hash] = stateProof.open(height,time,hash,root,proof);
    }

    function _initialEpoch() internal view override returns (uint64) { return checkpointEpoch; }

    function _headerEpoch(bytes calldata raw) internal view override returns (uint64) {
        if (raw.length > 8192) revert StateProofRequired();
        bytes memory data = raw;
        (R.Item memory parent,,) = R._field(data,R._root(data,0),0);
        uint64 epoch = this.stateAt(R._word(data,parent,32)).epochLength;
        if (epoch == 0) revert StateProofRequired();
        return epoch;
    }

    function _checkCheckpointState(H.Header memory header,bytes calldata raw) internal view override {
        (uint64 height,,bytes32 root) = _stateFields(raw);
        if (root != trustedStateRoot || height != trustedHeight) revert InvalidCheckpoint();
        _confirmedSet(header.hash,checkpointCommittee);
    }

    function _checkEpochState(H.Header memory header,bytes calldata raw) internal view override {
        _confirmedSet(header.parent,keccak256(raw[header.keyStart:header.keyStart+68*header.validators]));
    }

    function _confirmedSet(bytes32 blockHash,bytes32 expected) private view {
        bytes32 session = stateSessions[blockHash];
        if (session == bytes32(0) || address(stateProof).codehash != stateProofRuntimeHash) revert StateProofRequired();
        (bytes32 committee,uint8 turn) = stateProof.proved(session);
        if (committee != expected || turn != 1) revert StateProofRequired();
    }

    function _stateFields(bytes calldata raw) private pure returns (uint64 height,uint64 time,bytes32 root) {
        if (raw.length > 8192) revert StateProofRequired();
        bytes memory data = raw;
        R.Item memory list = R._root(data,0);
        (R.Item memory field,,) = R._field(data,list,3);
        root = R._word(data,field,32);
        (field,,) = R._field(data,list,8);
        height = _integer(data,field);
        (field,,) = R._field(data,list,11);
        time = _integer(data,field);
        Forks.isolated(time);
    }

    function _integer(bytes memory raw,R.Item memory item) private pure returns (uint64) {
        uint256 width = item.end-item.start;
        if (width > 8 || (width != 0 && raw[item.start] == 0)) revert InvalidCheckpoint();
        return uint64(uint256(R._word(raw,item,width)));
    }
}
