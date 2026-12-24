// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Requires a reviewed immutable checkout of the official Pyth Lazer SDK.
import {PythLazerLib} from "pyth-lazer/PythLazerLib.sol";
import {PythLazerStructs} from "pyth-lazer/PythLazerStructs.sol";

/// @notice Decodes ONLY payload bytes returned by an independently authenticated
///         Pyth Lazer verifyUpdate call in the same transaction.
/// @dev This decoder does NOT verify signatures. Never expose its result as a
///      trusted quote without the verifier call enforced by the same entrypoint.
contract LQCPythLazerBtcDecoderN08 {
    error InvalidFeed();
    error InvalidChannel();
    error InvalidTimestamp();
    error InvalidExponent();
    error InvalidPrice();
    error DuplicateFeed();
    error StaleFeedPrice();

    PythLazerStructs.Channel public immutable expectedChannel;
    uint256 public constant MAX_AGE_SECONDS = 120;

    constructor(PythLazerStructs.Channel channel_) {
        if (channel_ == PythLazerStructs.Channel.Invalid) revert InvalidChannel();
        expectedChannel = channel_;
    }

    function decodeVerifiedBtcUsd(bytes calldata verifiedPayload, uint32 expectedFeedId)
        external view returns (uint256 price18, uint256 publishTimeSeconds)
    {
        uint256 publishTimeUs;
        (price18, publishTimeUs) = _decode(verifiedPayload, expectedFeedId);
        publishTimeSeconds = publishTimeUs / 1_000_000;
    }

    function decodeVerifiedBtcUsdUs(bytes calldata verifiedPayload, uint32 expectedFeedId)
        external view returns (uint256 price18, uint256 publishTimeUs)
    {
        return _decode(verifiedPayload, expectedFeedId);
    }

    function _decode(bytes calldata verifiedPayload, uint32 expectedFeedId)
        private view returns (uint256 price18, uint256 feedPublishUs)
    {
        if (expectedFeedId == 0) revert InvalidFeed();
        PythLazerStructs.Update memory update = PythLazerLib.parseUpdateFromPayload(verifiedPayload);
        if (update.channel != expectedChannel) revert InvalidChannel();
        uint256 timestampUs = uint256(update.timestamp);
        if (timestampUs == 0 || timestampUs > block.timestamp * 1_000_000) revert InvalidTimestamp();
        // Compare microseconds exactly; rounding to seconds alone risks a boundary bypass.
        if (block.timestamp > MAX_AGE_SECONDS &&
            timestampUs < (block.timestamp - MAX_AGE_SECONDS) * 1_000_000) revert InvalidTimestamp();

        bool found;
        for (uint256 i; i < update.feeds.length; ++i) {
            PythLazerStructs.Feed memory feed = update.feeds[i];
            if (PythLazerLib.getFeedId(feed) != expectedFeedId) continue;
            if (found) revert DuplicateFeed();
            found = true;
            if (!PythLazerLib.hasPrice(feed) || !PythLazerLib.hasExponent(feed)) revert InvalidPrice();
            // A fresh envelope timestamp does NOT prove that BTC price updated.
            // Pyth Pro may carry forward the last feed value.
            if (!PythLazerLib.hasFeedUpdateTimestamp(feed)) revert StaleFeedPrice();
            uint256 feedTimestampUs = uint256(PythLazerLib.getFeedUpdateTimestamp(feed));
            feedPublishUs = feedTimestampUs;
            if (feedTimestampUs == 0 || feedTimestampUs > timestampUs ||
                feedTimestampUs > block.timestamp * 1_000_000 ||
                (block.timestamp > MAX_AGE_SECONDS &&
                 feedTimestampUs < (block.timestamp - MAX_AGE_SECONDS) * 1_000_000)) {
                revert StaleFeedPrice();
            }
            int64 rawPrice = PythLazerLib.getPrice(feed);
            int16 exponent = PythLazerLib.getExponent(feed);
            if (rawPrice <= 0) revert InvalidPrice();
            // Constrain scaling to audited BTC quote conventions. Exponents outside
            // this policy are rejected, not silently truncated.
            if (exponent < -18 || exponent > 18) revert InvalidExponent();
            uint256 scale = uint256(int256(exponent) + 18);
            price18 = uint256(uint64(rawPrice)) * (10 ** scale);
            if (price18 == 0) revert InvalidPrice();
        }
        if (!found) revert InvalidFeed();
        // Use the BTC feed's actual update time, not the newer envelope time.
    }
}
