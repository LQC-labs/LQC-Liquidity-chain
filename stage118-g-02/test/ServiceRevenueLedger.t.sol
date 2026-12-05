// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LQCServiceRevenueLedger as Ledger} from "../src/LQCServiceRevenueLedger.sol";
interface VmRevenue {function prank(address) external;function expectRevert(bytes4) external;}
contract ServiceRevenueLedgerTest {
    VmRevenue constant vm=VmRevenue(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant REPORTER=address(101);
    address constant FINANCE=address(102);
    address constant ASSET=address(103);
    bytes32 constant TX=keccak256("receipt fixture");
    bytes32 constant DOC=keccak256("review fixture");
    Ledger ledger;
    function setUp() public {ledger=new Ledger(REPORTER,FINANCE);}
    function evidence() internal pure returns(Ledger.Evidence memory){
        return Ledger.Evidence(97,TX,3,address(104),1,ASSET,100,30,DOC);
    }
    function submit(Ledger.Evidence memory e) internal returns(bytes32 id){vm.prank(REPORTER);id=ledger.report(e);}
    function approve(bytes32 id,bool yes) internal {vm.prank(FINANCE);ledger.review(id,yes,DOC);}
    function testRevenuePendingNotCounted() public {
        bytes32 id=submit(evidence());require(ledger.confirmedNet(1,ASSET)==0);
        Ledger.Record memory r=ledger.record(id);require(r.status==Ledger.Status.Pending);
    }
    function testRevenueConfirmedNet() public {
        bytes32 id=submit(evidence());approve(id,true);require(ledger.confirmedNet(1,ASSET)==70);
    }
    function testRevenueDuplicateChangedAttribution() public {
        Ledger.Evidence memory e=evidence();submit(e);e.projectId=2;e.gross=200;
        vm.expectRevert(Ledger.InvalidRevenue.selector);vm.prank(REPORTER);ledger.report(e);
    }
    function testRevenueRepeatDistinctEvent() public {
        Ledger.Evidence memory e=evidence();approve(submit(e),true);e.eventIndex=4;
        approve(submit(e),true);require(ledger.confirmedNet(1,ASSET)==140);
    }
    function testRevenueRejectedCannotReuse() public {
        Ledger.Evidence memory e=evidence();bytes32 id=submit(e);approve(id,false);
        require(ledger.confirmedNet(1,ASSET)==0);
        vm.expectRevert(Ledger.InvalidRevenue.selector);vm.prank(REPORTER);ledger.report(e);
    }
    function testRevenueReviewReplay() public {
        bytes32 id=submit(evidence());approve(id,true);
        vm.expectRevert(Ledger.InvalidRevenue.selector);vm.prank(FINANCE);ledger.review(id,true,DOC);
        require(ledger.confirmedNet(1,ASSET)==70);
    }
    function testRevenueReporterCannotApprove() public {
        bytes32 id=submit(evidence());vm.expectRevert(Ledger.Unauthorized.selector);
        vm.prank(REPORTER);ledger.review(id,true,DOC);
    }
    function testRevenueFinanceCannotReport() public {
        Ledger.Evidence memory e=evidence();vm.expectRevert(Ledger.Unauthorized.selector);
        vm.prank(FINANCE);ledger.report(e);
    }
    function testRevenueNoPositiveNet() public {
        Ledger.Evidence memory e=evidence();e.costs=e.gross;
        vm.expectRevert(Ledger.InvalidRevenue.selector);vm.prank(REPORTER);ledger.report(e);
    }
    function testRevenueMissingEvidence() public {
        Ledger.Evidence memory e=evidence();e.supportingEvidence=0;
        vm.expectRevert(Ledger.InvalidRevenue.selector);vm.prank(REPORTER);ledger.report(e);
    }
}
