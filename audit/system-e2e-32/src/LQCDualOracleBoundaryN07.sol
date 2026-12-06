// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice ISOLATED INTEGRATION CANDIDATE. Not a Futures execution or activation contract.
/// @dev The verifier must be an authentic, independently verified Pyth Lazer deployment.
interface IPythLazerN07 {
    function verification_fee() external view returns (uint256);
    function version() external view returns (string memory);
    function getTrustedSignerExpiry(address signer) external view returns (uint256);
    function isValidSigner(address signer) external view returns (bool);
    function verifyUpdate(bytes calldata signedUpdate) external payable returns (bytes memory payload, address signer);
}

/// @notice A separately reviewed decoder of the exact authenticated Pyth Lazer payload.
/// @dev Returns price in 18 decimals, and publish timestamp in UNIX microseconds.
interface IPythLazerPayloadDecoderN07 {
    function decodeVerifiedBtcUsdUs(bytes calldata payload, uint32 expectedFeedId)
        external view returns (uint256 price18, uint256 publishTimeUs);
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

    error InvalidObservation();
    error ObservationUnavailable();
    error VerificationPolicyChanged();
    error InvalidPythSignature();
    error PythVerificationMismatch();

    struct PythPolicy {
        address implementation;
        bytes32 implementationCodeHash;
        bytes32 versionHash;
        address signer;
        uint256 signerExpiry;
        uint256 fee;
        address observer;
    }

    uint256 public constant MAX_OBSERVATION_AGE = 30;
    uint32 private constant PYTH_EVM_MAGIC = 706910618;
    uint256 private constant SECP256K1_HALF_ORDER =
        0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    address public immutable expectedImplementation;
    bytes32 public immutable expectedImplementationHash;
    address public immutable pythSigner;
    uint256 public immutable pythSignerExpiry;
    bytes32 public immutable pythVersionHash;
    uint256 public immutable pythFee;
    address public immutable implementationObserver;
    bytes32 public immutable implementationPolicyHash;

    uint256 public observationNonce;
    uint256 public observationBlock;
    uint256 public observationUntil;
    bool public verifierRetired;

    event ImplementationObserved(uint256 indexed nonce, uint256 indexed blockNumber, uint256 validUntil);
    event VerifierRetired(uint256 indexed nonce, address reportedImplementation, bytes32 reportedCodeHash, bytes32 reportedPolicy);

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

    bytes4 private constant READ_REDSTONE = bytes4(keccak256("readAuthenticatedBtcUsdMs()"));

    constructor(
        uint256 chainId_, uint32 pythFeedId_, address pythVerifier_, address pythDecoder_,
        address redstoneConsumer_, uint256 maxAge_, uint256 maxSkew_, uint256 maxDeviationBps_, PythPolicy memory policy
    ) {
        if (chainId_ == 0 || chainId_ != block.chainid || pythFeedId_ == 0 ||
            maxAge_ == 0 || maxAge_ > MAX_ALLOWED_AGE ||
            maxSkew_ > MAX_ALLOWED_SKEW || maxDeviationBps_ > MAX_ALLOWED_DEVIATION_BPS ||
            pythVerifier_ == address(0) || pythDecoder_ == address(0) || redstoneConsumer_ == address(0) ||
            pythVerifier_ == pythDecoder_ || pythVerifier_ == redstoneConsumer_ ||
            pythDecoder_ == redstoneConsumer_ || pythVerifier_.code.length == 0 ||
            pythDecoder_.code.length == 0 || redstoneConsumer_.code.length == 0 ||
            policy.implementation == pythVerifier_ || policy.implementation.code.length == 0 ||
            policy.implementation.codehash != policy.implementationCodeHash ||
            policy.signer == address(0) || policy.signerExpiry <= block.timestamp || policy.versionHash == bytes32(0) ||
            policy.observer == address(0) || policy.observer == pythVerifier_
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
        expectedImplementation = policy.implementation;
        expectedImplementationHash = policy.implementationCodeHash;
        pythSigner = policy.signer;
        pythSignerExpiry = policy.signerExpiry;
        pythVersionHash = policy.versionHash;
        pythFee = policy.fee;
        implementationObserver = policy.observer;
        implementationPolicyHash = keccak256(abi.encode(block.chainid, address(this), pythVerifier_,
            policy.implementation, policy.implementationCodeHash, policy.versionHash, policy.signer,
            policy.signerExpiry, policy.fee));
    }

    /// @notice The observer reads the proxy's EIP-1967 slot off-chain at the stated block.
    /// @dev EVM contracts cannot read that slot on another account. A reported mismatch permanently
    ///      retires this Boundary. Expiry stops verification when independent monitoring is unavailable.
    function observeImplementation(
        uint256 expectedNonce, uint256 observedBlock, bytes32 observedBlockHash, uint256 observedAt,
        address implementation, bytes32 codeHash, bytes32 policyHash
    ) external {
        if (msg.sender != implementationObserver || verifierRetired || expectedNonce != observationNonce ||
            observedBlock <= observationBlock || observedBlock >= block.number || observedBlockHash == bytes32(0) ||
            blockhash(observedBlock) != observedBlockHash || observedAt > block.timestamp ||
            block.timestamp - observedAt >= MAX_OBSERVATION_AGE) revert InvalidObservation();
        ++observationNonce;
        observationBlock = observedBlock;
        if (implementation != expectedImplementation || codeHash != expectedImplementationHash ||
            policyHash != implementationPolicyHash) {
            verifierRetired = true;
            observationUntil = 0;
            emit VerifierRetired(expectedNonce, implementation, codeHash, policyHash);
            return;
        }
        observationUntil = observedAt + MAX_OBSERVATION_AGE;
        emit ImplementationObserved(expectedNonce, observedBlock, observationUntil);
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
        if (verifierRetired || observationUntil <= block.timestamp) revert ObservationUnavailable();
        if (expectedImplementation.codehash != expectedImplementationHash) revert CodeChanged();
        IPythLazerN07 verifier = IPythLazerN07(pythVerifier);
        if (block.timestamp >= pythSignerExpiry || !verifier.isValidSigner(pythSigner) ||
            verifier.getTrustedSignerExpiry(pythSigner) != pythSignerExpiry ||
            keccak256(bytes(verifier.version())) != pythVersionHash || verifier.verification_fee() != pythFee)
            revert VerificationPolicyChanged();
        if (msg.value != pythFee) revert BadFee();

        bytes32 signedPayloadHash = _verifyPythSignature(pythSignedUpdate);
        (bytes memory authenticatedPayload, address returnedSigner) =
            verifier.verifyUpdate{value: pythFee}(pythSignedUpdate);
        if (returnedSigner != pythSigner || keccak256(authenticatedPayload) != signedPayloadHash)
            revert PythVerificationMismatch();
        (uint256 pythPrice, uint256 pythTimeUs) =
            IPythLazerPayloadDecoderN07(pythDecoder).decodeVerifiedBtcUsdUs(authenticatedPayload, pythBtcFeedId);

        // The RedStone payload MUST reach its consumer in the same call's msg.data.
        // This external staticcall cannot mutate downstream state.
        bytes memory callData = bytes.concat(abi.encodeWithSelector(READ_REDSTONE), redstoneSignedSuffix);
        (bool ok, bytes memory result) = redstoneConsumer.staticcall(callData);
        if (!ok || result.length != 64) revert RedStoneCallFailed();
        (uint256 referencePrice, uint256 referenceTimeMs) = abi.decode(result, (uint256, uint256));

        uint256 nowUs = block.timestamp * 1_000_000;
        _checkQuote(pythPrice, pythTimeUs, nowUs, 1_000_000);
        // Bound the native RedStone value before scaling, including malformed uint256 input.
        _checkQuote(referencePrice, referenceTimeMs, block.timestamp * 1000, 1000);
        uint256 referenceTimeUs = referenceTimeMs * 1000;
        uint256 skewUs = pythTimeUs > referenceTimeUs ?
            pythTimeUs - referenceTimeUs : referenceTimeUs - pythTimeUs;
        if (skewUs > maxSkew * 1_000_000) revert TimestampMismatch();
        uint256 delta = pythPrice > referencePrice ? pythPrice - referencePrice : referencePrice - pythPrice;
        // Division-first avoids overflow from delta * 10000.
        // Any mismatch greater than the ceiling must revert.
        if (delta > (referencePrice / 10_000) * maxDeviationBps +
            ((referencePrice % 10_000) * maxDeviationBps) / 10_000) revert PriceDeviation();
        // Return ONLY an observation; no approval or state mutation follows.
        return (pythPrice, pythTimeUs / 1_000_000, referenceTimeMs / 1000);
    }

    // Independently enforce the reviewed signer and signed bytes even if a proxy
    // upgrade has occurred since the last independent observation.
    function _verifyPythSignature(bytes calldata update) private view returns (bytes32 digest) {
        if (update.length < 71 || uint32(bytes4(update[:4])) != PYTH_EVM_MAGIC ||
            update.length != 71 + uint256(uint16(bytes2(update[69:71])))) revert InvalidPythSignature();
        bytes32 r = bytes32(update[4:36]);
        bytes32 s = bytes32(update[36:68]);
        uint8 parity = uint8(update[68]);
        if (parity > 1 || uint256(s) > SECP256K1_HALF_ORDER) revert InvalidPythSignature();
        digest = keccak256(update[71:]);
        if (ecrecover(digest, parity + 27, r, s) != pythSigner) revert InvalidPythSignature();
    }

    function _checkQuote(uint256 price, uint256 publishTime, uint256 nowInUnit, uint256 unitsPerSecond) private view {
        if (price == 0) revert InvalidPrice();
        if (publishTime == 0 || publishTime > nowInUnit ||
            nowInUnit - publishTime > maxAge * unitsPerSecond) revert StalePrice();
    }
}
