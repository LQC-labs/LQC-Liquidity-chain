// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCCreatorRewardVault as Vault} from "legacy/LQCCreatorRewardVault.sol";
import {LQCPayoutGate as Gate} from "legacy/LQCPayoutGate.sol";
import {MockERC20} from "gasless/test/MockERC20.sol";
import {VmCutover, RecoveryFixtureCutover} from "cutover/LegacyCutover.t.sol";

contract CutoverPreconditionsTest {
    VmCutover private constant vm=VmCutover(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant TREASURY=address(101);
    address private constant FINANCE=address(102);
    address private constant RISK=address(103);
    address private constant EXECUTOR=address(104);
    bytes32 private constant BOOK=bytes32(uint256(1));
    uint256 private constant KEY=123;
    Vault private old;
    Vault private next;
    Gate private gate;
    MockERC20 private token;
    address private recipient;
    bytes32 private reward;

    error UnsafeCutover();

    function setUp() public {
        vm.warp(1000);
        recipient=vm.addr(KEY);
        old=new Vault(TREASURY,FINANCE,address(this));
        next=new Vault(TREASURY,FINANCE,address(this));
        token=new MockERC20("Fixture","FIX");
        old.setAsset(address(token),true);
        next.setAsset(address(token),true);
        next.bindPredecessor(old);
        RecoveryFixtureCutover recovery=new RecoveryFixtureCutover();
        gate=next.configurePayoutGate(RISK,address(recovery));
        recovery.recover(gate);
        next.bindPayoutExecutor(EXECUTOR);
        token.mint(TREASURY,35);
        vm.prank(TREASURY); token.approve(address(old),35);
        vm.prank(TREASURY); old.fund(BOOK,Vault.Category.NetRevenue,address(token),35);
        vm.prank(FINANCE); reward=old.confirm(bytes32(uint256(2)),BOOK,Vault.Category.NetRevenue,address(token),recipient,35);
    }

    // Models a single Governance call in a local fixture. This is not a deployed adapter.
    function atomicCutover(Vault destination, bytes32 runtimeHash, bytes32 expectedReward) external {
        if(msg.sender!=address(this)||address(destination).codehash!=runtimeHash||
           destination.predecessor()!=old||address(destination.payoutGate())!=address(gate)||
           destination.payoutExecutor()!=EXECUTOR||!destination.allowedAsset(address(token))||
           old.paymentsEnabled()||destination.paymentsEnabled()||old.outstandingRewards()!=1||
           destination.outstandingRewards()!=0||old.payoutApproval(expectedReward)!=0) revert UnsafeCutover();
        (,,,address asset,address payee,uint256 amount,bool paid)=old.rewards(expectedReward);
        (uint256 cash,uint256 assigned,uint256 budget,uint256 unpaid,,uint256 unallocated)=old.assetReconciliation(address(token));
        if(asset!=address(token)||payee!=recipient||amount!=35||paid||old.migrated(expectedReward)||
           cash!=35||assigned!=35||unpaid!=35||budget!=0||unallocated!=0||token.balanceOf(address(destination))!=0) {
            revert UnsafeCutover();
        }
        old.sealForMigration(destination);
        old.migrateUnpaid(expectedReward);
        old.finalizeMigration();
        if(!destination.migrationComplete()||destination.outstandingRewards()!=1||
           destination.accounted(address(token))!=35||token.balanceOf(address(old))!=0||
           token.balanceOf(address(destination))!=35) revert UnsafeCutover();
    }

    function testGuardRejectsUnallocatedTokensBeforeIrreversibleOperation() public {
        token.mint(address(old),1);
        vm.expectRevert(UnsafeCutover.selector);
        this.atomicCutover(next,address(next).codehash,reward);
        require(!old.migrationSealed()&&old.outstandingRewards()==1&&token.balanceOf(address(old))==36);
    }

    function testGuardRejectsWrongRuntimeAndStaleRewardAtSameOutstandingCount() public {
        vm.expectRevert(UnsafeCutover.selector);
        this.atomicCutover(next,bytes32(uint256(1)),reward);
        vm.expectRevert(UnsafeCutover.selector);
        this.atomicCutover(next,address(next).codehash,bytes32(uint256(3)));
        require(!old.migrationSealed()&&old.outstandingRewards()==1&&next.outstandingRewards()==0);
    }

    function testAtomicCutoverPreservesExactClaimAcrossFreshAuthorization() public {
        Vault.Payout memory request=Vault.Payout(reward,address(token),recipient,35,0,1060);
        bytes32 prior=old.payoutDigest(request);
        (uint8 v,bytes32 r,bytes32 s)=vm.sign(KEY,prior);
        bytes memory priorSignature=abi.encodePacked(r,s,v);
        this.atomicCutover(next,address(next).codehash,reward);
        next.setPaymentsEnabled(true);
        vm.prank(FINANCE); next.approvePayout(request);
        bytes32 digest=next.payoutDigest(request);
        uint256 policy=gate.policyVersion();
        uint256 epoch=gate.epoch();
        vm.prank(RISK); gate.permitWithEvidence(digest,policy,epoch,BOOK,1060);
        vm.expectRevert(Vault.Unauthorized.selector);
        vm.prank(EXECUTOR); next.executeApprovedPayout(request,priorSignature);
        (v,r,s)=vm.sign(KEY,digest);
        vm.prank(EXECUTOR); next.executeApprovedPayout(request,abi.encodePacked(r,s,v));
        require(token.balanceOf(recipient)==35&&old.outstandingRewards()==0&&next.outstandingRewards()==0);
    }
}
