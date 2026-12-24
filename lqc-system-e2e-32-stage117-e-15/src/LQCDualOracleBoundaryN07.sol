// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice ISOLATED INTEGRATION CANDIDATE. Not a Futures execution or activation contract.
/// @dev The verifier must be an authentic, independently verified Pyth Lazer deployment.
interface IPythLazerN07 {
    function verification_fee() external view returns (uint256);
    function verifyUpdate(bytes calldata signedUpdate) external payable returns (bytes memory payload, address signer);
}

/// @notice A separately reviewed decoder of the exact authenticated Pyth Lazer payload.
/// @dev Returns price in 18 decimals, and publish timestamp in UNIX seconds.
///      Implementation NOT supplied by this package; cannot be production enabled without it.
interface IPythLazerPayloadDecoderN07 {
    function decodeVerifiedBtcUsd(bytes calldata payload, uint32 expectedFeedId)
        external view returns (uint256 price18, uint256 publishTimeSeconds);
}

/// @notice Calls RedStone consumer with its signed payload appended to THE CONSUMER'S calldata.
/// @dev Strictly a read-only price comparison gate. Does not authorize Futures activation.
contract LQCDualOracleBoundaryN07 {
    error InvalidConfig();
    error WrongChain();
    error CodeChanged();
    error BadFee();
    error InvalidPrice();
    error StalePrice();
    error TimestampMismatch();
    error PriceDeviation();
    error RedStoneCallFailed();

    uint256 public immutable expectedChainId;
    uint32 public immutable pythBtcFeedId;
    address public immutable pythVerifier;
    address public immutable pythDecoder;
    address public immutable redstoneConsumer;
    bytes32 public immutable pythVerifierHash;
    bytes32 public immutable pythDecoderHash;
    bytes32 public immutable redstoneConsumerHash;

    // Immutable safety ceiling; deployment governance may select *stricter* values.
    uint256 public constant MAX_ALLOWED_AGE = 120;
    uint256 public constant MAX_ALLOWED_SKEW = 30;
    uint256 public constant MAX_ALLOWED_DEVIATION_BPS = 500;
    uint256 public immutable maxAge;
    uint256 public immutable maxSkew;
    uint256 public immutable maxDeviationBps;

    bytes4 private constant READ_REDSTONE = bytes4(keccak256("readAuthenticatedBtcUsd()"));

    constructor(
        uint256 chainId_, uint32 pythFeedId_, address pythVerifier_, address pythDecoder_,
        address redstoneConsumer_, uint256 maxAge_, uint256 maxSkew_, uint256 maxDeviationBps_
    ) {
        if (chainId_ == 0 || chainId_ != block.chainid || pythFeedId_ == 0 ||
            maxAge_ == 0 || maxAge_ > MAX_ALLOWED_AGE ||
            maxSkew_ > MAX_ALLOWED_SKEW || maxDeviationBps_ > MAX_ALLOWED_DEVIATION_BPS ||
            pythVerifier_ == address(0) || pythDecoder_ == address(0) || redstoneConsumer_ == address(0) ||
            pythVerifier_ == pythDecoder_ || pythVerifier_ == redstoneConsumer_ ||
            pythDecoder_ == redstoneConsumer_ || pythVerifier_.code.length == 0 ||
            pythDecoder_.code.length == 0 || redstoneConsumer_.code.length == 0
        ) revert InvalidConfig();
        expectedChainId = chainId_;
        pythBtcFeedId = pythFeedId_;
        pythVerifier = pythVerifier_;
        pythDecoder = pythDecoder_;
        redstoneConsumer = redstoneConsumer_;
        pythVerifierHash = pythVerifier_.codehash;
        pythDecoderHash = pythDecoder_.codehash;
        redstoneConsumerHash = redstoneConsumer_.codehash;
        maxAge = maxAge_;
        maxSkew = maxSkew_;
        maxDeviationBps = maxDeviationBps_;
    }

    /// @notice Authentication occurs atomically in this transaction, never from cached eth_call values.
    /// @dev Pyth fee is paid to the verifier. No Futures state is mutated by this contract.
    ///      redstoneSignedSuffix must contain a COMPLETE authentic RedStone data payload.
    function verifyBtcUsd(bytes calldata pythSignedUpdate, bytes calldata redstoneSignedSuffix)
        external payable returns (uint256 agreedPrice18, uint256 pythTime, uint256 redstoneTime)
    {
        if (block.chainid != expectedChainId) revert WrongChain();
        if (pythVerifier.codehash != pythVerifierHash ||
            pythDecoder.codehash != pythDecoderHash ||
            redstoneConsumer.codehash != redstoneConsumerHash) revert CodeChanged();
        uint256 fee = IPythLazerN07(pythVerifier).verification_fee();
        if (msg.value != fee) revert BadFee();

        // Pyth authenticator is the ONLY source of data accepted by the decoder.
        (bytes memory authenticatedPayload,) = IPythLazerN07(pythVerifier).verifyUpdate{value: fee}(pythSignedUpdate);
        (uint256 pythPrice, uint256 pythTimestamp) =
            IPythLazerPayloadDecoderN07(pythDecoder).decodeVerifiedBtcUsd(authenticatedPayload, pythBtcFeedId);

        // The RedStone payload MUST reach its consumer in the same call's msg.data.
        // This external staticcall cannot mutate downstream state.
        bytes memory callData = bytes.concat(abi.encodeWithSelector(READ_REDSTONE), redstoneSignedSuffix);
        (bool ok, bytes memory result) = redstoneConsumer.staticcall(callData);
        if (!ok || result.length != 64) revert RedStoneCallFailed();
        (uint256 referencePrice, uint256 referenceTimestamp) = abi.decode(result, (uint256, uint256));

        _checkQuote(pythPrice, pythTimestamp);
        _checkQuote(referencePrice, referenceTimestamp);
        uint256 skew = pythTimestamp > referenceTimestamp ?
            pythTimestamp - referenceTimestamp : referenceTimestamp - pythTimestamp;
        if (skew > maxSkew) revert TimestampMismatch();
        uint256 delta = pythPrice > referencePrice ? pythPrice - referencePrice : referencePrice - pythPrice;
        // Division-first avoids overflow from delta * 10000.
        // Any mismatch greater than the ceiling must revert.
        if (delta > (referencePrice / 10_000) * maxDeviationBps +
            ((referencePrice % 10_000) * maxDeviationBps) / 10_000) revert PriceDeviation();
        // Return ONLY an observation; no approval or state mutation follows.
        return (pythPrice, pythTimestamp, referenceTimestamp);
    }

    function _checkQuote(uint256 price, uint256 publishTime) private view {
        if (price == 0) revert InvalidPrice();
        if (publishTime == 0 || publishTime > block.timestamp ||
            block.timestamp - publishTime > maxAge) revert StalePrice();
    }
}
