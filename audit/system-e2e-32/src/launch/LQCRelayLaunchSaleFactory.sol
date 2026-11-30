// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCLaunchSaleFactory} from "./LQCLaunchSaleFactory.sol";
import {LQCLaunchProjectRegistry} from "../launch-creator/LQCLaunchProjectRegistry.sol";

interface ILegacyLaunchFactory {
    function projectRegistry() external view returns (address);
    function projectDisabled(uint256 projectId) external view returns (bool);
    function sales(uint256 projectId) external view returns (address);
}

/// @notice Reuses the existing registry and hands off only projects with no legacy sale.
contract LQCRelayLaunchSaleFactory is LQCLaunchSaleFactory {
    ILegacyLaunchFactory public immutable legacyFactory;
    bytes32 public immutable legacyRuntimeHash;
    error ProjectHandoffRequired();
    error IndependentApprovalRequired();

    constructor(LQCLaunchProjectRegistry registry, ILegacyLaunchFactory legacy)
        LQCLaunchSaleFactory(registry)
    {
        if (address(legacy).code.length == 0 || legacy.projectRegistry() != address(registry)) revert InvalidProject();
        legacyFactory = legacy;
        legacyRuntimeHash = address(legacy).codehash;
    }

    /// @notice Resolve the original policy for legacy sales and the current Factory for new sales.
    function resolveSale(uint256 projectId) external view returns (address sale, address factory) {
        _checkLegacy();
        sale = legacyFactory.sales(projectId);
        if (sale != address(0)) return (sale,address(legacyFactory));
        sale = address(sales[projectId]);
        if (sale != address(0)) return (sale,address(this));
    }

    function _checkSaleFactory(uint256 projectId) internal view override {
        address approver = projectRegistry.approver();
        if (approver == address(0) || approver == projectRegistry.reviewer() ||
            projectRegistry.recommendedDecision(projectId) != 1 || projectRegistry.saleOperator(projectId) == address(0)) {
            revert IndependentApprovalRequired();
        }
        _checkLegacy();
        if (recoveryRelay == address(0) || !legacyFactory.projectDisabled(projectId) ||
            legacyFactory.sales(projectId) != address(0)) revert ProjectHandoffRequired();
    }

    function _checkLegacy() private view {
        if (address(legacyFactory).codehash != legacyRuntimeHash) revert ProjectHandoffRequired();
    }
}
