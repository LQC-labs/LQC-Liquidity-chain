// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {CreatorSpaceVault as Vault,ILegacyRewardSources,ISpaceCampaignRegistry} from "../src/CreatorSpaceVault.sol";
import {CreatorObligationRegistry as Registry} from "../src/CreatorObligationRegistry.sol";
import {LQCCreatorRewardVault as Legacy} from "legacy/LQCCreatorRewardVault.sol";
import {LQCServiceRevenueLedger as Ledger} from "space/LQCServiceRevenueLedger.sol";
import {LQCServiceRevenueProof as Proof} from "space/LQCServiceRevenueProof.sol";
import {LQCCreatorRevenueAllocation as Allocation} from "space/LQCCreatorRevenueAllocation.sol";
import {MockERC20} from "gasless/test/MockERC20.sol";

interface Vm {
    function prank(address sender) external;
    function chainId(uint256 chain) external;
    function roll(uint256 height) external;
    function warp(uint256 time) external;
    function expectRevert(bytes4 selector) external;
    function mockCall(address where,bytes calldata data,bytes calldata result) external;
}

contract Campaign {
    address public immutable vault;
    constructor(address v){vault=v;}
    function campaign(uint8 space) external pure returns(bytes32){return bytes32(uint256(space));}
}

contract CrossVaultObligationTest {
    Vm constant vm=Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant TREASURY=address(101);
    address constant FINANCE=address(102);
    address constant ATTESTOR=address(103);
    address constant REPORTER=address(104);
    address constant LEDGER_FINANCE=address(105);
    address constant ALLOCATION_REVIEWER=address(106);
    address constant CREATOR=address(107);
    address constant SPACE=address(108);
    bytes32 constant DOC=bytes32(uint256(1));
    bytes32 constant Hash=bytes32(uint256(2));
    bytes32 constant TX=bytes32(uint256(3));
    bytes32 constant CREATOR_ALIAS=bytes32(uint256(4));
    bytes32 constant SPACE_ALIAS=bytes32(uint256(5));
    Legacy old;
    Vault vault;
    Ledger ledger;
    Proof verifier;
    Registry registry;
    MockERC20 token;
    bytes32 id;

    function setUp() public {
        vm.chainId(97);vm.roll(100);vm.warp(1000);
        token=new MockERC20("Fixture","FIX");
        old=new Legacy(TREASURY,FINANCE,address(this));
        vault=new Vault(TREASURY,FINANCE,address(this),ILegacyRewardSources(address(old)),ATTESTOR);
        registry=vault.obligationRegistry();
        ledger=new Ledger(REPORTER,LEDGER_FINANCE);
        verifier=new Proof(address(this),address(this).codehash,97,DOC,2);
        bytes32 h=address(verifier).codehash;
        vm.prank(REPORTER);ledger.proposeVerifier(verifier,h);
        vm.prank(LEDGER_FINANCE);ledger.bindVerifier(verifier,h);
        Allocation a=new Allocation(ledger,address(this),ALLOCATION_REVIEWER,address(ledger).codehash);
        bytes32 ah=address(a).codehash;
        vm.prank(REPORTER);ledger.proposeAllocator(address(a),ah);
        vm.prank(LEDGER_FINANCE);ledger.bindAllocator(address(a),ah);
        Allocation.Policy memory policy=Allocation.Policy(CREATOR,SPACE,TREASURY,DOC,3000,2000,DOC);
        vm.prank(ALLOCATION_REVIEWER);a.propose(7,policy);
        a.activate(7,policy);
        vault.bindSpaceRegistry(ISpaceCampaignRegistry(address(new Campaign(address(vault)))));
        vault.setAsset(address(token),true);
        vm.prank(ATTESTOR);vault.setLegacyClearance(DOC);
        vault.bindAuthenticatedRevenue(a,ah,ledger,address(ledger).codehash,verifier,h);
        // The receipt verifier return is the sole synthetic proof fixture. The actual
        // Ledger, allocation, old Vault and new Vault execute their normal entrypoints.
        Proof.Proof memory proof;
        proof.height=80;proof.logIndex=1;
        id=ledger.eventId(97,TX,1);
        vm.mockCall(address(verifier),abi.encodeCall(verifier.verify,(proof)),
            abi.encode(Proof.Revenue(id,TX,7,address(token),100,Hash)));
        vm.prank(REPORTER);ledger.reportVerified(proof,0,DOC);
        vm.prank(LEDGER_FINANCE);ledger.review(id,true,DOC);
        a.allocate(id);
        token.mint(TREASURY,100);
        vm.prank(TREASURY);token.approve(address(vault),100);
        vm.prank(TREASURY);token.approve(address(old),100);
    }
    function origin() private view returns(Registry.Origin memory){
        return Registry.Origin(97,TX,1,address(this),Hash);
    }
    function terms() private view returns(Registry.Terms memory){
        return Registry.Terms(address(token),CREATOR,SPACE,30,20);
    }
    function certify() private {
        bytes32 commitment=registry.certificate(DOC,70,bytes32(uint256(7)));
        vm.prank(ATTESTOR);registry.proposeCertificate(commitment);
        registry.acceptCertificate(DOC,70,bytes32(uint256(7)));
    }
    function publish(Registry.Status status,Registry.Terms memory t) private {
        Registry.Origin memory o=origin();
        vm.prank(ATTESTOR);registry.publish(o,t,80,status,CREATOR_ALIAS,SPACE_ALIAS);
    }
    function blockedFunding() private {
        vm.expectRevert(Registry.BlockedObligation.selector);
        vm.prank(TREASURY);vault.fundRevenue(id);
        require(!vault.revenueFunded(id)&&token.balanceOf(address(vault))==0&&vault.outstandingRewards()==0);
    }
    function createLegacy(bytes32 source) private returns(bytes32 reward){
        old.setAsset(address(token),true);
        vm.prank(TREASURY);old.fund(DOC,Legacy.Category.NetRevenue,address(token),35);
        vm.prank(FINANCE);reward=old.confirm(source,DOC,Legacy.Category.NetRevenue,address(token),CREATOR,35);
    }
    function testNoCertificateOrUnverifiedSource() public {
        Registry.Terms memory t=terms();Registry.Origin memory o=origin();
        vm.expectRevert(Registry.BlockedObligation.selector);
        vm.prank(ATTESTOR);registry.publish(o,t,80,Registry.Status.NEW_ONLY,CREATOR_ALIAS,SPACE_ALIAS);
        blockedFunding();certify();blockedFunding();
    }
    function testLegacyPaidClassificationDeniesNewFunding() public {
        certify();publish(Registry.Status.LEGACY_PAID,terms());blockedFunding();
    }
    function testLegacyUnpaidUnderDifferentRewardAndSourceDeniesFunding() public {
        bytes32 oldReward=createLegacy(CREATOR_ALIAS);
        require(oldReward!=id && CREATOR_ALIAS!=vault.revenueSource(id,1));
        certify();publish(Registry.Status.NEW_ONLY,terms());blockedFunding();
        require(old.accounted(address(token))==35&&old.outstandingRewards()==1);
    }
    function testChangedAmountRecipientOrAttributionCannotChangeKeyOrPass() public {
        certify();
        Registry.Terms memory t=terms();t.creatorAmount=29;t.creator=address(109);
        publish(Registry.Status.NEW_ONLY,t);
        Registry.Origin memory actual=origin();Registry.Origin memory alias_=origin();
        alias_.service=address(110);alias_.verifiedBlock=DOC;
        require(registry.eventKey(actual)==registry.eventKey(alias_));
        blockedFunding();
    }
    function testNewVerifiedEventOnlyOnce() public {
        certify();publish(Registry.Status.NEW_ONLY,terms());
        vm.prank(TREASURY);vault.fundRevenue(id);
        vm.prank(FINANCE);(bytes32 creatorReward,bytes32 spaceReward)=vault.confirmRevenue(id);
        require(creatorReward!=spaceReward&&vault.outstandingRewards()==2&&vault.accounted(address(token))==50);
        vm.expectRevert(Vault.Unauthorized.selector);
        vm.prank(FINANCE);vault.confirmRevenue(id);
        require(vault.outstandingRewards()==2);
    }
    function testLateLegacyAliasRejectsConfirmationWithoutChangingBudgetOrApproval() public {
        certify();publish(Registry.Status.NEW_ONLY,terms());
        vm.prank(TREASURY);vault.fundRevenue(id);
        bytes32 oldId=createLegacy(SPACE_ALIAS);
        old.bindPayoutExecutor(address(109));
        Legacy.Payout memory request=Legacy.Payout(oldId,address(token),CREATOR,35,0,1050);
        vm.prank(FINANCE);old.approvePayout(request);
        bytes32 approval=old.payoutApproval(oldId);
        vm.expectRevert(Registry.BlockedObligation.selector);
        vm.prank(FINANCE);vault.confirmRevenue(id);
        require(vault.revenueFunded(id)&&!vault.revenueConfirmed(id)&&vault.outstandingRewards()==0);
        require(vault.accounted(address(token))==50&&token.balanceOf(address(vault))==50&&vault.payoutNonce(CREATOR)==0);
        require(old.accounted(address(token))==35&&old.outstandingRewards()==1&&old.payoutNonce(CREATOR)==0&&
            approval!=0&&old.payoutApproval(oldId)==approval);
    }
    function testLegacyAliasAfterNewApprovalBlocksPaymentAndPreservesBothBooks() public {
        certify();publish(Registry.Status.NEW_ONLY,terms());
        vm.prank(TREASURY);vault.fundRevenue(id);
        vm.prank(FINANCE);(bytes32 reward,)=vault.confirmRevenue(id);
        address executor=address(109);
        vault.configurePayoutGate(address(110),address(111));
        vault.bindPayoutExecutor(executor);
        vault.setPaymentsEnabled(true);
        Vault.Payout memory request=Vault.Payout(reward,address(token),CREATOR,30,0,1050);
        uint256 epoch=vault.payoutEpoch();
        vm.prank(FINANCE);vault.approvePayoutAtEpoch(request,epoch);
        bytes32 approval=vault.payoutApproval(reward);
        createLegacy(CREATOR_ALIAS);
        require(vault.claimable(reward)==0);
        vm.expectRevert(Registry.BlockedObligation.selector);
        vm.prank(executor);vault.executeApprovedPayout(request,"");
        require(vault.outstandingRewards()==2&&vault.accounted(address(token))==50&&token.balanceOf(address(vault))==50);
        require(vault.payoutNonce(CREATOR)==0&&approval!=0&&vault.payoutApproval(reward)==approval);
        require(old.outstandingRewards()==1&&old.accounted(address(token))==35);
    }
    function testHoldCannotBeReopenedUnderNewAliases() public {
        certify();publish(Registry.Status.NEW_ONLY,terms());
        registry.hold(id);blockedFunding();
        Registry.Origin memory o=origin();Registry.Terms memory t=terms();
        vm.expectRevert(Registry.BlockedObligation.selector);
        vm.prank(ATTESTOR);registry.publish(o,t,80,Registry.Status.NEW_ONLY,bytes32(uint256(20)),bytes32(uint256(21)));
    }
}
