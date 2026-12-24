// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface IPythProVerifier {
    function verification_fee() external view returns (uint256);
    function version() external view returns (string memory);
    function getTrustedSignerExpiry(address signer) external view returns (uint256);
    function isValidSigner(address signer) external view returns (bool);
    function verifyUpdate(bytes calldata message) external payable returns (bytes memory payload, address signer);
}

interface IPinnedReference {
    function aggregator() external view returns (address);
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

/// @notice Single-asset Lending Oracle candidate with an immutable approval policy.
contract LQCLendingOracleManagerV2 {
    error InvalidConfiguration();
    error Unauthorized();
    error Unavailable();
    error InvalidObservation();
    error InvalidSignature();
    error InvalidPayload();
    error InvalidPrice();
    error StalePrice();
    error DivergingPrices();
    error UnsupportedAsset();

    uint256 public constant MAX_AGE_SECONDS = 120;
    uint256 public constant MAX_SKEW_SECONDS = 30;
    uint256 public constant MAX_OBSERVATION_SECONDS = 30;
    uint256 public constant MAX_DEVIATION_BPS = 500;
    uint256 private constant US = 1_000_000;
    uint256 private constant HALF_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    uint32 private constant EVM_MAGIC = 706910618;
    uint32 private constant PAYLOAD_MAGIC = 2479346549;
    uint256 private constant SIGNED_HEADER_BYTES = 71;
    uint256 private constant PAYLOAD_BYTES = 49;

    struct Roles {
        address administrator;
        address oracleGuardian;
        address marketGuardian;
        address observer;
        address secondObserver;
    }
    struct PythPolicy {
        IPythProVerifier verifier;
        address implementation;
        bytes32 implementationHash;
        bytes32 versionHash;
        address signer;
        uint64 signerExpiry;
        uint96 fee;
    }
    struct ReferencePolicy {
        IPinnedReference feed;
        address aggregator;
        bytes32 aggregatorHash;
        uint8 decimals;
    }
    struct MarketPolicy {
        address asset;
        uint32 feedId;
        uint8 channel;
        uint16 confidenceBps;
        uint16 deviationBps;
    }
    struct Quote {
        uint128 price;
        uint128 confidence;
        uint64 timeUs;
    }

    address public immutable administrator;
    address public immutable oracleGuardian;
    address public immutable marketGuardian;
    address public immutable observer;
    address public immutable secondObserver;
    IPythProVerifier public immutable verifier;
    address public immutable implementation;
    bytes32 public immutable implementationHash;
    bytes32 public immutable verifierHash;
    bytes32 public immutable versionHash;
    address public immutable signer;
    uint64 public immutable signerExpiry;
    uint96 public immutable fee;
    IPinnedReference public immutable referenceFeed;
    address public immutable referenceAggregator;
    bytes32 public immutable referenceAggregatorHash;
    bytes32 public immutable referenceFeedHash;
    uint8 public immutable referenceDecimals;
    address public immutable asset;
    bytes32 public immutable assetHash;
    uint32 public immutable feedId;
    uint8 public immutable channel;
    uint16 public immutable confidenceBps;
    uint16 public immutable deviationBps;
    bytes32 public immutable policyHash;

    uint64 public observationBlock;
    uint64 public observationUntil;
    uint64 public pendingObservationBlock;
    uint64 public pendingObservationUntil;
    address public pendingObserver;
    bool public enabled;
    bool public retired;
    uint256 private updating;
    Quote public quote;

    event ObservationProposed(uint64 indexed blockNumber, address indexed witness, uint64 validUntil);
    event Observed(uint64 indexed blockNumber, uint64 validUntil);
    event Retired();
    event Enabled();
    event PriceAccepted(uint64 indexed feedTimeUs, uint128 price, uint128 confidence);

    constructor(Roles memory roles, PythPolicy memory pyth, ReferencePolicy memory ref, MarketPolicy memory market) {
        address[5] memory authorities = [roles.administrator, roles.oracleGuardian, roles.marketGuardian, roles.observer, roles.secondObserver];
        for (uint256 i; i < authorities.length; ++i) {
            if (authorities[i] == address(0)) revert InvalidConfiguration();
            for (uint256 j; j < i; ++j)
                if (authorities[j] == authorities[i]) revert InvalidConfiguration();
        }
        if (address(pyth.verifier).code.length == 0 || pyth.implementation.code.length == 0 ||
            pyth.implementation == address(pyth.verifier) || pyth.implementation.codehash != pyth.implementationHash ||
            pyth.signer == address(0) || pyth.signerExpiry <= block.timestamp || pyth.versionHash == bytes32(0) ||
            address(ref.feed).code.length == 0 || address(ref.feed) == address(pyth.verifier) ||
            ref.aggregator.code.length == 0 || ref.aggregator.codehash != ref.aggregatorHash ||
            ref.decimals > 18 || ref.feed.aggregator() != ref.aggregator || ref.feed.decimals() != ref.decimals ||
            market.asset.code.length == 0 || market.feedId == 0 || market.channel == 0 || market.channel > 4 ||
            market.confidenceBps == 0 || market.confidenceBps > MAX_DEVIATION_BPS ||
            market.deviationBps == 0 || market.deviationBps > MAX_DEVIATION_BPS) revert InvalidConfiguration();

        administrator = roles.administrator;
        oracleGuardian = roles.oracleGuardian;
        marketGuardian = roles.marketGuardian;
        observer = roles.observer;
        secondObserver = roles.secondObserver;
        verifier = pyth.verifier;
        implementation = pyth.implementation;
        implementationHash = pyth.implementationHash;
        verifierHash = address(pyth.verifier).codehash;
        versionHash = pyth.versionHash;
        signer = pyth.signer;
        signerExpiry = pyth.signerExpiry;
        fee = pyth.fee;
        referenceFeed = ref.feed;
        referenceAggregator = ref.aggregator;
        referenceAggregatorHash = ref.aggregatorHash;
        referenceFeedHash = address(ref.feed).codehash;
        referenceDecimals = ref.decimals;
        asset = market.asset;
        assetHash = market.asset.codehash;
        feedId = market.feedId;
        channel = market.channel;
        confidenceBps = market.confidenceBps;
        deviationBps = market.deviationBps;
        policyHash = keccak256(abi.encode(block.chainid, address(this), roles, pyth, ref, market,
            verifierHash, referenceFeedHash, assetHash));
    }

    /// @dev Each witness independently checks the foreign proxy slot and finality. The
    ///      earlier expiry controls a matching observation, and a single witness can retire.
    function observe(uint64 height, bytes32 hash, uint64 observedAt, address observedImplementation,
        bytes32 observedCodeHash, bytes32 observedPolicy) external {
        if (msg.sender != observer && msg.sender != secondObserver) revert Unauthorized();
        if (retired || height <= observationBlock || height >= block.number || hash == bytes32(0) ||
            blockhash(height) != hash || observedAt > block.timestamp ||
            block.timestamp - observedAt >= MAX_OBSERVATION_SECONDS) revert InvalidObservation();
        if (observedImplementation != implementation || observedCodeHash != implementationHash ||
            observedPolicy != policyHash) {
            _retire();
            return;
        }
        uint64 validUntil = observedAt + uint64(MAX_OBSERVATION_SECONDS);
        if (height > pendingObservationBlock) {
            pendingObservationBlock = height;
            pendingObservationUntil = validUntil;
            pendingObserver = msg.sender;
            emit ObservationProposed(height, msg.sender, validUntil);
            return;
        }
        if (height != pendingObservationBlock || msg.sender == pendingObserver ||
            pendingObservationUntil <= block.timestamp) revert InvalidObservation();
        observationBlock = height;
        observationUntil = validUntil < pendingObservationUntil ? validUntil : pendingObservationUntil;
        pendingObservationBlock = 0;
        pendingObservationUntil = 0;
        pendingObserver = address(0);
        emit Observed(height, observationUntil);
    }

    function activate() external {
        if (msg.sender != administrator) revert Unauthorized();
        if (enabled) revert Unavailable();
        _checkPolicy();
        _compare(quote);
        enabled = true;
        emit Enabled();
    }

    function retire() external {
        if (msg.sender != oracleGuardian && msg.sender != administrator) revert Unauthorized();
        _retire();
    }

    function _retire() private {
        retired = true;
        observationUntil = 0;
        pendingObservationBlock = 0;
        pendingObservationUntil = 0;
        pendingObserver = address(0);
        emit Retired();
    }

    function update(bytes calldata signedUpdate) external payable {
        if (updating != 0) revert Unavailable();
        updating = 1;
        _checkPolicy();
        if (msg.value != fee) revert InvalidConfiguration();
        bytes32 digest = _recover(signedUpdate);
        (bytes memory payload, address returnedSigner) = verifier.verifyUpdate{value: fee}(signedUpdate);
        if (returnedSigner != signer || keccak256(payload) != digest) revert InvalidSignature();
        Quote memory next = _decode(signedUpdate[SIGNED_HEADER_BYTES:]);
        if (next.timeUs <= quote.timeUs) revert StalePrice();
        _compare(next);
        quote = next;
        updating = 0;
        emit PriceAccepted(next.timeUs, next.price, next.confidence);
    }

    function getPrices(address requested) external view returns (uint256 collateralPrice, uint256 debtPrice) {
        if (requested != asset) revert UnsupportedAsset();
        if (!enabled) revert Unavailable();
        _checkPolicy();
        return _compare(quote);
    }

    function _checkPolicy() private view {
        if (retired || observationUntil <= block.timestamp ||
            address(verifier).codehash != verifierHash || implementation.codehash != implementationHash ||
            asset.codehash != assetHash || uint256(signerExpiry) <= block.timestamp ||
            !verifier.isValidSigner(signer) || verifier.getTrustedSignerExpiry(signer) != signerExpiry ||
            keccak256(bytes(verifier.version())) != versionHash || verifier.verification_fee() != fee) revert Unavailable();
    }

    function _recover(bytes calldata message) private view returns (bytes32 digest) {
        if (message.length != SIGNED_HEADER_BYTES + PAYLOAD_BYTES ||
            uint32(bytes4(message[:4])) != EVM_MAGIC ||
            uint16(bytes2(message[69:71])) != PAYLOAD_BYTES) revert InvalidPayload();
        bytes32 s = bytes32(message[36:68]);
        uint8 recovery = uint8(message[68]);
        if (recovery > 1 || uint256(s) > HALF_ORDER) revert InvalidSignature();
        digest = keccak256(message[SIGNED_HEADER_BYTES:]);
        if (ecrecover(digest, recovery + 27, bytes32(message[4:36]), s) != signer) revert InvalidSignature();
    }

    // Pyth EVM big-endian payload with one feed and exactly these four properties.
    function _decode(bytes calldata payload) private view returns (Quote memory next) {
        if (uint32(bytes4(payload[:4])) != PAYLOAD_MAGIC || uint8(payload[12]) != channel ||
            uint8(payload[13]) != 1 || uint32(bytes4(payload[14:18])) != feedId ||
            uint8(payload[18]) != 4) revert InvalidPayload();
        uint64 publishUs = uint64(bytes8(payload[4:12]));
        int64 rawPrice;
        int16 exponent;
        int64 rawConfidence;
        uint256 seen;
        uint256 at = 19;
        for (uint256 i; i < 4; ++i) {
            uint8 field = uint8(payload[at++]);
            uint256 mask = uint256(1) << field;
            if ((seen & mask) != 0) revert InvalidPayload();
            seen |= mask;
            if (field == 4) {
                exponent = int16(uint16(bytes2(payload[at:at + 2])));
                at += 2;
                continue;
            }
            uint64 word = uint64(bytes8(payload[at:at + 8]));
            if (field == 0) rawPrice = int64(word);
            else if (field == 5) rawConfidence = int64(word);
            else if (field == 12) next.timeUs = word;
            else revert InvalidPayload();
            at += 8;
        }
        if (at != PAYLOAD_BYTES || seen != ((1 << 0) | (1 << 4) | (1 << 5) | (1 << 12))) revert InvalidPayload();
        uint256 nowUs = block.timestamp * US;
        if (publishUs > nowUs || next.timeUs > publishUs || !_fresh(next.timeUs, nowUs)) revert StalePrice();
        if (rawPrice <= 0 || rawConfidence <= 0 || exponent < -18 || exponent > 0) revert InvalidPrice();
        uint256 scale = 10 ** uint256(int256(exponent) + 18);
        // int64 positive max times 10^18 is below uint128.max.
        next.price = uint128(uint256(uint64(rawPrice)) * scale);
        next.confidence = uint128(uint256(uint64(rawConfidence)) * scale);
        if (uint256(next.confidence) * 10_000 > uint256(next.price) * confidenceBps) revert InvalidPrice();
    }

    function _compare(Quote memory primary) private view returns (uint256 low, uint256 high) {
        uint256 nowUs = block.timestamp * US;
        if (!_fresh(primary.timeUs, nowUs)) revert StalePrice();
        if (address(referenceFeed).codehash != referenceFeedHash ||
            referenceFeed.aggregator() != referenceAggregator ||
            referenceAggregator.codehash != referenceAggregatorHash ||
            referenceFeed.decimals() != referenceDecimals) revert Unavailable();
        (uint80 round, int256 answer,, uint256 timestamp, uint80 answered) = referenceFeed.latestRoundData();
        if (round == 0 || answered < round || answer <= 0 ||
            uint256(answer) > type(uint128).max / (10 ** (18 - referenceDecimals))) revert InvalidPrice();
        if (timestamp == 0 || timestamp > block.timestamp) revert StalePrice();
        uint256 referenceUs = timestamp * US;
        if (!_fresh(referenceUs, nowUs) || _difference(referenceUs, primary.timeUs) > MAX_SKEW_SECONDS * US)
            revert StalePrice();
        uint256 referencePrice = uint256(answer) * 10 ** (18 - referenceDecimals);
        if (_difference(primary.price, referencePrice) * 10_000 > referencePrice * deviationBps)
            revert DivergingPrices();

        low = primary.price - primary.confidence;
        high = uint256(primary.price) + primary.confidence;
        if (referencePrice < low) low = referencePrice;
        if (referencePrice > high) high = referencePrice;
    }

    function _fresh(uint256 timeUs, uint256 nowUs) private pure returns (bool) {
        return timeUs != 0 && timeUs <= nowUs && nowUs - timeUs <= MAX_AGE_SECONDS * US;
    }

    function _difference(uint256 a, uint256 b) private pure returns (uint256) {
        return a >= b ? a - b : b - a;
    }
}
