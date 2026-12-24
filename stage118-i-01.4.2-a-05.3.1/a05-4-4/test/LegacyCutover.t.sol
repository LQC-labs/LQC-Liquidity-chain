// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCCreatorRewardVault as Vault} from "legacy/LQCCreatorRewardVault.sol";
import {LQCPayoutGate as Gate} from "legacy/LQCPayoutGate.sol";
import {MockERC20} from "gasless/test/MockERC20.sol";

interface VmCutover {
    function prank(address caller) external;
    function expectRevert(bytes4 selector) external;
    function expectRevert() external;
    function addr(uint256 key) external returns(address);
    function sign(uint256 key,bytes32 digest) external returns(uint8,bytes32,bytes32);
    function warp(uint256 timestamp) external;
}

contract RecoveryFixtureCutover {
    address public immutable governance=msg.sender;
    Gate public payout;
    constructor() {}
    function recover(Gate gate) external {
        require(msg.sender==governance);
        payout=gate;
        gate.recoverHold(gate.policyVersion(),gate.epoch(),gate.recoveryNonce());
    }
}

contract LegacyCutoverTest {
    VmCutover private constant vm=VmCutover(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant KEY=123;
    address private constant TREASURY=address(101);
    address private constant FINANCE=address(102);
    address private constant RISK=address(103);
    address private constant EXECUTOR=address(104);
    bytes32 private constant BOOK=bytes32(uint256(1));
    bytes32 private constant SOURCE=bytes32(uint256(2));
    bytes32 private constant ALIAS=bytes32(uint256(3));
    Vault private vault;
    MockERC20 private token;
    Gate private gate;
    RecoveryFixtureCutover private recovery;
    bytes32 private reward;
    address private recipient;

    function setUp() public {
        vm.warp(1000);
        recipient=vm.addr(KEY);
        vault=new Vault(TREASURY,FINANCE,address(this));
        recovery=new RecoveryFixtureCutover();
        gate=vault.configurePayoutGate(RISK,address(recovery));
        recovery.recover(gate);
        vault.bindPayoutExecutor(EXECUTOR);
        token=new MockERC20("local", "LOC");
        vault.setAsset(address(token),true);
        vault.setPaymentsEnabled(true);
        token.mint(TREASURY,100);
        vm.prank(TREASURY);token.approve(address(vault),100);
        vm.prank(TREASURY);vault.fund(BOOK,Vault.Category.NetRevenue,address(token),100);
        vm.prank(FINANCE);reward=vault.confirm(SOURCE,BOOK,Vault.Category.NetRevenue,address(token),recipient,35);
    }

    function request(uint64 deadline) private view returns(Vault.Payout memory) {
        return Vault.Payout(reward,address(token),recipient,35,0,deadline);
    }

    function approve(Vault.Payout memory p) private {
        vm.prank(FINANCE);vault.approvePayout(p);
    }

    function permit(bytes32 digest,uint64 deadline) private {
        uint256 policy=gate.policyVersion();
        uint256 epoch=gate.epoch();
        vm.prank(RISK);gate.permitWithEvidence(digest,policy,epoch,SOURCE,deadline);
    }

    function sign(bytes32 digest) private returns(bytes memory) {
        (uint8 v,bytes32 r,bytes32 s)=vm.sign(KEY,digest);
        return abi.encodePacked(r,s,v);
    }

    function pay(Vault.Payout memory p,bytes memory sig) private {
        vm.prank(EXECUTOR);vault.executeApprovedPayout(p,sig);
    }

    function testPaymentAndGateHoldStillPermitSameObligationUnderNewSource() public {
        vault.setPaymentsEnabled(false);
        vm.prank(RISK);gate.setHold(true);
        vm.expectRevert(Vault.InvalidReward.selector);
        vm.prank(FINANCE);vault.confirm(SOURCE,BOOK,Vault.Category.NetRevenue,address(token),recipient,35);
        vm.prank(FINANCE);bytes32 duplicate=vault.confirm(ALIAS,BOOK,Vault.Category.NetRevenue,address(token),recipient,35);
        require(duplicate!=reward && vault.usedSource(ALIAS) && vault.outstandingRewards()==2);
        (uint256 actual,uint256 assigned,uint256 budget,uint256 unpaid,uint256 paid,uint256 unallocated)=
            vault.assetReconciliation(address(token));
        require(actual==100&&assigned==100&&budget==30&&unpaid==70&&paid==0&&unallocated==0);
    }

    function testAssetDisableBlocksRegistrationAndPaymentButReenableRestoresRegistration() public {
        Vault.Payout memory p=request(1060);
        bytes memory sig=sign(vault.payoutDigest(p));
        vault.setAsset(address(token),false);
        vm.expectRevert(Vault.InvalidReward.selector);
        vm.prank(FINANCE);vault.confirm(ALIAS,BOOK,Vault.Category.NetRevenue,address(token),recipient,35);
        vm.expectRevert(Vault.InvalidReward.selector);
        vm.prank(TREASURY);vault.fund(BOOK,Vault.Category.NetRevenue,address(token),1);
        vm.expectRevert(Vault.InvalidReward.selector);pay(p,sig);
        require(vault.accounted(address(token))==100&&vault.outstandingRewards()==1);
        vault.setAsset(address(token),true);
        vm.prank(FINANCE);vault.confirm(ALIAS,BOOK,Vault.Category.NetRevenue,address(token),recipient,35);
        require(vault.outstandingRewards()==2);
    }

    function testIrreversibleSealRequiresReciprocalVaultAndPreventsInPlaceSettlement() public {
        Vault successor=new Vault(TREASURY,FINANCE,address(this));
        successor.bindPredecessor(vault);
        vault.setPaymentsEnabled(false);
        vault.sealForMigration(successor);
        vm.expectRevert(Vault.Unauthorized.selector);
        vm.prank(FINANCE);vault.confirm(ALIAS,BOOK,Vault.Category.NetRevenue,address(token),recipient,35);
        vm.expectRevert(Vault.Unauthorized.selector);
        vm.prank(TREASURY);vault.fund(BOOK,Vault.Category.NetRevenue,address(token),1);
        vm.expectRevert(Vault.Unauthorized.selector);vault.setPaymentsEnabled(true);
        require(vault.migrationSealed()&&vault.outstandingRewards()==1&&vault.accounted(address(token))==100);
        require(token.balanceOf(address(successor))==0);
    }

    function testGateEpochInvalidatesPermitButReissueCanReviveUnrevokedDigest() public {
        Vault.Payout memory p=request(1060);
        approve(p);bytes32 digest=vault.payoutDigest(p);permit(digest,1060);
        bytes memory sig=sign(digest);
        vm.prank(RISK);gate.setHold(true);
        recovery.recover(gate);
        require(!gate.isPermitted(digest)&&vault.payoutApproval(reward)==digest);
        vm.expectRevert(Gate.HeldOrUnapproved.selector);pay(p,sig);
        permit(digest,1060);
        require(gate.isPermitted(digest));
        pay(p,sig);
        require(vault.payoutNonce(recipient)==1&&token.balanceOf(recipient)==35);
    }

    function testRetiredDigestCannotPayEvenWithNewPermitAndFreshApprovalSettlesExactlyOnce() public {
        Vault.Payout memory previous=request(1060);
        approve(previous);bytes32 digest=vault.payoutDigest(previous);permit(digest,1060);
        bytes memory oldSignature=sign(digest);
        vault.setPaymentsEnabled(false);
        vm.prank(RISK);gate.setHold(true);
        vm.prank(FINANCE);vault.revokePayout(reward);
        require(vault.retiredPayoutDigest(digest)&&vault.payoutApproval(reward)==0);
        recovery.recover(gate);
        vault.setPaymentsEnabled(true);
        vm.expectRevert(Vault.InvalidReward.selector);approve(previous);
        permit(digest,1060);
        vm.expectRevert(Vault.Unauthorized.selector);pay(previous,oldSignature);
        require(vault.accounted(address(token))==100&&vault.payoutNonce(recipient)==0&&!gate.used(digest));

        Vault.Payout memory fresh=request(1061);
        bytes32 next=vault.payoutDigest(fresh);
        require(next!=digest);
        approve(fresh);permit(next,1061);
        vm.expectRevert(Vault.Unauthorized.selector);pay(fresh,oldSignature);
        bytes memory freshSignature=sign(next);
        pay(fresh,freshSignature);
        vm.expectRevert(Vault.InvalidReward.selector);pay(fresh,freshSignature);
        (uint256 cash,uint256 assigned,uint256 budget,uint256 unpaid,uint256 paid,uint256 unallocated)=
            vault.assetReconciliation(address(token));
        require(gate.used(next)&&vault.payoutNonce(recipient)==1&&vault.outstandingRewards()==0);
        require(cash==65&&assigned==65&&budget==65&&unpaid==0&&paid==35&&unallocated==0);
    }

    function testUnauthorizedRecoveryAndRoleChangesFail() public {
        vault.setPaymentsEnabled(false);
        vm.prank(RISK);gate.setHold(true);
        uint256 policy=gate.policyVersion();
        uint256 epoch=gate.epoch();
        uint256 nonce=gate.recoveryNonce();
        vm.expectRevert(Gate.Unauthorized.selector);
        vm.prank(RISK);gate.recoverHold(policy,epoch,nonce);
        vm.expectRevert();vm.prank(FINANCE);recovery.recover(gate);
        vm.expectRevert(Vault.Unauthorized.selector);
        vm.prank(FINANCE);vault.setPaymentsEnabled(true);
        vm.expectRevert(Vault.Unauthorized.selector);vault.bindPayoutExecutor(address(111));
        vm.expectRevert(Vault.Unauthorized.selector);vault.configurePayoutGate(address(112),address(recovery));
        require(gate.held()&&!vault.paymentsEnabled()&&vault.payoutExecutor()==EXECUTOR&&vault.approver()==FINANCE);
    }
}
