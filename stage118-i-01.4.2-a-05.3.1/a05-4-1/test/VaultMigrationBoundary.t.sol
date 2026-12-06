// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCCreatorRewardVault as Legacy} from "legacy/LQCCreatorRewardVault.sol";
import {LQCPayoutGate as Gate} from "legacy/LQCPayoutGate.sol";
import {CreatorSpaceVault as Space, ILegacyRewardSources} from "space/CreatorSpaceVault.sol";
import {MockERC20} from "gasless/test/MockERC20.sol";

interface Vm {
    function addr(uint256 key) external returns(address);
    function sign(uint256 key,bytes32 digest) external returns(uint8,bytes32,bytes32);
    function prank(address caller) external;
    function expectRevert(bytes4 selector) external;
    function warp(uint256 timestamp) external;
    function chainId(uint256 value) external;
}

contract LocalRecovery {
    address public immutable governance;
    Gate public payout;
    constructor(address authority) { governance=authority; }
    function recover(Gate gate) external {
        require(msg.sender==governance);
        payout=gate;
        gate.recoverHold(gate.policyVersion(),gate.epoch(),gate.recoveryNonce());
    }
}

contract VaultMigrationBoundaryTest {
    Vm private constant vm=Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant KEY=123;
    uint64 private constant EXPIRY=1060;
    address private constant TREASURY=address(101);
    address private constant FINANCE=address(102);
    address private constant RISK=address(103);
    address private constant EXECUTOR=address(104);
    address private constant ATTESTOR=address(105);
    bytes32 private constant CAMPAIGN=bytes32(uint256(1));
    bytes32 private constant SOURCE=bytes32(uint256(2));
    Legacy private old;
    Space private space;
    Gate private gate;
    MockERC20 private token;
    address private recipient;
    bytes32 private id;

    function setUp() public {
        vm.chainId(97);
        vm.warp(1000);
        recipient=vm.addr(KEY);
        token=new MockERC20("local","LOC");
        old=new Legacy(TREASURY,FINANCE,address(this));
        space=new Space(TREASURY,FINANCE,address(this),ILegacyRewardSources(address(old)),ATTESTOR);
        LocalRecovery recovery=new LocalRecovery(address(this));
        gate=old.configurePayoutGate(RISK,address(recovery));
        recovery.recover(gate);
        old.setAsset(address(token),true);
        old.bindPayoutExecutor(EXECUTOR);
        old.setPaymentsEnabled(true);
        token.mint(TREASURY,100);
        vm.prank(TREASURY);token.approve(address(old),100);
        vm.prank(TREASURY);old.fund(CAMPAIGN,Legacy.Category.NetRevenue,address(token),100);
        vm.prank(FINANCE);id=old.confirm(SOURCE,CAMPAIGN,Legacy.Category.NetRevenue,address(token),recipient,35);
    }

    function payout() private view returns(Legacy.Payout memory) {
        return Legacy.Payout(id,address(token),recipient,35,0,EXPIRY);
    }

    function testA0541FrozenSourceCannotSealToSpaceOrTransfer() public {
        old.setPaymentsEnabled(false);
        vm.expectRevert(Legacy.Unauthorized.selector);
        old.migrateUnpaid(id);
        // Space does not implement the reciprocal predecessor/receipt ABI.
        (bool didSeal,)=address(old).call(abi.encodeCall(old.sealForMigration,(Legacy(address(space)))));
        require(!didSeal && !old.migrationSealed() && !old.migrated(id));
        require(old.accounted(address(token))==100 && old.outstandingRewards()==1);
        require(token.balanceOf(address(old))==100 && token.balanceOf(address(space))==0);
        require(space.outstandingRewards()==0 && space.legacyVault().usedSource(SOURCE));
    }

    function testA0541LegacyPaymentHoldRetainsLiabilityAndCanSettleOnceInPlace() public {
        Legacy.Payout memory req=payout();
        vm.prank(FINANCE);old.approvePayout(req);
        bytes32 digest=old.payoutDigest(req);
        uint256 policy=gate.policyVersion();
        uint256 epoch=gate.epoch();
        vm.prank(RISK);gate.permitWithEvidence(digest,policy,epoch,SOURCE,EXPIRY);
        (uint8 v,bytes32 r,bytes32 s)=vm.sign(KEY,digest);
        bytes memory signature=abi.encodePacked(r,s,v);
        old.setPaymentsEnabled(false);
        vm.expectRevert(Legacy.TransfersDisabled.selector);
        vm.prank(EXECUTOR);old.executeApprovedPayout(req,signature);
        require(old.outstandingRewards()==1 && !gate.used(digest));
        old.setPaymentsEnabled(true);
        // Payment pause by itself did not invalidate this original approval.
        vm.prank(EXECUTOR);old.executeApprovedPayout(req,signature);
        (,,,,,,bool paid)=old.rewards(id);
        require(paid && old.outstandingRewards()==0 && token.balanceOf(recipient)==35);
        (uint256 actual,uint256 assigned,uint256 budget,uint256 unpaid,uint256 paidTotal,uint256 unallocated)=
            old.assetReconciliation(address(token));
        require(actual==65 && assigned==65 && budget==65 && unpaid==0 && paidTotal==35 && unallocated==0);
        require(token.balanceOf(address(space))==0 && space.accounted(address(token))==0);
        vm.expectRevert(Legacy.InvalidReward.selector);
        vm.prank(EXECUTOR);old.executeApprovedPayout(req,signature);
    }

    function testA0541LegacySignatureInvalidForSpaceAndNewEpoch() public {
        bytes32 oldDigest=old.payoutDigest(payout());
        Space.Payout memory req=Space.Payout(id,address(token),recipient,35,0,EXPIRY);
        bytes32 first=space.payoutDigest(req);
        (uint8 v,bytes32 r,bytes32 s)=vm.sign(KEY,oldDigest);
        require(ecrecover(oldDigest,v,r,s)==recipient);
        require(first!=oldDigest && ecrecover(first,v,r,s)!=recipient);
        space.holdRevenueAuthentication();
        bytes32 second=space.payoutDigest(req);
        require(second!=first && ecrecover(second,v,r,s)!=recipient);
    }
}
