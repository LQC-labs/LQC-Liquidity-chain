// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface ISpaceGate {
    function guardian() external view returns (address);
    function vault() external view returns (address);
    function risk() external view returns (address);
    function held() external view returns (bool);
    function epoch() external view returns (uint256);
    function policyVersion() external view returns (uint256);
    function recoveryNonce() external view returns (uint256);
    function setHold(bool next) external;
    function recoverHold(uint256 policy, uint256 epoch, uint256 nonce) external;
}
interface ISpaceVaultBinding {
    function activationAuthority() external view returns (address);
    function payoutGate() external view returns (address);
}
interface ISpaceParent {
    function governance() external view returns (address);
    function payout() external view returns (address);
    function spaceRecoveryRelay() external view returns (address);
    function authorityEpoch() external view returns (uint256);
}

/// @notice Separate immutable guardian for the new Space Gate. The parent may only stop payouts.
/// @dev Reviewed direct deployments only. No proxy implementation pinning is implied.
contract LQCCreatorSpaceRecoveryRelay {
    address public immutable governance;
    address public immutable parent;
    bytes32 public immutable parentCodeHash;
    ISpaceGate public payout;
    address public vault;
    address public risk;
    bytes32 public gateCodeHash;
    bytes32 public vaultCodeHash;
    uint256 public incidentNonce;
    uint256 private entered = 1;

    error Unauthorized();
    error InvalidBinding();
    error StaleRequest();
    error InvalidState();
    event GateBound(address indexed gate, address indexed vault, address indexed risk);
    event Restricted(uint256 indexed nonce, bytes32 indexed evidence);
    event Recovered(uint256 indexed nonce, bytes32 indexed commitment, bytes32 evidence);

    struct Recovery {
        bytes32 commitment;
        uint256 incidentNonce;
        uint256 policy;
        uint256 gateEpoch;
        uint256 recoveryNonce;
        bytes32 evidence;
        uint256 deadline;
    }

    constructor(address governance_, address parent_) {
        if (governance_.code.length == 0 || parent_.code.length == 0 || governance_ == parent_ ||
            ISpaceParent(parent_).governance() != governance_) revert InvalidBinding();
        governance = governance_;
        parent = parent_;
        parentCodeHash = parent_.codehash;
    }
    modifier guarded() {
        if (entered != 1) revert InvalidState();
        entered = 2; _; entered = 1;
    }

    function bindGate(address gate, address expectedVault, address expectedRisk, bytes32 expectedGateHash, bytes32 expectedVaultHash) external guarded {
        if (msg.sender != governance) revert Unauthorized();
        if (address(payout) != address(0) || gate.code.length == 0 || expectedVault.code.length == 0 ||
            gate.codehash != expectedGateHash || expectedVault.codehash != expectedVaultHash ||
            expectedRisk == address(0) || expectedRisk == governance || expectedRisk == parent || expectedRisk == address(this)) revert InvalidBinding();
        ISpaceGate next = ISpaceGate(gate);
        if (next.guardian() != address(this) || next.vault() != expectedVault || next.risk() != expectedRisk || !next.held() ||
            ISpaceVaultBinding(expectedVault).activationAuthority() != governance || ISpaceVaultBinding(expectedVault).payoutGate() != gate ||
            gate == ISpaceParent(parent).payout()) revert InvalidBinding();
        payout = next;
        vault = expectedVault;
        risk = expectedRisk;
        gateCodeHash = expectedGateHash;
        vaultCodeHash = expectedVaultHash;
        _checkBinding();
        emit GateBound(gate, vault, risk);
    }

    function _checkBinding() private view {
        address gate = address(payout);
        if (gate == address(0) || gate.codehash != gateCodeHash || vault.codehash != vaultCodeHash ||
            parent.codehash != parentCodeHash || ISpaceParent(parent).governance() != governance ||
            payout.guardian() != address(this) || payout.vault() != vault || payout.risk() != risk ||
            ISpaceVaultBinding(vault).activationAuthority() != governance || ISpaceVaultBinding(vault).payoutGate() != gate ||
            gate == ISpaceParent(parent).payout()) revert InvalidBinding();
    }

    function stateCommitment() public view returns (bytes32) {
        _checkBinding();
        return keccak256(abi.encode(block.chainid, address(this), governance, parent, parentCodeHash, address(payout),
            gateCodeHash, vault, vaultCodeHash, risk, ISpaceParent(parent).authorityEpoch(), incidentNonce, payout.policyVersion(), payout.epoch(), payout.recoveryNonce(), payout.held()));
    }

    function _checkRequest(bytes32 expected, uint256 nonce, bytes32 evidence, uint256 deadline) private view {
        if (ISpaceParent(parent).spaceRecoveryRelay() != address(this)) revert InvalidBinding();
        if (nonce != incidentNonce || evidence == bytes32(0) || block.timestamp > deadline || expected != stateCommitment()) revert StaleRequest();
    }

    function restrictFromParent(bytes32 expected, uint256 nonce, bytes32 evidence, uint256 deadline) external guarded {
        if (msg.sender != parent && msg.sender != governance) revert Unauthorized();
        _checkRequest(expected, nonce, evidence, deadline);
        uint256 oldEpoch = payout.epoch();
        uint256 oldRecovery = payout.recoveryNonce();
        uint256 oldPolicy = payout.policyVersion();
        ++incidentNonce;
        payout.setHold(true);
        if (!payout.held() || payout.epoch() != oldEpoch + 1 || payout.recoveryNonce() != oldRecovery || payout.policyVersion() != oldPolicy) revert InvalidState();
        emit Restricted(nonce, evidence);
    }

    function recover(Recovery calldata r) external guarded {
        if (msg.sender != governance) revert Unauthorized();
        _checkRequest(r.commitment, r.incidentNonce, r.evidence, r.deadline);
        if (!payout.held() || payout.policyVersion() != r.policy || payout.epoch() != r.gateEpoch || payout.recoveryNonce() != r.recoveryNonce) revert InvalidState();
        ++incidentNonce;
        payout.recoverHold(r.policy, r.gateEpoch, r.recoveryNonce);
        if (payout.held() || payout.epoch() != r.gateEpoch + 1 || payout.recoveryNonce() != r.recoveryNonce + 1 || payout.policyVersion() != r.policy) revert InvalidState();
        emit Recovered(r.incidentNonce, r.commitment, r.evidence);
    }
}
