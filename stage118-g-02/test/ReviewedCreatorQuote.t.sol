// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {CreatorAuthenticatedFeedTest,AggregatorFixture,ProxyFeedFixture} from "./CreatorAuthenticatedFeed.t.sol";
import {LQCReviewedCreatorQuote as Reviewed} from "../src/LQCReviewedCreatorQuote.sol";
import {LQCCreatorPriceGuard as Guard} from "../src/LQCCreatorPriceGuard.sol";
import {LQCCreatorAuthenticatedFeedAdapter as Feed} from "../src/LQCCreatorAuthenticatedFeedAdapter.sol";

contract ReviewedCreatorQuoteTest is CreatorAuthenticatedFeedTest {
    function approval(Guard g,Feed p,Feed w) internal view returns(Reviewed.Approval memory){
        return Reviewed.Approval(address(g),address(g).codehash,address(token),block.chainid,
            address(p),address(p).codehash,p.configurationHash(),address(w),address(w).codehash,w.configurationHash(),keccak256("fixture review only"));
    }
    function pair(Feed p,Feed w) internal returns(Guard){
        return new Guard(address(token),18,Guard.Binding(address(p),p.feedId(),address(p).codehash,p.configurationHash()),
            Guard.Binding(address(w),w.feedId(),address(w).codehash,w.configurationHash()),120,30,500);
    }
    function testReviewedValidQuote() public {
        Reviewed q=new Reviewed(approval(guard,wrapped,witness));
        (uint256 usd,uint256 at)=q.quoteUsdE18(address(token),20 ether);require(usd==20 ether&&at==T);
    }
    function testReviewedWrongGuardHash() public {
        Reviewed.Approval memory a=approval(guard,wrapped,witness);a.guardRuntimeHash=bytes32(uint256(1));
        vm.expectRevert(Reviewed.InvalidBinding.selector);new Reviewed(a);
    }
    function testReviewedWrongConfig() public {
        Reviewed.Approval memory a=approval(guard,wrapped,witness);a.primaryConfigHash=bytes32(uint256(1));
        vm.expectRevert(Reviewed.InvalidBinding.selector);new Reviewed(a);
    }
    function testReviewedMissingEvidence() public {
        Reviewed.Approval memory a=approval(guard,wrapped,witness);a.evidence=bytes32(0);
        vm.expectRevert(Reviewed.InvalidBinding.selector);new Reviewed(a);
    }
    function testReviewedDirectAndProxySameUnderlying() public {
        Guard g=pair(direct,wrapped);Reviewed.Approval memory a=approval(g,direct,wrapped);
        vm.expectRevert(Reviewed.InvalidBinding.selector);new Reviewed(a);
    }
    function testReviewedTwoProxiesSameUnderlying() public {
        ProxyFeedFixture second=new ProxyFeedFixture(raw);
        Feed f=new Feed(binding(address(second),address(raw),keccak256("second")));
        Guard g=pair(wrapped,f);Reviewed.Approval memory a=approval(g,wrapped,f);
        vm.expectRevert(Reviewed.InvalidBinding.selector);new Reviewed(a);
    }
    function testReviewedBothStale() public {
        Reviewed q=new Reviewed(approval(guard,wrapped,witness));
        raw.setRound(1,100000000,T-121,T-121,1);
        referenceFeed.setRound(1,100000000,T-121,T-121,1);
        vm.expectRevert(Guard.InvalidObservation.selector);q.quoteUsdE18(address(token),20 ether);
    }
    function testReviewedChangedUnderlying() public {
        Reviewed q=new Reviewed(approval(guard,wrapped,witness));proxy.upgrade(new AggregatorFixture());
        vm.expectRevert(Feed.InvalidFeed.selector);q.quoteUsdE18(address(token),20 ether);
    }
}
