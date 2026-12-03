// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LQCServiceRevenueLedger as Ledger} from "../src/LQCServiceRevenueLedger.sol";
import {LQCCreatorRevenueAllocation as Allocation} from "../src/LQCCreatorRevenueAllocation.sol";
interface VmAllocation {function prank(address) external;function expectRevert(bytes4) external;}
contract CreatorRevenueAllocationTest {
    VmAllocation constant vm=VmAllocation(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant REPORTER=address(101);address constant FINANCE=address(102);
    address constant REVIEWER=address(103);address constant CREATOR=address(104);
    address constant SPACE=address(105);address constant TREASURY=address(106);address constant ASSET=address(107);
    bytes32 constant DOC=keccak256("fixture only");
    Ledger ledger;Allocation allocation;
    function setUp() public {
        ledger=new Ledger(REPORTER,FINANCE);
        allocation=new Allocation(ledger,address(this),REVIEWER,address(ledger).codehash);
        bytes32 h=address(allocation).codehash;
        vm.prank(REPORTER);ledger.proposeAllocator(address(allocation),h);
        vm.prank(FINANCE);ledger.bindAllocator(address(allocation),h);
    }
    function policy() internal pure returns(Allocation.Policy memory){
        return Allocation.Policy(CREATOR,SPACE,TREASURY,DOC,3000,2000,DOC);
    }
    function bind() internal {Allocation.Policy memory p=policy();vm.prank(REVIEWER);allocation.propose(1,p);allocation.activate(1,p);}
    function report(uint256 index,uint256 gross,uint256 costs) internal returns(bytes32 id){
        Ledger.Evidence memory e=Ledger.Evidence(97,DOC,index,address(108),1,ASSET,gross,costs,DOC);
        vm.prank(REPORTER);id=ledger.report(e);
    }
    function confirm(bytes32 id) internal {vm.prank(FINANCE);ledger.review(id,true,DOC);}
    function testAllocationConfirmedSplit() public {
        bind();bytes32 id=report(1,100,30);confirm(id);allocation.allocate(id);
        require(allocation.accrued(1,ASSET,CREATOR)==21&&allocation.accrued(1,ASSET,SPACE)==14&&allocation.accrued(1,ASSET,TREASURY)==35);
    }
    function testAllocationRepeatedRevenue() public {
        bind();bytes32 a=report(1,100,30);bytes32 b=report(2,100,30);confirm(a);confirm(b);
        allocation.allocate(a);allocation.allocate(b);require(allocation.accrued(1,ASSET,CREATOR)==42);
    }
    function testAllocationPendingBlocked() public {
        bind();bytes32 id=report(1,100,30);vm.expectRevert(Allocation.InvalidAllocation.selector);allocation.allocate(id);
    }
    function testAllocationNoPolicy() public {
        bytes32 id=report(1,100,30);confirm(id);vm.expectRevert(Allocation.InvalidAllocation.selector);allocation.allocate(id);
    }
    function testAllocationDuplicateBlocked() public {
        bind();bytes32 id=report(1,100,30);confirm(id);allocation.allocate(id);
        vm.expectRevert(Allocation.InvalidAllocation.selector);allocation.allocate(id);
    }
    function testAllocationPolicyCannotReplace() public {
        bind();Allocation.Policy memory p=policy();p.creatorBps=1000;
        vm.expectRevert(Allocation.InvalidAllocation.selector);vm.prank(REVIEWER);allocation.propose(1,p);
    }
    function testAllocationModifiedProposalBlocked() public {
        Allocation.Policy memory p=policy();vm.prank(REVIEWER);allocation.propose(1,p);
        p.creatorBps=1000;vm.expectRevert(Allocation.InvalidAllocation.selector);allocation.activate(1,p);
    }
    function testAllocationExcessRateBlocked() public {
        Allocation.Policy memory p=policy();p.creatorBps=9000;
        vm.expectRevert(Allocation.InvalidAllocation.selector);vm.prank(REVIEWER);allocation.propose(1,p);
    }
    function testAllocationRoundingConservesNet() public {
        bind();bytes32 id=report(1,3,0);confirm(id);allocation.allocate(id);
        require(allocation.accrued(1,ASSET,CREATOR)==0&&allocation.accrued(1,ASSET,SPACE)==0&&allocation.accrued(1,ASSET,TREASURY)==3);
    }
    function testAllocationMaxNetNoOverflow() public {
        bind();bytes32 id=report(1,type(uint256).max,0);confirm(id);allocation.allocate(id);
        uint256 c=allocation.accrued(1,ASSET,CREATOR);uint256 s=allocation.accrued(1,ASSET,SPACE);uint256 t=allocation.accrued(1,ASSET,TREASURY);
        require(c+s+t==type(uint256).max);
    }

    function testAllocationCanonicalAllocatorOnly() public {
        bind();bytes32 id=report(1,100,30);confirm(id);
        Allocation other=new Allocation(ledger,address(this),REVIEWER,address(ledger).codehash);
        Allocation.Policy memory p=policy();vm.prank(REVIEWER);other.propose(1,p);other.activate(1,p);
        vm.expectRevert(Ledger.Unauthorized.selector);other.allocate(id);
        allocation.allocate(id);require(ledger.allocated(id));
        vm.expectRevert(Ledger.Unauthorized.selector);other.allocate(id);
    }
    function testAllocationCannotRebind() public {
        Allocation other=new Allocation(ledger,address(this),REVIEWER,address(ledger).codehash);
        bytes32 h=address(other).codehash;
        vm.expectRevert(Ledger.InvalidRevenue.selector);vm.prank(REPORTER);ledger.proposeAllocator(address(other),h);
    }
    function testAllocationPendingRefundBlocks() public {
        bind();bytes32 id=report(1,100,30);confirm(id);
        vm.prank(REPORTER);ledger.proposeRefund(id,20,keccak256("refund"));
        vm.expectRevert(Ledger.InvalidRevenue.selector);allocation.allocate(id);
        require(!ledger.allocated(id)&&!allocation.consumed(id));
    }
    function testAllocationApprovedRefundReducesNet() public {
        bind();bytes32 id=report(1,100,30);confirm(id);
        bytes32 e=keccak256("refund");
        vm.prank(REPORTER);ledger.proposeRefund(id,20,e);
        vm.prank(FINANCE);ledger.reviewRefund(id,20,e,true);
        allocation.allocate(id);
        require(ledger.confirmedNet(1,ASSET)==50&&ledger.refunded(id)==20);
        require(allocation.accrued(1,ASSET,CREATOR)==15&&allocation.accrued(1,ASSET,SPACE)==10&&allocation.accrued(1,ASSET,TREASURY)==25);
    }
    function testAllocationRejectedRefundPreservesNet() public {
        bind();bytes32 id=report(1,100,30);confirm(id);bytes32 e=keccak256("refund");
        vm.prank(REPORTER);ledger.proposeRefund(id,20,e);
        vm.prank(FINANCE);ledger.reviewRefund(id,20,e,false);
        allocation.allocate(id);require(ledger.confirmedNet(1,ASSET)==70);
    }
    function testAllocationRefundAfterConsumptionBlocked() public {
        bind();bytes32 id=report(1,100,30);confirm(id);allocation.allocate(id);
        vm.expectRevert(Ledger.InvalidRevenue.selector);vm.prank(REPORTER);ledger.proposeRefund(id,20,DOC);
    }
    function testAllocationRefundExceedsNetBlocked() public {
        bytes32 id=report(1,100,30);confirm(id);
        vm.expectRevert(Ledger.InvalidRevenue.selector);vm.prank(REPORTER);ledger.proposeRefund(id,71,DOC);
    }
    function testAllocationRefundEvidenceReplayBlocked() public {
        bytes32 a=report(1,100,30);bytes32 b=report(2,100,30);confirm(a);confirm(b);
        bytes32 e=keccak256("refund");vm.prank(REPORTER);ledger.proposeRefund(a,20,e);
        vm.prank(FINANCE);ledger.reviewRefund(a,20,e,true);
        vm.expectRevert(Ledger.InvalidRevenue.selector);vm.prank(REPORTER);ledger.proposeRefund(b,20,e);
    }
    function testAllocationFullRefundBlocked() public {
        bind();bytes32 id=report(1,100,30);confirm(id);bytes32 e=keccak256("refund");
        vm.prank(REPORTER);ledger.proposeRefund(id,70,e);
        vm.prank(FINANCE);ledger.reviewRefund(id,70,e,true);
        vm.expectRevert(Ledger.InvalidRevenue.selector);allocation.allocate(id);
        require(ledger.confirmedNet(1,ASSET)==0&&!ledger.allocated(id));
    }
}
