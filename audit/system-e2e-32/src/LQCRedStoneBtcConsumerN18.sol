// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LQCRedStoneBtcConsumerN08} from "./LQCRedStoneBtcConsumerN08.sol";
import {RedstoneConsumerBase} from "redstone-contracts/core/RedstoneConsumerBase.sol";
import {PrimaryProdDataServiceConsumerBase} from "redstone-contracts/data-services/PrimaryProdDataServiceConsumerBase.sol";

/// @notice Isolated candidate for the official primary-prod BTC data package.
/// @dev The configuration digest is a reference to external evidence, not an approval.
/// Price normalization requires independently evidenced source precision.
contract LQCRedStoneBtcConsumerN18 is LQCRedStoneBtcConsumerN08, PrimaryProdDataServiceConsumerBase {
    error WrongChain();
    error MissingPolicyEvidence();

    uint256 public immutable expectedChainId;
    bytes32 public immutable policyEvidenceHash;

    constructor(uint256 chainId_, uint8 sourceDecimals_, bytes32 policyEvidenceHash_)
        LQCRedStoneBtcConsumerN08(bytes32("BTC"), sourceDecimals_)
    {
        if ((chainId_ != 97 && chainId_ != 917001) || block.chainid != chainId_) revert WrongChain();
        if (policyEvidenceHash_ == bytes32(0)) revert MissingPolicyEvidence();
        expectedChainId = chainId_;
        policyEvidenceHash = policyEvidenceHash_;
    }

    function getDataServiceId() public view
        override(RedstoneConsumerBase, PrimaryProdDataServiceConsumerBase) returns (string memory)
    {
        return PrimaryProdDataServiceConsumerBase.getDataServiceId();
    }

    function getUniqueSignersThreshold() public view
        override(RedstoneConsumerBase, PrimaryProdDataServiceConsumerBase) returns (uint8)
    {
        return PrimaryProdDataServiceConsumerBase.getUniqueSignersThreshold();
    }

    function getAuthorisedSignerIndex(address signer) public view
        override(RedstoneConsumerBase, PrimaryProdDataServiceConsumerBase) returns (uint8)
    {
        return PrimaryProdDataServiceConsumerBase.getAuthorisedSignerIndex(signer);
    }

    function validateTimestamp(uint256 timestampMs) public view override {
        if (block.chainid != expectedChainId) revert WrongChain();
        uint256 nowMs = block.timestamp * 1000;
        if (timestampMs == 0 || timestampMs > nowMs || nowMs - timestampMs > 120_000) {
            revert InvalidTimestamp();
        }
    }
}
