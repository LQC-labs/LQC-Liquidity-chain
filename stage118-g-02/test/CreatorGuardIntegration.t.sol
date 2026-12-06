// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {Vm,LegacyFixture,CampaignFixture,RecoveryFixture} from "./CreatorIntegration.t.sol";
import {CreatorSpaceVault as Vault,ILegacyRewardSources,ISpaceCampaignRegistry} from "../src/CreatorSpaceVault.sol";
import {LQCGaslessSpaceCreatorAdapter as Adapter} from "../src/LQCGaslessSpaceCreatorAdapter.sol";
import {LQCCreatorPriceGuard as Guard,ICreatorAuthenticatedQuote} from "../src/LQCCreatorPriceGuard.sol";
import {LQCAccountFactory as Factory} from "gasless/src/LQCAccountFactory.sol";
import {LQCSmartAccount as Account} from "gasless/src/LQCSmartAccount.sol";
import {LQCPayoutGate as Gate} from "creator-core/LQCPayoutGate.sol";
import {ILaunchQuote} from "gasless/src/LQCGaslessLaunchpadAdapter.sol";
import {MockERC20} from "gasless/test/MockERC20.sol";

contract IntegratedPriceSource is ICreatorAuthenticatedQuote {
    address immutable asset;
    bytes32 immutable feed;
    bytes32 public constant configurationHash=keccak256("integrated fixture only");
    uint256 public price=1 ether;
    uint256 public observedAt;
    constructor(address a,bytes32 f,uint256 at){asset=a;feed=f;observedAt=at;}
    function set(uint256 p,uint256 t) external {price=p;observedAt=t;}
    function observation(address a) external view returns(bytes32,uint8,uint8,uint256,uint256){
        require(a==asset);return(feed,18,18,price,observedAt);
    }
}

contract CreatorGuardIntegrationTest {
    Vm constant vm=Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant TREASURY=address(101);
    address constant FINANCE=address(102);
    address constant RISK=address(103);
    address constant BATCH=address(104);
    address constant ATTESTOR=address(105);
    uint256 constant T=1780000000;
    uint256 constant KEY=0xA701;
    bytes32 constant CAMPAIGN=bytes32(uint256(1));
    Vault vault; Gate gate; RecoveryFixture guardian; MockERC20 token;
    Account account; Adapter adapter; Guard guard; IntegratedPriceSource a; IntegratedPriceSource b;
    function setUp() public {
        vm.warp(T);
        vault=new Vault(TREASURY,FINANCE,address(this),ILegacyRewardSources(address(new LegacyFixture())),ATTESTOR);
        guardian=new RecoveryFixture(); gate=vault.configurePayoutGate(RISK,address(guardian)); guardian.resume(gate);
        Factory factory=new Factory();
        account=Account(payable(factory.create(vm.addr(KEY),address(107),address(108),bytes32(uint256(1)))));
        token=new MockERC20("Test payout","TP");
        bytes32 fa=keccak256("primary"); bytes32 fb=keccak256("witness");
        a=new IntegratedPriceSource(address(token),fa,T); b=new IntegratedPriceSource(address(token),fb,T);
        guard=new Guard(address(token),18,Guard.Binding(address(a),fa,address(a).codehash,a.configurationHash()),
          Guard.Binding(address(b),fb,address(b).codehash,b.configurationHash()),120,30,500);
        adapter=new Adapter(vault,factory,ILaunchQuote(address(guard)),BATCH);
        vault.bindPayoutExecutor(address(adapter));
        vault.bindSpaceRegistry(ISpaceCampaignRegistry(address(new CampaignFixture(address(vault)))));
        vault.setAsset(address(token),true);
        vm.prank(ATTESTOR);vault.setLegacyClearance(bytes32(uint256(1)));vault.setPaymentsEnabled(true);
        token.mint(TREASURY,100 ether);
        vm.prank(TREASURY);token.approve(address(vault),100 ether);
        vm.prank(TREASURY);vault.fund(CAMPAIGN,Vault.Category.NetRevenue,address(token),100 ether);
    }
    function sign(bytes32 d) internal returns(bytes memory){
        (uint8 v,bytes32 r,bytes32 s)=vm.sign(KEY,d);return abi.encodePacked(r,s,v);
    }
    function prepared() internal returns(Vault.Payout memory r,Account.Call[] memory calls,bytes32 digest){
        vm.prank(FINANCE);
        bytes32 id=vault.confirm(keccak256("guard integration"),CAMPAIGN,Vault.Category.NetRevenue,address(token),address(account),20 ether);
        r=Vault.Payout(id,address(token),address(account),20 ether,0,1780000100);
        vm.prank(FINANCE);vault.approvePayout(r);
        digest=vault.payoutDigest(r);uint256 policy=gate.policyVersion();uint256 epoch=gate.epoch();
        vm.prank(RISK);gate.permitWithEvidence(digest,policy,epoch,bytes32(uint256(1)),1780000100);
        calls=new Account.Call[](1);calls[0]=Account.Call(address(adapter),0,abi.encodeCall(adapter.claim,(r,sign(account.signatureDigest(digest)))));
    }
    function preserved(Vault.Payout memory r,bytes32 digest) internal view {
        require(vault.payoutApproval(r.id)==digest&&!gate.used(digest)&&vault.payoutNonce(address(account))==0);
        require(vault.outstandingRewards()==1&&vault.accounted(address(token))==100 ether&&token.balanceOf(address(vault))==100 ether&&token.balanceOf(address(account))==0);
    }
    function execute(Account.Call[] memory calls) internal {
        Account.Authorization memory auth=Account.Authorization(account.callsHash(calls),address(this),0,1,T+60,1 ether);
        account.execute(calls,auth,sign(account.executionDigest(auth)));
    }
    function testIntegratedGuardValidPayout() public {
        (Vault.Payout memory r,Account.Call[] memory calls,bytes32 d)=prepared();
        (,,,uint256 usd,bytes memory context)=adapter.validate(calls,address(account),2);require(usd==20 ether);
        bytes memory before_=adapter.capture(context,address(account));execute(calls);
        adapter.reconcile(context,before_,adapter.capture(context,address(account)));
        require(gate.used(d)&&vault.payoutNonce(address(account))==1&&token.balanceOf(address(account))==r.amount);
    }
    function testIntegratedGuardStaleBlocksSponsorNotDirectPayout() public {
        (Vault.Payout memory r,Account.Call[] memory calls,bytes32 d)=prepared();
        a.set(1 ether,T-121);
        vm.expectRevert(Guard.InvalidObservation.selector);adapter.validate(calls,address(account),2);
        preserved(r,d);execute(calls);require(gate.used(d)&&token.balanceOf(address(account))==r.amount);
    }
    function testIntegratedGuardDeviationPreservesAccounting() public {
        (Vault.Payout memory r,Account.Call[] memory calls,bytes32 d)=prepared();
        b.set(2 ether,T);
        vm.expectRevert(Guard.InvalidObservation.selector);adapter.validate(calls,address(account),2);preserved(r,d);
    }
    function testIntegratedGuardConservativeMinimum() public {
        (Vault.Payout memory r,Account.Call[] memory calls,bytes32 d)=prepared();
        a.set(49e16,T);b.set(50e16,T);
        vm.expectRevert(Adapter.CreatorClaimUnavailable.selector);adapter.validate(calls,address(account),2);preserved(r,d);
    }
    function testIntegratedGuardHoldAfterValidation() public {
        (Vault.Payout memory r,Account.Call[] memory calls,bytes32 d)=prepared();
        adapter.validate(calls,address(account),2);
        vm.prank(RISK);gate.setHold(true);
        vm.expectRevert(Adapter.CreatorClaimUnavailable.selector);adapter.validate(calls,address(account),2);preserved(r,d);
    }
    function testIntegratedGuardRevokedAfterValidation() public {
        (Vault.Payout memory r,Account.Call[] memory calls,bytes32 d)=prepared();
        adapter.validate(calls,address(account),2);
        vm.prank(FINANCE);vault.revokePayout(r.id);
        vm.expectRevert(Adapter.CreatorClaimUnavailable.selector);adapter.validate(calls,address(account),2);
        require(vault.payoutApproval(r.id)==bytes32(0)&&!gate.used(d)&&vault.payoutNonce(address(account))==0&&vault.accounted(address(token))==100 ether);
    }
}
