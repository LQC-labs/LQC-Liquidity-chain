// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface ISpaceFinanceVaultV3 {
    struct Payout {
        bytes32 id;
        address asset;
        address recipient;
        uint256 amount;
        uint256 nonce;
        uint64 deadline;
    }

    function approver() external view returns (address);
    function payoutEpoch() external view returns (uint256);
    function payoutApproval(bytes32 id) external view returns (bytes32);
    function payoutDigest(Payout calldata request) external view returns (bytes32);
    function approvePayoutAtEpoch(Payout calldata request, uint256 epoch) external;
    function confirmRevenue(bytes32 eventId) external returns (bytes32, bytes32);
    function revokePayout(bytes32 id) external;
    function retireStalePayout(bytes32 id, bytes32 digest, uint256 epoch) external;
}

/// @notice Finance-only adapter for a new Vault whose immutable approver is this contract.
contract SpaceFinanceBatchV3 {
    struct Approval {
        ISpaceFinanceVaultV3.Payout payout;
        bytes32 digest;
    }

    address public immutable operator;
    ISpaceFinanceVaultV3 public vault;
    bytes32 public vaultRuntimeHash;

    error Unauthorized();
    error InvalidBatch();

    constructor(address operator_) {
        if (operator_ == address(0)) revert Unauthorized();
        operator = operator_;
    }

    modifier onlyOperator() {
        if (msg.sender != operator) revert Unauthorized();
        _;
    }

    function bindVault(ISpaceFinanceVaultV3 candidate, bytes32 expectedRuntime) external onlyOperator {
        if (address(vault) != address(0) || address(candidate).code.length == 0 ||
            address(candidate).codehash != expectedRuntime || candidate.approver() != address(this)) {
            revert InvalidBatch();
        }
        // Legacy Vaults lack this getter.
        candidate.payoutEpoch();
        vault = candidate;
        vaultRuntimeHash = expectedRuntime;
    }

    function approveAtEpoch(address expectedVault, uint256 epoch, Approval[] calldata items) external onlyOperator {
        ISpaceFinanceVaultV3 target = _current(expectedVault, epoch);
        if (items.length == 0 || items.length > 26) revert InvalidBatch();
        bytes32 last;
        for (uint256 i; i < items.length; ++i) {
            Approval calldata item = items[i];
            // Strict ordering rejects duplicates and gives callers a canonical batch order.
            if (item.payout.id <= last || item.digest == bytes32(0) ||
                target.payoutDigest(item.payout) != item.digest) revert InvalidBatch();
            last = item.payout.id;
            target.approvePayoutAtEpoch(item.payout, epoch);
        }
    }

    function confirmRevenue(address expectedVault, uint256 epoch, bytes32 eventId) external onlyOperator {
        _current(expectedVault, epoch).confirmRevenue(eventId);
    }

    function revoke(address expectedVault, uint256 epoch, bytes32 id, bytes32 digest) external onlyOperator {
        ISpaceFinanceVaultV3 target = _current(expectedVault, epoch);
        if (digest == bytes32(0) || target.payoutApproval(id) != digest) revert InvalidBatch();
        target.revokePayout(id);
    }

    function retireStale(address expectedVault, uint256 epoch, bytes32 id, bytes32 digest) external onlyOperator {
        _current(expectedVault, epoch).retireStalePayout(id, digest, epoch);
    }

    function _current(address expectedVault, uint256 epoch) private view returns (ISpaceFinanceVaultV3 target) {
        target = vault;
        if (address(target) == address(0) || address(target) != expectedVault ||
            expectedVault.codehash != vaultRuntimeHash || target.payoutEpoch() != epoch) revert InvalidBatch();
    }
}
