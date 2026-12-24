// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCDualOracleBoundaryN07 as Boundary} from "./LQCDualOracleBoundaryN07.sol";
import {LQCPerpEngine as Engine} from "./futures/LQCPerpEngine.sol";
import {LQCFuturesMarketRegistry as Registry} from "./futures/LQCFuturesMarketRegistry.sol";
import {LQCPythReferenceOracleWrapper as Wrapper} from "./futures/LQCPythReferenceOracleWrapper.sol";
import {LQCRedStoneBtcConsumerN18 as Consumer} from "./LQCRedStoneBtcConsumerN18.sol";

/// @notice Isolated Session for a Pyth Lazer primary and RedStone reference.
/// @dev The typed recovery path requires this isolated contract to own the Registry.
contract LQCLazerRedStoneSessionN20 {
    error WrongAuthority();
    error InvalidBinding();
    error WrongEpoch();
    error NestedExecution();
    error Unavailable();
    error MissingProof();

    enum Recovery { APPROVE_ORACLE, REDUCE_ONLY, APPROVE_ACTIVATION, ACTIVATE }

    bool public constant requiresSessionProof = true;
    Engine public immutable engine;
    Registry public immutable registry;
    uint256 public immutable marketId;
    address public immutable authority;
    address public immutable indexToken;
    address public immutable quoteToken;
    // Existing Registry Wrapper metadata slots pin the dual boundary and the RedStone consumer.
    Boundary public immutable cache;
    address public immutable referenceFeed;
    bytes32 public immutable cacheCodeHash;
    bytes32 public immutable referenceCodeHash;
    uint32 public immutable cacheMaxAge;
    uint32 public immutable referenceMaxAge;
    uint16 public immutable maxDeviationBps;
    uint8 public immutable referenceDecimals;
    uint256 public immutable configVersion;
    bytes32 private immutable boundConfigHash;
    bytes32 public immutable marketSymbol;

    bool private running;
    uint256 private recoveryPrice;
    uint256 private recoveryTime;

    constructor(
        Engine engine_, Registry registry_, uint256 market_, bytes32 symbol_,
        address index, address quote, Boundary boundary_, address authority_, uint256 version_
    ) {
        if (address(engine_).code.length == 0 || address(registry_).code.length == 0
            || address(engine_.registry()) != address(registry_) || market_ == 0
            || market_ != registry_.marketCount() + 1 || registry_.marketIdBySymbol(symbol_) != 0
            || index.code.length == 0 || quote.code.length == 0) revert InvalidBinding();
        address reference_ = boundary_.redstoneConsumer();
        Consumer consumer = Consumer(reference_);
        if ((block.chainid != 97 && block.chainid != 917001) || symbol_ == bytes32(0) || authority_ == address(0)
            || index == quote || version_ == 0 || boundary_.expectedChainId() != block.chainid
            || consumer.expectedChainId() != block.chainid || consumer.btcUsdFeedId() != bytes32("BTC")
            || reference_.codehash != boundary_.redstoneConsumerHash()) revert InvalidBinding();
        engine = engine_;
        registry = registry_;
        marketId = market_;
        marketSymbol = symbol_;
        authority = authority_;
        indexToken = index;
        quoteToken = quote;
        cache = boundary_;
        referenceFeed = reference_;
        cacheCodeHash = address(boundary_).codehash;
        referenceCodeHash = reference_.codehash;
        cacheMaxAge = uint32(boundary_.maxAge());
        referenceMaxAge = cacheMaxAge;
        maxDeviationBps = uint16(boundary_.maxDeviationBps());
        referenceDecimals = consumer.sourceDecimals();
        configVersion = version_;
        boundConfigHash = keccak256(abi.encode(address(boundary_), reference_, index, quote, cacheCodeHash, referenceCodeHash,
            Wrapper.Policy(cacheMaxAge, referenceMaxAge, maxDeviationBps, referenceDecimals, version_)));
    }

    // The Registry writes the market and nominates this wrapper before reading its config hash.
    function configHash() external view returns (bytes32) {
        return _matchesMarket() ? boundConfigHash : bytes32(0);
    }

    function _matchesMarket() private view returns (bool) {
        (bytes32 symbol, address index, address quote, address oracle,,,) = registry.markets(marketId);
        return symbol == marketSymbol && index == indexToken && quote == quoteToken
            && oracle == address(this) && registry.marketIdBySymbol(symbol) == marketId
            && address(engine.registry()) == address(registry);
    }

    modifier onlyAuthority() {
        if (msg.sender != authority) revert WrongAuthority();
        _;
    }

    modifier isolatedCall() {
        if (running) revert NestedExecution();
        running = true;
        _;
        running = false;
    }

    function verifyExecutionPrice(uint256 market, address token, bytes calldata proof)
        external payable isolatedCall returns (uint256 price, uint256 at)
    {
        if (msg.sender != address(engine) || market != marketId || token != indexToken) revert WrongAuthority();
        return _verify(proof);
    }

    function acceptRegistryOwnership() external onlyAuthority { registry.acceptOwnership(); }
    function returnRegistryOwnership() external onlyAuthority { registry.transferOwnership(authority); }
    function nominate(uint256 epoch) external onlyAuthority {
        registry.setWrapperOracle(marketId, address(this), epoch);
    }

    function recover(Recovery action, uint256 epoch, uint256 version, bytes32 expectedConfig, uint256 validUntil, bytes calldata proof)
        external payable onlyAuthority isolatedCall
    {
        if (expectedConfig == bytes32(0) || expectedConfig != registry.wrapperApprovalConfigHash(marketId)
            || version != registry.wrapperNominationVersion(marketId) || validUntil < block.timestamp) revert InvalidBinding();
        (recoveryPrice, recoveryTime) = _verify(proof);
        if (expectedConfig != registry.wrapperApprovalConfigHash(marketId)) revert InvalidBinding();
        if (action == Recovery.APPROVE_ORACLE) {
            registry.approveWrapperRecoveryOracle(marketId, address(this), address(this).codehash,
                expectedConfig, version, epoch, validUntil);
        } else if (action == Recovery.REDUCE_ONLY) {
            registry.enterWrapperReduceOnly(marketId, epoch);
        } else if (action == Recovery.APPROVE_ACTIVATION) {
            registry.approveRecoveryActivation(marketId, address(this), address(this).codehash,
                expectedConfig, version, epoch, validUntil);
        } else {
            if (registry.recoveryActivationValidUntil(marketId) != validUntil) revert InvalidBinding();
            registry.activateMarket(marketId, epoch);
        }
        delete recoveryPrice;
        delete recoveryTime;
    }

    function getPrice(address token) external view returns (uint256 price, uint256 at) {
        if (msg.sender != address(registry) || token != indexToken || recoveryPrice == 0 || !_matchesMarket()) revert Unavailable();
        return (recoveryPrice, recoveryTime);
    }

    function _verify(bytes calldata proof) private returns (uint256 price, uint256 at) {
        if (!_matchesMarket()) revert InvalidBinding();
        if (address(cache).codehash != cacheCodeHash || referenceFeed.codehash != referenceCodeHash) revert InvalidBinding();
        (uint256 epoch, bytes memory lazer, bytes memory redstone) = abi.decode(proof, (uint256, bytes, bytes));
        if (epoch != registry.recoveryApprovalEpoch(marketId)) revert WrongEpoch();
        if (lazer.length == 0 || redstone.length == 0) revert MissingProof();
        uint256 lazerTime;
        uint256 referenceTime;
        (price, lazerTime, referenceTime) = cache.verifyBtcUsd{value: msg.value}(lazer, redstone);
        if (epoch != registry.recoveryApprovalEpoch(marketId)) revert WrongEpoch();
        if (price > uint256(type(int256).max)) revert InvalidBinding();
        at = lazerTime < referenceTime ? lazerTime : referenceTime;
    }
}
