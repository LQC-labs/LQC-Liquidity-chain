// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {CreatorIntegrationTest,Vm} from "./CreatorIntegration.t.sol";
import {CreatorSpaceVault as Vault} from "../src/CreatorSpaceVault.sol";
import {LQCServiceRevenueLedger as Ledger} from "../src/LQCServiceRevenueLedger.sol";
import {LQCCreatorRevenueAllocation as Allocation} from "../src/LQCCreatorRevenueAllocation.sol";

contract CreatorRevenueVaultTest is CreatorIntegrationTest {
    address constant REPORTER=address(201);
    address constant REVIEWER=address(202);
    address constant LEDGER_FINANCE=address(203);
    uint256 constant SPACE_KEY=0xB702;
    bytes32 constant DOC=keccak256("local revenue fixture");
    Ledger ledger;
    Allocation allocation;

    function connect() private {
        ledger=new Ledger(REPORTER,LEDGER_FINANCE);
        allocation=new Allocation(ledger,address(this),REVIEWER,address(ledger).codehash);
        bytes32 h=address(allocation).codehash;
        vm.prank(REPORTER);ledger.proposeAllocator(address(allocation),h);
        vm.prank(LEDGER_FINANCE);ledger.bindAllocator(address(allocation),h);
        Allocation.Policy memory p=Allocation.Policy(vm.addr(EOA_KEY),vm.addr(SPACE_KEY),TREASURY,CAMPAIGN,3000,2000,DOC);
        vm.prank(REVIEWER);allocation.propose(1,p);allocation.activate(1,p);
        vault.setPaymentsEnabled(false);
        vault.bindRevenueAllocation(allocation,h);
        vault.setPaymentsEnabled(true);
    }
    function eventRecord(uint256 index) private returns(bytes32 id) {
        Ledger.Evidence memory e=Ledger.Evidence(97,DOC,index,address(204),1,address(token),100 ether,30 ether,DOC);
        vm.prank(REPORTER);id=ledger.report(e);
        vm.prank(LEDGER_FINANCE);ledger.review(id,true,DOC);
        allocation.allocate(id);
    }
    function fundEvent(bytes32 id) private {
        token.mint(TREASURY,35 ether);
        vm.prank(TREASURY);token.approve(address(vault),35 ether);
        vm.prank(TREASURY);vault.fundRevenue(id);
    }
    function confirmEvent(bytes32 id) private returns(bytes32 c,bytes32 s) {
        vm.prank(FINANCE);return vault.confirmRevenue(id);
    }
    function testRevenueVaultExactFundedPayout() public {
        connect();bytes32 id=eventRecord(1);fundEvent(id);
        (bytes32 c,bytes32 s)=confirmEvent(id);
        Vault.Payout[] memory requests=new Vault.Payout[](2);
        bytes[] memory signatures=new bytes[](2);
        requests[0]=Vault.Payout(c,address(token),vm.addr(EOA_KEY),21 ether,0,1780000100);
        requests[1]=Vault.Payout(s,address(token),vm.addr(SPACE_KEY),14 ether,0,1780000100);
        for(uint256 i;i<2;++i){
            vm.prank(FINANCE);vault.approvePayout(requests[i]);permit(requests[i]);
            signatures[i]=signature(i==0?EOA_KEY:SPACE_KEY,vault.payoutDigest(requests[i]));
        }
        vm.prank(BATCH);adapter.pay(requests,signatures);
        require(token.balanceOf(vm.addr(EOA_KEY))==21 ether&&token.balanceOf(vm.addr(SPACE_KEY))==14 ether);
        require(vault.accounted(address(token))==100 ether&&vault.outstandingRewards()==0);
        (uint256 cash,uint256 assigned,uint256 budget,uint256 unpaid,uint256 paid,)=vault.assetReconciliation(address(token));
        require(cash==100 ether&&assigned==100 ether&&budget==100 ether&&unpaid==0&&paid==35 ether);
    }
    function testRevenueVaultNoEventFundingBlocked() public {
        connect();bytes32 id=eventRecord(1);
        vm.expectRevert(Vault.Unauthorized.selector);vm.prank(FINANCE);vault.confirmRevenue(id);
        require(vault.accounted(address(token))==100 ether);
    }
    function testRevenueVaultLegacyConfirmationBlocked() public {
        connect();address recipient=vm.addr(EOA_KEY);
        vm.expectRevert(Vault.Unauthorized.selector);vm.prank(FINANCE);
        vault.confirm(DOC,CAMPAIGN,Vault.Category.NetRevenue,address(token),recipient,1 ether);
    }
    function testRevenueVaultDuplicateFundingBlocked() public {
        connect();bytes32 id=eventRecord(1);fundEvent(id);
        vm.expectRevert(Vault.Unauthorized.selector);vm.prank(TREASURY);vault.fundRevenue(id);
    }
    function testRevenueVaultDuplicateConfirmationBlocked() public {
        connect();bytes32 id=eventRecord(1);fundEvent(id);confirmEvent(id);
        vm.expectRevert(Vault.Unauthorized.selector);vm.prank(FINANCE);vault.confirmRevenue(id);
        require(vault.outstandingRewards()==2);
    }
    function testRevenueVaultUnallocatedBlocked() public {
        connect();vm.expectRevert(Allocation.InvalidAllocation.selector);vm.prank(TREASURY);vault.fundRevenue(DOC);
    }
    function testRevenueVaultNoRoleBypass() public {
        connect();bytes32 id=eventRecord(1);
        vm.expectRevert(Vault.Unauthorized.selector);vm.prank(FINANCE);vault.fundRevenue(id);
        fundEvent(id);
        vm.expectRevert(Vault.Unauthorized.selector);vm.prank(TREASURY);vault.confirmRevenue(id);
    }
    function testRevenueVaultCannotBindWithOutstanding() public {
        approve(vm.addr(EOA_KEY),DOC);
        ledger=new Ledger(REPORTER,LEDGER_FINANCE);
        allocation=new Allocation(ledger,address(this),REVIEWER,address(ledger).codehash);
        bytes32 h=address(allocation).codehash;
        vm.prank(REPORTER);ledger.proposeAllocator(address(allocation),h);
        vm.prank(LEDGER_FINANCE);ledger.bindAllocator(address(allocation),h);
        vault.setPaymentsEnabled(false);
        vm.expectRevert(Vault.Unauthorized.selector);vault.bindRevenueAllocation(allocation,h);
    }
}
