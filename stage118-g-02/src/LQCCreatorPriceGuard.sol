// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Source adapter must authenticate the actual observation, not the query time.
/// @dev Implementations must be independently reviewed; these interfaces do not prove provenance.
interface ICreatorAuthenticatedQuote {
    function observation(address asset) external view returns (
        bytes32 feed, uint8 assetDecimals, uint8 priceDecimals, uint256 price, uint256 observedAt
    );
    function configurationHash() external view returns (bytes32);
}

/// @notice Isolated candidate. No live provider is certified by this contract.
/// @dev One asset per guard. Use reviewed direct adapters with no mutable downstream implementation,
/// or adapters whose authenticated configuration checks cover every downstream implementation.
contract LQCCreatorPriceGuard {
    error InvalidConfiguration();
    error InvalidObservation();
    address public immutable asset;
    uint8 public immutable assetDecimals;
    uint256 public immutable expectedChain;
    ICreatorAuthenticatedQuote public immutable primary;
    ICreatorAuthenticatedQuote public immutable witness;
    bytes32 public immutable primaryFeed;
    bytes32 public immutable witnessFeed;
    bytes32 public immutable primaryCodeHash;
    bytes32 public immutable witnessCodeHash;
    bytes32 public immutable primaryConfigHash;
    bytes32 public immutable witnessConfigHash;
    uint256 public immutable maxAge;
    uint256 public immutable maxSkew;
    uint256 public immutable maxDeviationBps;

    struct Binding {
        address source;
        bytes32 feed;
        bytes32 codeHash;
        bytes32 configHash;
    }

    constructor(address token, uint8 decimals_, Binding memory a, Binding memory b,
        uint256 age, uint256 skew, uint256 deviation) {
        if (token.code.length == 0 || decimals_ > 18 || a.source == b.source ||
            a.source == token || b.source == token || a.source.code.length == 0 || b.source.code.length == 0 ||
            a.feed == bytes32(0) || b.feed == bytes32(0) ||
            a.configHash == bytes32(0) || b.configHash == bytes32(0) ||
            a.source.codehash != a.codeHash || b.source.codehash != b.codeHash ||
            age == 0 || age > 120 || skew > 30 || deviation > 500) revert InvalidConfiguration();
        if (ICreatorAuthenticatedQuote(a.source).configurationHash() != a.configHash ||
            ICreatorAuthenticatedQuote(b.source).configurationHash() != b.configHash) revert InvalidConfiguration();
        asset = token; assetDecimals = decimals_; expectedChain = block.chainid;
        primary = ICreatorAuthenticatedQuote(a.source); witness = ICreatorAuthenticatedQuote(b.source);
        primaryFeed = a.feed; witnessFeed = b.feed;
        primaryCodeHash = a.codeHash; witnessCodeHash = b.codeHash;
        primaryConfigHash = a.configHash; witnessConfigHash = b.configHash;
        maxAge = age; maxSkew = skew; maxDeviationBps = deviation;
    }

    function _read(ICreatorAuthenticatedQuote source, bytes32 feed, bytes32 hash, bytes32 config)
        private view returns (uint256 price, uint256 at) {
        if (address(source).codehash != hash || source.configurationHash() != config)
            revert InvalidObservation();
        (bytes32 actualFeed, uint8 decimals_, uint8 priceDecimals, uint256 value, uint256 time) =
            source.observation(asset);
        if (actualFeed != feed || decimals_ != assetDecimals || priceDecimals != 18 ||
            value == 0 || value > type(uint128).max || time == 0 ||
            time > block.timestamp || block.timestamp - time > maxAge) revert InvalidObservation();
        return (value, time);
    }

    /// @notice Compatible read-only quote ABI; lower price prevents overstated sponsor eligibility.
    function quoteUsdE18(address token, uint256 amount) external view returns (uint256 usd, uint256 observedAt) {
        if (block.chainid != expectedChain || token != asset || amount == 0 ||
            amount > type(uint128).max) revert InvalidObservation();
        (uint256 a, uint256 ta) = _read(primary, primaryFeed, primaryCodeHash, primaryConfigHash);
        (uint256 b, uint256 tb) = _read(witness, witnessFeed, witnessCodeHash, witnessConfigHash);
        observedAt = ta < tb ? ta : tb;
        uint256 latest = ta > tb ? ta : tb;
        uint256 low = a < b ? a : b;
        uint256 high = a > b ? a : b;
        if (latest - observedAt > maxSkew || (high - low) * 10000 > low * maxDeviationBps)
            revert InvalidObservation();
        usd = amount * low / (10 ** uint256(assetDecimals));
        if (usd == 0) revert InvalidObservation();
    }
}
