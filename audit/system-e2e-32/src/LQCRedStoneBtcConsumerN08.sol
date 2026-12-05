// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {RedstoneConsumerNumericBase} from "redstone/RedstoneConsumerNumericBase.sol";

/// @notice Candidate consumer. Not production-ready until verified signer set,
///         quorum, feed units and provider service have been independently pinned.
/// @dev Example is intentionally abstract: MUST supply immutable approved signer
///      mapping and threshold in the concrete derived implementation.
abstract contract LQCRedStoneBtcConsumerN08 is RedstoneConsumerNumericBase {
    bytes32 public immutable btcUsdFeedId;
    uint8 public immutable sourceDecimals;
    uint256 public constant MAX_AGE_SECONDS = 120;

    error InvalidFeed();
    error InvalidDecimals();
    error InvalidTimestamp();
    error InvalidPrice();

    constructor(bytes32 feedId_, uint8 sourceDecimals_) {
        if (feedId_ == bytes32(0)) revert InvalidFeed();
        if (sourceDecimals_ > 18) revert InvalidDecimals();
        btcUsdFeedId = feedId_;
        sourceDecimals = sourceDecimals_;
    }

    /// @dev Caller must append an authentic complete RedStone signed suffix.
    ///      sourceDecimals must be independently confirmed for the selected service;
    ///      this contract normalizes the unsigned RedStone integer to 18 decimals.
    function readAuthenticatedBtcUsd() external view returns (uint256 price18, uint256 timestampSeconds) {
        uint256 timestampMs;
        (price18, timestampMs) = _readAuthenticatedBtcUsd();
        timestampSeconds = timestampMs / 1000;
    }

    function readAuthenticatedBtcUsdMs() external view returns (uint256 price18, uint256 timestampMs) {
        return _readAuthenticatedBtcUsd();
    }

    function _readAuthenticatedBtcUsd() private view returns (uint256 price18, uint256 timestampMs) {
        bytes32[] memory ids = new bytes32[](1);
        ids[0] = btcUsdFeedId;
        uint256[] memory values;
        (values, timestampMs) = getOracleNumericValuesAndTimestampFromTxMsg(ids);
        validateTimestamp(timestampMs);  // provider default; not a replacement for our ceiling
        if (values.length != 1 || values[0] == 0) revert InvalidPrice();
        if (timestampMs == 0 || timestampMs > block.timestamp * 1000) revert InvalidTimestamp();
        if (block.timestamp > MAX_AGE_SECONDS &&
            timestampMs < (block.timestamp - MAX_AGE_SECONDS) * 1000) revert InvalidTimestamp();
        price18 = values[0] * (10 ** uint256(18 - sourceDecimals));
    }
}
