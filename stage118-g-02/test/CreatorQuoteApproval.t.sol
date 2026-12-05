// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {ReviewedCreatorQuoteTest} from "./ReviewedCreatorQuote.t.sol";
import {LQCReviewedCreatorQuote as Reviewed} from "../src/LQCReviewedCreatorQuote.sol";
import {LQCCreatorQuoteApproval as Approval} from "../src/LQCCreatorQuoteApproval.sol";

contract CreatorQuoteApprovalTest is ReviewedCreatorQuoteTest {
    function root(Reviewed q) internal returns(Approval) {
        return new Approval(address(this),q,address(q).codehash,q.configurationHash(),q.reviewEvidence(),address(token),block.chainid);
    }
    function testApprovalValidQuote() public {
        Reviewed q=new Reviewed(approval(guard,wrapped,witness));Approval a=root(q);
        (uint256 usd,uint256 at)=a.quoteUsdE18(address(token),20 ether);require(usd==20 ether&&at==T);
    }
    function testApprovalRejectsOtherDeployment() public {
        Reviewed q=new Reviewed(approval(guard,wrapped,witness));Approval a=root(q);
        Reviewed other=new Reviewed(approval(guard,wrapped,witness));
        vm.expectRevert(Approval.UnapprovedQuote.selector);a.assertApproved(address(other),address(token));
    }
    function testApprovalRejectsUnreviewedQuote() public {
        Reviewed q=new Reviewed(approval(guard,wrapped,witness));Approval a=root(q);
        vm.expectRevert(Approval.UnapprovedQuote.selector);a.assertApproved(address(guard),address(token));
    }
    function testApprovalWrongEvidence() public {
        Reviewed q=new Reviewed(approval(guard,wrapped,witness));
        bytes32 h=address(q).codehash;bytes32 c=q.configurationHash();
        vm.expectRevert(Approval.UnapprovedQuote.selector);
        new Approval(address(this),q,h,c,bytes32(uint256(2)),address(token),block.chainid);
    }
    function testApprovalWrongRuntimeHash() public {
        Reviewed q=new Reviewed(approval(guard,wrapped,witness));
        bytes32 c=q.configurationHash();bytes32 e=q.reviewEvidence();
        vm.expectRevert(Approval.UnapprovedQuote.selector);
        new Approval(address(this),q,bytes32(uint256(1)),c,e,address(token),block.chainid);
    }
    function testApprovalRevocationBlocksQuote() public {
        Reviewed q=new Reviewed(approval(guard,wrapped,witness));Approval a=root(q);
        a.quoteUsdE18(address(token),20 ether);a.revoke();
        require(a.revoked());
        vm.expectRevert(Approval.UnapprovedQuote.selector);a.quoteUsdE18(address(token),20 ether);
    }
    function testApprovalWrongAsset() public {
        Reviewed q=new Reviewed(approval(guard,wrapped,witness));Approval a=root(q);
        vm.expectRevert(Approval.UnapprovedQuote.selector);a.quoteUsdE18(address(this),20 ether);
    }
}
