// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LQCCreatorAuthenticatedFeedAdapter as Feed} from "../src/LQCCreatorAuthenticatedFeedAdapter.sol";
import {LQCCreatorPriceGuard as Guard,ICreatorAuthenticatedQuote} from "../src/LQCCreatorPriceGuard.sol";
interface VmFeedCandidate {function warp(uint256) external;function expectRevert(bytes4) external;function etch(address,bytes calldata) external;}
contract FeedAssetFixture {uint8 public decimals=18;function changeDecimals(uint8 d) external {decimals=d;}}
contract AggregatorFixture {
    uint8 public decimals=8;
    string public description="ASSET / USD";
    uint80 public round=1;int256 public answer=100000000;
    uint256 public started=1780000000;uint256 public updated=1780000000;uint80 public answered=1;
    function setRound(uint80 r,int256 p,uint256 s,uint256 u,uint80 a) external {round=r;answer=p;started=s;updated=u;answered=a;}
    function setDecimals(uint8 d) external {decimals=d;}
    function setDescription(string calldata d) external {description=d;}
    function latestRoundData() external view returns(uint80,int256,uint256,uint256,uint80){return(round,answer,started,updated,answered);}
}
contract ProxyFeedFixture {
    AggregatorFixture public aggregator;
    bool public forged;
    constructor(AggregatorFixture a){aggregator=a;}
    function upgrade(AggregatorFixture a) external {aggregator=a;}
    function forgeTimestamp(bool f) external {forged=f;}
    function decimals() external view returns(uint8){return aggregator.decimals();}
    function description() external view returns(string memory){return aggregator.description();}
    function latestRoundData() external view returns(uint80,int256,uint256,uint256,uint80){
        (uint80 r,int256 a,uint256 s,uint256 u,uint80 ar)=aggregator.latestRoundData();
        return((uint80(1)<<64)|r,a,s,forged?1780000001:u,(uint80(1)<<64)|ar);
    }
}
contract CreatorAuthenticatedFeedTest {
    VmFeedCandidate constant vm=VmFeedCandidate(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 constant T=1780000000;
    FeedAssetFixture token;AggregatorFixture raw;AggregatorFixture referenceFeed;ProxyFeedFixture proxy;
    Feed direct;Feed wrapped;Feed witness;Guard guard;
    function binding(address f,address u,bytes32 id) internal view returns(Feed.Binding memory){
        return Feed.Binding(block.chainid,address(token),address(token).codehash,18,f,f.codehash,8,
          keccak256("ASSET / USD"),id,u,u==address(0)?bytes32(0):u.codehash);
    }
    function setUp() public {
        vm.warp(T);token=new FeedAssetFixture();raw=new AggregatorFixture();referenceFeed=new AggregatorFixture();
        proxy=new ProxyFeedFixture(raw);
        direct=new Feed(binding(address(raw),address(0),keccak256("direct")));
        wrapped=new Feed(binding(address(proxy),address(raw),keccak256("primary")));
        witness=new Feed(binding(address(referenceFeed),address(0),keccak256("reference")));
        guard=new Guard(address(token),18,Guard.Binding(address(wrapped),wrapped.feedId(),address(wrapped).codehash,wrapped.configurationHash()),
          Guard.Binding(address(witness),witness.feedId(),address(witness).codehash,witness.configurationHash()),120,30,500);
    }
    function testFeedDirectNormalization() public view {
        (bytes32 id,uint8 ad,uint8 pd,uint256 value,uint256 at)=direct.observation(address(token));
        require(id==direct.feedId()&&ad==18&&pd==18&&value==1 ether&&at==T);
    }
    function testFeedProxyAndGuard() public view {
        (uint256 usd,uint256 at)=guard.quoteUsdE18(address(token),20 ether);require(usd==20 ether&&at==T);
    }
    function testFeedProxyUpgradeSameOuterCode() public {
        bytes32 beforeHash=address(proxy).codehash;
        proxy.upgrade(new AggregatorFixture());require(address(proxy).codehash==beforeHash);
        vm.expectRevert(Feed.InvalidFeed.selector);wrapped.observation(address(token));
    }
    function testFeedUnderlyingCodeChanged() public {
        vm.etch(address(raw),hex"60006000fd");
        vm.expectRevert(Feed.InvalidFeed.selector);wrapped.observation(address(token));
    }
    function testFeedForgedProxyTimestamp() public {
        proxy.forgeTimestamp(true);
        vm.expectRevert(Feed.InvalidFeed.selector);wrapped.observation(address(token));
    }
    function testFeedOldTimestampPreservedAndRejected() public {
        raw.setRound(1,100000000,T-121,T-121,1);
        (,,,,uint256 at)=wrapped.observation(address(token));require(at==T-121);
        vm.expectRevert(Guard.InvalidObservation.selector);guard.quoteUsdE18(address(token),20 ether);
    }
    function testFeedFutureRejectedByGuard() public {
        raw.setRound(1,100000000,T,T+1,1);
        vm.expectRevert(Guard.InvalidObservation.selector);guard.quoteUsdE18(address(token),20 ether);
    }
    function testFeedInvalidRound() public {
        raw.setRound(2,100000000,T,T,1);
        vm.expectRevert(Feed.InvalidFeed.selector);wrapped.observation(address(token));
    }
    function testFeedNegativeAnswer() public {
        raw.setRound(1,-1,T,T,1);
        vm.expectRevert(Feed.InvalidFeed.selector);wrapped.observation(address(token));
    }
    function testFeedWrongAsset() public {
        vm.expectRevert(Feed.InvalidFeed.selector);wrapped.observation(address(this));
    }
    function testFeedTokenDecimalsChanged() public {
        token.changeDecimals(6);
        vm.expectRevert(Feed.InvalidFeed.selector);wrapped.observation(address(token));
    }
    function testFeedDescriptionChanged() public {
        raw.setDescription("WRONG / USD");
        vm.expectRevert(Feed.InvalidFeed.selector);wrapped.observation(address(token));
    }
    function testFeedDecimalsChanged() public {
        raw.setDecimals(9);
        vm.expectRevert(Feed.InvalidFeed.selector);wrapped.observation(address(token));
    }
    function testFeedMaxNormalizedAnswer() public {
        int256 limit=int256(uint256(type(uint128).max)/1e10);
        raw.setRound(1,limit,T,T,1);
        (,,,uint256 value,)=wrapped.observation(address(token));
        require(value==uint256(type(uint128).max)/1e10*1e10);
        raw.setRound(1,limit+1,T,T,1);
        vm.expectRevert(Feed.InvalidFeed.selector);wrapped.observation(address(token));
    }
    function testFeedRawRoundOverflowRejected() public {
        uint80 excessive=uint80(1)<<64;
        raw.setRound(excessive,100000000,T,T,excessive);
        vm.expectRevert(Feed.InvalidFeed.selector);wrapped.observation(address(token));
    }
    function testFeedMaxRawRoundAccepted() public {
        raw.setRound(type(uint64).max,100000000,T,T,type(uint64).max);
        (,,,uint256 value,)=wrapped.observation(address(token));require(value==1 ether);
    }
    function testFeedZeroAnswerRejected() public {
        raw.setRound(1,0,T,T,1);
        vm.expectRevert(Feed.InvalidFeed.selector);wrapped.observation(address(token));
    }
    function testFeedBadExpectedHash() public {
        Feed.Binding memory b=binding(address(raw),address(0),keccak256("invalid"));b.feedHash=bytes32(uint256(1));
        vm.expectRevert(Feed.InvalidFeed.selector);new Feed(b);
    }
}
