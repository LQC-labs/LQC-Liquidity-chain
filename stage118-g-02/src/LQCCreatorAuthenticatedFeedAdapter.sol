// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {ICreatorAuthenticatedQuote} from "./LQCCreatorPriceGuard.sol";

interface ICreatorAggregator {
    function decimals() external view returns(uint8);
    function description() external view returns(string memory);
    function latestRoundData() external view returns(uint80,int256,uint256,uint256,uint80);
}
interface ICreatorAggregatorProxy {
    function aggregator() external view returns(address);
}
interface ICreatorAssetDecimals {
    function decimals() external view returns(uint8);
}

/// @notice Isolated candidate for an independently reviewed direct aggregator or
/// reviewed Chainlink-style aggregator proxy. Not a provider certification.
/// @dev The expected hashes must come from external review, never from untrusted discovery.
/// A proxy getter can lie; arbitrary delegatecall proxies must not be registered.
contract LQCCreatorAuthenticatedFeedAdapter is ICreatorAuthenticatedQuote {
    error InvalidFeed();
    address public immutable asset;
    address public immutable source;
    address public immutable underlying;
    bytes32 public immutable assetHash;
    bytes32 public immutable sourceHash;
    bytes32 public immutable underlyingHash;
    bytes32 public immutable descriptionHash;
    bytes32 public immutable feedId;
    uint8 public immutable assetDecimals;
    uint8 public immutable feedDecimals;
    uint256 public immutable chainId;
    bytes32 public immutable configurationHash;

    struct Binding {
        uint256 chain;
        address token;
        bytes32 tokenHash;
        uint8 tokenDecimals;
        address feed;
        bytes32 feedHash;
        uint8 decimals;
        bytes32 labelHash;
        bytes32 id;
        address aggregator;
        bytes32 aggregatorHash;
    }
    constructor(Binding memory b) {
        if(b.chain!=block.chainid||b.token.code.length==0||b.feed.code.length==0||
           b.token==b.feed||b.token.codehash!=b.tokenHash||b.feed.codehash!=b.feedHash||
           b.tokenDecimals>18||b.decimals>18||b.id==bytes32(0)||b.labelHash==bytes32(0))
            revert InvalidFeed();
        if(b.aggregator==address(0)){
            if(b.aggregatorHash!=bytes32(0))revert InvalidFeed();
        }else{
            if(b.aggregator==b.feed||b.aggregator==b.token||b.aggregator.code.length==0||
               b.aggregator.codehash!=b.aggregatorHash)revert InvalidFeed();
        }
        asset=b.token;source=b.feed;underlying=b.aggregator;
        assetHash=b.tokenHash;sourceHash=b.feedHash;underlyingHash=b.aggregatorHash;
        assetDecimals=b.tokenDecimals;feedDecimals=b.decimals;descriptionHash=b.labelHash;
        feedId=b.id;chainId=b.chain;configurationHash=keccak256(abi.encode(b));
        _check();
    }
    function _check() private view {
        if(underlying!=address(0)&&(underlying.codehash!=underlyingHash||ICreatorAggregatorProxy(source).aggregator()!=underlying))revert InvalidFeed();
        if(block.chainid!=chainId||asset.codehash!=assetHash||source.codehash!=sourceHash||
           ICreatorAssetDecimals(asset).decimals()!=assetDecimals||
           ICreatorAggregator(source).decimals()!=feedDecimals||
           keccak256(bytes(ICreatorAggregator(source).description()))!=descriptionHash)revert InvalidFeed();
        if(underlying!=address(0)){
            if(ICreatorAggregatorProxy(source).aggregator()!=underlying||
               underlying.codehash!=underlyingHash||
               ICreatorAggregator(underlying).decimals()!=feedDecimals||
               keccak256(bytes(ICreatorAggregator(underlying).description()))!=descriptionHash)
                revert InvalidFeed();
        }
    }
    function observation(address token) external view returns(bytes32,uint8,uint8,uint256,uint256){
        if(token!=asset)revert InvalidFeed();
        _check();
        (uint80 round,int256 answer,uint256 started,uint256 updated,uint80 answered)=ICreatorAggregator(source).latestRoundData();
        if(round==0||answer<=0||started==0||updated==0||started>updated||answered<round)revert InvalidFeed();
        // Preserve authenticated source timestamp; freshness is checked by the existing Price Guard.
        // Do not stamp stale observations with the current block time.
        uint256 scale=10**uint256(18-feedDecimals);
        // answer is strictly positive above, so its ABI word is the same unsigned integer.
        uint256 positiveAnswer;
        assembly ("memory-safe") { positiveAnswer := answer }
        if(positiveAnswer>uint256(type(uint128).max)/scale)revert InvalidFeed();
        if(underlying!=address(0)){
            (uint80 rawRound,int256 rawAnswer,uint256 rawStarted,uint256 rawUpdated,uint80 rawAnswered)=
                ICreatorAggregator(underlying).latestRoundData();
            // Chainlink phase-encoded proxy round IDs use the low 64 bits for aggregator rounds.
            if(rawRound==0||rawRound>type(uint64).max||rawAnswered>type(uint64).max||
               rawAnswered<rawRound||(round & type(uint64).max)!=rawRound||(answered & type(uint64).max)!=rawAnswered||
               rawAnswer!=answer||rawStarted!=started||rawUpdated!=updated)revert InvalidFeed();
        }
        return(feedId,assetDecimals,18,positiveAnswer*scale,updated);
    }
}
