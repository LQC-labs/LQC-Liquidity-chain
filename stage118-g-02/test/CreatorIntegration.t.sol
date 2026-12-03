// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {CreatorSpaceVault as Vault, ILegacyRewardSources, ISpaceCampaignRegistry} from "../src/CreatorSpaceVault.sol";
import {LQCGaslessSpaceCreatorAdapter as Adapter} from "../src/LQCGaslessSpaceCreatorAdapter.sol";
import {LQCAccountFactory as Factory} from "gasless/src/LQCAccountFactory.sol";
import {LQCSmartAccount as Account} from "gasless/src/LQCSmartAccount.sol";
import {LQCGaslessBudgetManager as Budget} from "gasless/src/LQCGaslessBudgetManager.sol";
import {LQCPayoutGate as Gate} from "creator-core/LQCPayoutGate.sol";
import {ILaunchQuote} from "gasless/src/LQCGaslessLaunchpadAdapter.sol";
import {MockERC20} from "gasless/test/MockERC20.sol";
import {LocalQuote} from "gasless/test/LocalQuote.sol";

interface Vm {
    function addr(uint256) external returns(address);
    function sign(uint256,bytes32) external returns(uint8,bytes32,bytes32);
    function prank(address) external;
    function expectRevert(bytes4) external;
    function warp(uint256) external;
}

contract LegacyFixture {
    mapping(bytes32=>bool) public usedSource;
}

contract CampaignFixture {
    address public immutable vault;
    constructor(address target) { vault=target; }
    function campaign(uint8 space) external pure returns(bytes32) {return bytes32(uint256(space));}
}

contract RecoveryFixture {
    address public immutable governance=msg.sender;
    Gate public payout;
    function resume(Gate gate) external {
        require(msg.sender==governance&&(address(payout)==address(0)||payout==gate));
        payout=gate;
        gate.recoverHold(gate.policyVersion(),gate.epoch(),gate.recoveryNonce());
    }
}

contract CreatorIntegrationTest {
    Vm constant vm=Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant TREASURY=address(101);
    address constant FINANCE=address(102);
    address constant RISK=address(103);
    address constant BATCH=address(104);
    address constant LEGACY_ATTESTOR=address(105);
    uint256 constant TEST_TIME=1_780_000_000;
    uint256 constant OWNER_KEY=0xA701;
    uint256 constant EOA_KEY=0xB701;
    bytes32 constant CAMPAIGN=bytes32(uint256(1));
    Vault vault;
    Gate gate;
    RecoveryFixture guardian;
    MockERC20 token;
    Account account;
    Adapter adapter;
    LocalQuote quote;

    function setUp() public {
        vm.warp(TEST_TIME);
        vault=new Vault(TREASURY,FINANCE,address(this),ILegacyRewardSources(address(new LegacyFixture())),LEGACY_ATTESTOR);
        guardian=new RecoveryFixture();
        gate=vault.configurePayoutGate(RISK,address(guardian));
        guardian.resume(gate);
        Factory factory=new Factory();
        account=Account(payable(factory.create(vm.addr(OWNER_KEY),address(107),address(108),bytes32(uint256(1)))));
        quote=new LocalQuote();
        adapter=new Adapter(vault,factory,ILaunchQuote(address(quote)),BATCH);
        vault.bindPayoutExecutor(address(adapter));
        vault.bindSpaceRegistry(ISpaceCampaignRegistry(address(new CampaignFixture(address(vault)))));
        token=new MockERC20("Test payout","TP");
        vault.setAsset(address(token),true);
        vm.prank(LEGACY_ATTESTOR);
        vault.setLegacyClearance(bytes32(uint256(1)));
        vault.setPaymentsEnabled(true);
        token.mint(TREASURY,100 ether);
        vm.prank(TREASURY);
        token.approve(address(vault),100 ether);
        vm.prank(TREASURY);
        vault.fund(CAMPAIGN,Vault.Category.NetRevenue,address(token),100 ether);
    }

    function signature(uint256 key,bytes32 digest) internal returns(bytes memory) {
        (uint8 v,bytes32 r,bytes32 s)=vm.sign(key,digest);
        return abi.encodePacked(r,s,v);
    }

    function approve(address to,bytes32 source) internal returns(Vault.Payout memory request){
        vm.prank(FINANCE);
        bytes32 id=vault.confirm(source,CAMPAIGN,Vault.Category.NetRevenue,address(token),to,20 ether);
        request=Vault.Payout(id,address(token),to,20 ether,0,uint64(block.timestamp+100));
        vm.prank(FINANCE);
        vault.approvePayout(request);
    }

    function permit(Vault.Payout memory request) internal {
        bytes32 digest=vault.payoutDigest(request);
        uint64 until=uint64(block.timestamp+100);
        uint256 policy=gate.policyVersion();
        uint256 epoch=gate.epoch();
        vm.prank(RISK);
        gate.permitWithEvidence(digest,policy,epoch,bytes32(uint256(1)),until);
    }

    function testSignedSmartAccountPayoutAndSponsorCostAreSeparate() public {
        Vault.Payout memory request=approve(address(account),bytes32(uint256(1)));
        permit(request);
        bytes memory proof=signature(OWNER_KEY,account.signatureDigest(vault.payoutDigest(request)));
        Account.Call[] memory calls=new Account.Call[](1);
        calls[0]=Account.Call(address(adapter),0,abi.encodeCall(adapter.claim,(request,proof)));
        (,,,uint256 usd,bytes memory context)=adapter.validate(calls,address(account),2);
        require(usd==20 ether);
        bytes memory before_=adapter.capture(context,address(account));
        Budget budget=new Budget();
        budget.configure(address(quote),1_000 ether);
        bytes32 costId=bytes32(uint256(11));
        budget.reserveMonthly(costId,1e12,false);
        Account.Authorization memory auth=Account.Authorization(account.callsHash(calls),address(this),0,1,block.timestamp+60,1 ether);
        account.execute(calls,auth,signature(OWNER_KEY,account.executionDigest(auth)));
        adapter.reconcile(context,before_,adapter.capture(context,address(account)));
        require(token.balanceOf(address(account))==20 ether);
        require(budget.monthlySpentUsdE18(budget.monthAt(TEST_TIME))==0);
        uint256 vaultAfter=vault.accounted(address(token));
        budget.recordMonthly(costId,bytes32(uint256(12)),TEST_TIME,120_000 ether,false,5e11);
        require(budget.monthlySpentUsdE18(budget.monthAt(TEST_TIME))>0);
        require(vault.accounted(address(token))==vaultAfter&&token.balanceOf(address(account))==20 ether);
    }

    function testBatchCannotBypassRoleRecipientOrRisk() public {
        address recipient=vm.addr(EOA_KEY);
        Vault.Payout memory request=approve(recipient,bytes32(uint256(2)));
        bytes memory proof=signature(EOA_KEY,vault.payoutDigest(request));
        Vault.Payout[] memory requests=new Vault.Payout[](1);
        bytes[] memory signatures=new bytes[](1);
        requests[0]=request;
        signatures[0]=proof;
        vm.expectRevert(Adapter.CreatorClaimUnavailable.selector);
        vm.prank(FINANCE);
        adapter.pay(requests,signatures);
        vm.expectRevert(Gate.HeldOrUnapproved.selector);
        vm.prank(BATCH);
        adapter.pay(requests,signatures);
        permit(request);
        requests[0].recipient=address(account);
        vm.expectRevert(Vault.InvalidReward.selector);
        vm.prank(BATCH);
        adapter.pay(requests,signatures);
        requests[0].recipient=recipient;
        vm.prank(BATCH);
        adapter.pay(requests,signatures);
        require(token.balanceOf(recipient)==20 ether);
        vm.expectRevert(Vault.InvalidReward.selector);
        vm.prank(BATCH);
        adapter.pay(requests,signatures);
    }

    function testHoldAndReenableRetireOldApproval() public {
        Vault.Payout memory request=approve(vm.addr(EOA_KEY),bytes32(uint256(3)));
        permit(request);
        bytes32 digest=vault.payoutDigest(request);
        vm.prank(RISK);
        gate.setHold(true);
        require(vault.claimable(request.id)==0);
        Vault.Payout[] memory requests=new Vault.Payout[](1);
        requests[0]=request;
        bytes[] memory signatures=new bytes[](1);
        signatures[0]=signature(EOA_KEY,digest);
        vm.expectRevert(Adapter.CreatorClaimUnavailable.selector);
        vm.prank(BATCH);
        adapter.pay(requests,signatures);
        require(token.balanceOf(request.recipient)==0&&vault.payoutNonce(request.recipient)==0);
        guardian.resume(gate);
        require(!gate.held()&&vault.claimable(request.id)==0);
        vm.expectRevert(Gate.HeldOrUnapproved.selector);
        vm.prank(BATCH);
        adapter.pay(requests,signatures);
        permit(request);
        vm.prank(BATCH);
        adapter.pay(requests,signatures);
        require(token.balanceOf(request.recipient)==20 ether);
    }

    function testLegacyClearanceChangeRequiresNewAuthorization() public {
        Vault.Payout memory request=approve(vm.addr(EOA_KEY),bytes32(uint256(4)));
        permit(request);
        bytes32 old=vault.payoutDigest(request);
        vm.prank(LEGACY_ATTESTOR);
        vault.setLegacyClearance(bytes32(uint256(2)));
        require(!vault.paymentsEnabled());
        vault.setPaymentsEnabled(true);
        require(vault.claimable(request.id)==0&&old!=vault.payoutDigest(request));
        Vault.Payout[] memory requests=new Vault.Payout[](1);
        requests[0]=request;
        bytes[] memory signatures=new bytes[](1);
        signatures[0]=signature(EOA_KEY,old);
        vm.expectRevert(Vault.Unauthorized.selector);
        vm.prank(BATCH);
        adapter.pay(requests,signatures);
        vm.prank(FINANCE);
        vault.revokePayout(request.id);
        vm.prank(FINANCE);
        vault.approvePayout(request);
        permit(request);
        signatures[0]=signature(EOA_KEY,vault.payoutDigest(request));
        vm.prank(BATCH);
        adapter.pay(requests,signatures);
        require(token.balanceOf(request.recipient)==20 ether);
    }
}
