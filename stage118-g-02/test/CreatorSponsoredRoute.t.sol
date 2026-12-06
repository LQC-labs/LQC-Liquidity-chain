// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LegacyFixture,CampaignFixture,RecoveryFixture} from "./CreatorIntegration.t.sol";
import {AggregatorFixture,ProxyFeedFixture} from "./CreatorAuthenticatedFeed.t.sol";
import {CreatorSpaceVault as Vault,ILegacyRewardSources,ISpaceCampaignRegistry} from "../src/CreatorSpaceVault.sol";
import {LQCGaslessSpaceCreatorAdapter as Adapter} from "../src/LQCGaslessSpaceCreatorAdapter.sol";
import {LQCCreatorQuoteApproval as Approval} from "../src/LQCCreatorQuoteApproval.sol";
import {LQCReviewedCreatorQuote as Reviewed} from "../src/LQCReviewedCreatorQuote.sol";
import {LQCCreatorPriceGuard as Guard} from "../src/LQCCreatorPriceGuard.sol";
import {LQCCreatorAuthenticatedFeedAdapter as Feed} from "../src/LQCCreatorAuthenticatedFeedAdapter.sol";
import {LQCGaslessServiceRegistry as Registry,ICreatorApprovalRoot,IGaslessServiceRoute} from "gasless/src/LQCGaslessServiceRegistry.sol";
import {LQCSponsoredRelay as Relay, INativeUsdQuote, IRelayNotional} from "gasless/src/LQCSponsoredRelay.sol";
import {LQCGaslessPolicy as Policy} from "gasless/src/LQCGaslessPolicy.sol";
import {LQCAccountFactory as Factory} from "gasless/src/LQCAccountFactory.sol";
import {LQCSmartAccount as Account} from "gasless/src/LQCSmartAccount.sol";
import {LQCPayoutGate as Gate} from "creator-core/LQCPayoutGate.sol";
import {ILaunchQuote} from "gasless/src/LQCGaslessLaunchpadAdapter.sol";
import {LocalQuote} from "gasless/test/LocalQuote.sol";
import {MockERC20} from "gasless/test/MockERC20.sol";

interface VmRoute {
    function warp(uint256) external;
    function chainId(uint256) external;
    function txGasPrice(uint256) external;
    function prank(address) external;
    function prank(address,address) external;
    function addr(uint256) external returns(address);
    function sign(uint256,bytes32) external returns(uint8,bytes32,bytes32);
    function expectRevert(bytes4) external;
    function expectRevert() external;
    function etch(address,bytes calldata) external;
}

contract FakeCreatorApproval {
    function quoteUsdE18(address,uint256) external pure returns(uint256,uint256){return(20 ether,1780000000);}
}

contract LegacyRegistryShape {
    address public immutable governance=msg.sender;
    uint256 public constant version=1;
}
contract CreatorSponsoredRouteTest {
    VmRoute constant vm=VmRoute(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant TREASURY=address(101);
    address constant FINANCE=address(102);
    address constant RISK=address(103);
    address constant BATCH=address(104);
    address constant ATTESTOR=address(105);
    address constant REVIEWER=address(106);
    address constant PAYER=address(107);
    uint256 constant KEY=0xA701;
    uint256 constant T=1780000000;
    uint256 constant GAS=2500000;
    bytes32 constant CAMPAIGN=bytes32(uint256(1));
    bytes32 constant E=keccak256("independent review fixture");
    Vault vault;
    Gate gate;
    MockERC20 token;
    Account account;
    Adapter adapter;
    Registry registry;
    Relay relay;
    Approval approval;
    Reviewed reviewedQuote;
    AggregatorFixture raw;
    AggregatorFixture witness;
    ProxyFeedFixture proxy;
    Feed primary;
    Feed secondary;
    Vault.Payout payout;
    bytes32 digest;

    function setUp() public {
        vm.chainId(97);vm.warp(T);vm.txGasPrice(1);
        token=new MockERC20("Unit","UNIT");
        raw=new AggregatorFixture();witness=new AggregatorFixture();proxy=new ProxyFeedFixture(raw);
        primary=feed(address(proxy),address(raw),keccak256("primary"));
        secondary=feed(address(witness),address(0),keccak256("witness"));
        reviewedQuote=new Reviewed(reviewInput(primary,secondary));
        approval=newRoot(reviewedQuote);
        vault=new Vault(TREASURY,FINANCE,address(this),ILegacyRewardSources(address(new LegacyFixture())),ATTESTOR);
        RecoveryFixture guardian=new RecoveryFixture();
        gate=vault.configurePayoutGate(RISK,address(guardian));guardian.resume(gate);
        Factory factory=new Factory();
        account=Account(payable(factory.create(vm.addr(KEY),address(0),address(0),0)));
        LocalQuote notional=new LocalQuote();
        adapter=new Adapter(vault,factory,ILaunchQuote(address(notional)),BATCH);
        vault.bindPayoutExecutor(address(adapter));
        vault.bindSpaceRegistry(ISpaceCampaignRegistry(address(new CampaignFixture(address(vault)))));
        vault.setAsset(address(token),true);
        vm.prank(ATTESTOR);vault.setLegacyClearance(E);vault.setPaymentsEnabled(true);
        token.mint(TREASURY,100 ether);
        vm.prank(TREASURY);token.approve(address(vault),100 ether);
        vm.prank(TREASURY);vault.fund(CAMPAIGN,Vault.Category.NetRevenue,address(token),100 ether);
        registry=new Registry(address(this),REVIEWER);
        Registry.CreatorBinding memory b=binding(approval);
        review(b);registry.bindCreator(b);
        Policy policy=new Policy(address(this),RISK,97,1 ether,GAS,GAS*20,5);
        relay=new Relay(address(this),RISK,factory,policy,IRelayNotional(address(notional)),registry,address(registry).codehash);
        policy.beginOwnershipTransfer(address(relay));relay.acceptPolicy();
        relay.setToken(address(token),true);
        relay.setSponsor(PAYER,GAS*20);
        relay.setExtensionTarget(address(adapter),true);
        relay.setSettlementAuthority(address(relay.proofSettlement()));
        relay.setMonthlyPolicy(INativeUsdQuote(address(notional)),1000 ether,100 ether,50 ether);
        relay.resume();
        vm.prank(FINANCE);
        bytes32 id=vault.confirm(E,CAMPAIGN,Vault.Category.NetRevenue,address(token),address(account),20 ether);
        payout=Vault.Payout(id,address(token),address(account),20 ether,0,1780000110);
        vm.prank(FINANCE);vault.approvePayout(payout);
        digest=vault.payoutDigest(payout);
        uint256 policyVersion=gate.policyVersion();uint256 epoch=gate.epoch();
        vm.prank(RISK);gate.permitWithEvidence(digest,policyVersion,epoch,E,1780000100);
    }
    function feed(address f,address u,bytes32 id) private returns(Feed){
        return new Feed(Feed.Binding(97,address(token),address(token).codehash,18,f,f.codehash,8,
            keccak256("ASSET / USD"),id,u,u==address(0)?bytes32(0):u.codehash));
    }
    function reviewInput(Feed p,Feed w) private returns(Reviewed.Approval memory){
        Guard g=new Guard(address(token),18,Guard.Binding(address(p),p.feedId(),address(p).codehash,p.configurationHash()),
            Guard.Binding(address(w),w.feedId(),address(w).codehash,w.configurationHash()),120,30,500);
        return Reviewed.Approval(address(g),address(g).codehash,address(token),97,
            address(p),address(p).codehash,p.configurationHash(),address(w),address(w).codehash,w.configurationHash(),E);
    }
    function newRoot(Reviewed q) private returns(Approval){
        return new Approval(address(this),q,address(q).codehash,q.configurationHash(),E,address(token),97);
    }
    function binding(Approval a) private view returns(Registry.CreatorBinding memory){
        return Registry.CreatorBinding(address(adapter),address(adapter).codehash,ICreatorApprovalRoot(address(a)),
            address(a).codehash,reviewedQuote.configurationHash(),E,address(token));
    }
    function review(Registry.CreatorBinding memory b) private {
        bytes32 h=registry.creatorBindingHash(b);
        vm.prank(REVIEWER);registry.reviewCreator(h);
    }
    function sign(bytes32 d) private returns(bytes memory){
        (uint8 v,bytes32 r,bytes32 s)=vm.sign(KEY,d);return abi.encodePacked(r,s,v);
    }
    function claimCalls() private returns(Account.Call[] memory calls){
        calls=new Account.Call[](1);
        calls[0]=Account.Call(address(adapter),0,abi.encodeCall(adapter.claim,(payout,sign(account.signatureDigest(digest)))));
    }
    function envelope(Account.Call[] memory calls) private returns(Account.Authorization memory a,bytes memory sig,
        Relay.Sponsorship memory s,bytes memory approvalSignature)
    {
        a=Account.Authorization(account.callsHash(calls),address(relay),account.nonce(),account.epoch(),T+110,1);
        bytes32 d=account.executionDigest(a);
        sig=sign(d);
        s=Relay.Sponsorship(address(account),PAYER,address(token),20 ether,d,keccak256(sig),1500000,GAS,1,GAS,relay.policyVersion());
        approvalSignature=sign(account.signatureDigest(relay.sponsorshipDigest(s)));
    }
    function send(Account.Call[] memory calls,bool fail) private returns(bool result){
        (Account.Authorization memory a,bytes memory sig,Relay.Sponsorship memory s,bytes memory ss)=envelope(calls);
        if(fail)vm.expectRevert();
        vm.prank(PAYER,PAYER);result=relay.sponsor(calls,a,sig,s,ss);
    }
    function ensureUnpaid() private view {
        require(!gate.used(digest)&&vault.payoutNonce(address(account))==0&&vault.accounted(address(token))==100 ether);
        require(token.balanceOf(address(vault))==100 ether&&token.balanceOf(address(account))==0);
        require(relay.pendingUsdE18()==0&&relay.sponsorRemaining(PAYER)==GAS*20);
    }
    function ages(uint256 a,uint256 b) private {
        raw.setRound(1,100000000,a,a,1);
        witness.setRound(1,100000000,b,b,1);
    }
    function testE01ApprovedRelayPayout() public {
        require(send(claimCalls(),false));
        require(gate.used(digest)&&vault.payoutNonce(address(account))==1&&account.nonce()==1);
        require(token.balanceOf(address(account))==20 ether&&vault.accounted(address(token))==80 ether);
        require(relay.pendingUsdE18()>0);
    }
    function testE02UnreviewedQuoteBinding() public {
        Registry.CreatorBinding memory b=binding(approval);b.configuration=keccak256("unreviewed");
        vm.expectRevert(Registry.InvalidServiceBinding.selector);registry.bindCreator(b);
    }
    function testE03FakeApproval() public {
        Registry.CreatorBinding memory b=binding(approval);
        b.approval=ICreatorApprovalRoot(address(new FakeCreatorApproval()));b.approvalHash=address(b.approval).codehash;
        vm.expectRevert(Registry.InvalidServiceBinding.selector);registry.bindCreator(b);
    }
    function testE04DifferentApprovalAddressSameRuntime() public {
        Approval other=newRoot(reviewedQuote);require(address(other).codehash==address(approval).codehash);
        Registry.CreatorBinding memory b=binding(other);
        vm.expectRevert(Registry.InvalidServiceBinding.selector);registry.bindCreator(b);
    }
    function testE05WrongHashAfterReview() public {
        Registry.CreatorBinding memory b=binding(approval);b.approvalHash=E;review(b);
        vm.expectRevert(Registry.InvalidServiceBinding.selector);registry.bindCreator(b);
    }
    function testE06WrongConfigurationAfterReview() public {
        Registry.CreatorBinding memory b=binding(approval);b.configuration=keccak256("incorrect");review(b);
        vm.expectRevert(Registry.InvalidServiceBinding.selector);registry.bindCreator(b);
    }
    function testE07WrongEvidenceAfterReview() public {
        Registry.CreatorBinding memory b=binding(approval);b.evidence=keccak256("incorrect");review(b);
        vm.expectRevert(Registry.InvalidServiceBinding.selector);registry.bindCreator(b);
    }
    function testE08Revocation() public {approval.revoke();send(claimCalls(),true);ensureUnpaid();}
    function testE09LegacyRouteAndVersionInvalidation() public {
        Account.Call[] memory calls=claimCalls();
        (Account.Authorization memory a,bytes memory sig,Relay.Sponsorship memory s,bytes memory ss)=envelope(calls);
        Registry.CreatorBinding memory b=binding(approval);review(b);
        send(calls,true);
        registry.bindCreator(b);relay.bindExtensions(registry,address(registry).codehash);
        vm.expectRevert(Relay.Unauthorized.selector);vm.prank(PAYER,PAYER);relay.sponsor(calls,a,sig,s,ss);
        require(send(calls,false));
    }
    function testE09RejectOldRegistryAndAdapterAtBinding() public {
        LegacyRegistryShape legacy=new LegacyRegistryShape();
        Registry oldRegistry=Registry(address(legacy));
        bytes32 legacyHash=address(legacy).codehash;
        Factory factory=relay.factory();
        Policy policy=relay.policy();
        IRelayNotional notional=relay.oracle();
        vm.expectRevert();
        new Relay(address(this),RISK,factory,policy,notional,oldRegistry,legacyHash);

        Registry other=new Registry(address(this),REVIEWER);
        Registry.CreatorBinding memory b=binding(approval);
        b.target=address(legacy);b.targetHash=legacyHash;
        bytes32 h=other.creatorBindingHash(b);
        vm.prank(REVIEWER);other.reviewCreator(h);
        vm.expectRevert();other.bindCreator(b);
    }
    function testE10RegistryReplacement() public {
        Registry other=new Registry(address(this),REVIEWER);
        bytes32 hash=address(other).codehash;
        vm.expectRevert(Relay.InvalidRequest.selector);relay.bindExtensions(other,hash);
    }
    function testE11GenericAndAlternateRoutesCannotClaim() public {
        bytes4 selector=adapter.claim.selector;
        bytes32 hash=address(adapter).codehash;
        vm.expectRevert(Registry.InvalidServiceBinding.selector);
        registry.bind(address(token),selector,IGaslessServiceRoute(address(adapter)),hash,hash);
        Account.Call[] memory calls=claimCalls();calls[0].to=address(token);send(calls,true);ensureUnpaid();
    }
    function testE12SameUnderlying() public {
        Feed alias_=feed(address(raw),address(0),keccak256("alias"));
        Reviewed.Approval memory a=reviewInput(primary,alias_);
        vm.expectRevert(Reviewed.InvalidBinding.selector);new Reviewed(a);
    }
    function testE13ProxyChange() public {proxy.upgrade(new AggregatorFixture());send(claimCalls(),true);ensureUnpaid();}
    function testE14Age119() public {ages(T-119,T-119);require(send(claimCalls(),false));}
    function testE15Age120() public {ages(T-120,T-120);require(send(claimCalls(),false));}
    function testE16Age121() public {ages(T-121,T-120);send(claimCalls(),true);ensureUnpaid();}
    function testE17FutureAndZero() public {
        ages(T+1,T);send(claimCalls(),true);ages(0,T);send(claimCalls(),true);ensureUnpaid();
    }
    function testE18BothStale() public {ages(T-121,T-121);send(claimCalls(),true);ensureUnpaid();}
    function testE19TimeSkew() public {ages(T-31,T);send(claimCalls(),true);ensureUnpaid();}
    function testE20PriceDeviation() public {witness.setRound(1,106000000,T,T,1);send(claimCalls(),true);ensureUnpaid();}
    function testE21And22ReplaySameBlock() public {
        Account.Call[] memory calls=claimCalls();require(send(calls,false));uint256 pending=relay.pendingUsdE18();
        send(calls,true);require(relay.pendingUsdE18()==pending&&vault.payoutNonce(address(account))==1);
    }
    function testE23EpochChange() public {vm.prank(RISK);gate.setHold(true);send(claimCalls(),true);ensureUnpaid();}
    function testE24NonceChange() public {
        Account.Call[] memory calls=claimCalls();
        (Account.Authorization memory a,bytes memory sig,Relay.Sponsorship memory s,bytes memory ss)=envelope(calls);
        directPay(calls);
        vm.expectRevert(Relay.InvalidRequest.selector);vm.prank(PAYER,PAYER);relay.sponsor(calls,a,sig,s,ss);
        require(relay.pendingUsdE18()==0&&account.nonce()==1);
    }
    function directPay(Account.Call[] memory calls) private {
        Account.Authorization memory a=Account.Authorization(account.callsHash(calls),address(this),account.nonce(),account.epoch(),T+110,1);
        account.execute(calls,a,sign(account.executionDigest(a)));
    }
    function testE25And28NoReservationOnFailure() public {
        ages(T-121,T-121);send(claimCalls(),true);ensureUnpaid();
        ages(T,T);require(send(claimCalls(),false));require(relay.pendingUsdE18()>0);
    }
    function testE26DirectPayoutAfterRevocation() public {
        approval.revoke();Account.Call[] memory calls=claimCalls();send(calls,true);ensureUnpaid();
        directPay(calls);require(relay.pendingUsdE18()==0&&token.balanceOf(address(account))==20 ether);
    }

    function testTimeAttackSignedPriceExpiresBeforeSubmission() public {
        ages(T-119,T-119);
        Account.Call[] memory calls=claimCalls();
        (Account.Authorization memory a,bytes memory sig,Relay.Sponsorship memory s,bytes memory ss)=envelope(calls);
        require(gate.isPermitted(digest));
        vm.warp(T+2);
        require(gate.isPermitted(digest));
        vm.expectRevert(Guard.InvalidObservation.selector);
        vm.prank(PAYER,PAYER);relay.sponsor(calls,a,sig,s,ss);
        ensureUnpaid();
        require(account.nonce()==0&&!relay.spent(relay.sponsorshipDigest(s)));
        ages(T+2,T+2);
        vm.prank(PAYER,PAYER);require(relay.sponsor(calls,a,sig,s,ss));
    }
    function testTimeAttackGateBeforeExpiry() public {
        Account.Call[] memory calls=claimCalls();
        (Account.Authorization memory a,bytes memory sig,Relay.Sponsorship memory s,bytes memory ss)=envelope(calls);
        vm.warp(T+99);ages(T+99,T+99);
        require(gate.isPermitted(digest));
        vm.prank(PAYER,PAYER);require(relay.sponsor(calls,a,sig,s,ss));
        require(gate.used(digest)&&vault.payoutNonce(address(account))==1);
    }
    function testTimeAttackGateAtExpiry() public { rejectExpiredGate(T+100); }
    function testTimeAttackGateAfterExpiry() public { rejectExpiredGate(T+101); }
    function rejectExpiredGate(uint256 at) private {
        Account.Call[] memory calls=claimCalls();
        (Account.Authorization memory a,bytes memory sig,Relay.Sponsorship memory s,bytes memory ss)=envelope(calls);
        vm.warp(at);ages(at,at);
        require(!gate.isPermitted(digest)&&!gate.held());
        vm.expectRevert(Adapter.CreatorClaimUnavailable.selector);
        vm.prank(PAYER,PAYER);relay.sponsor(calls,a,sig,s,ss);
        ensureUnpaid();
        require(account.nonce()==0&&!relay.spent(relay.sponsorshipDigest(s)));
    }
    function testTimeAttackRecoveredGateRejectsOldEpoch() public {
        Account.Call[] memory calls=claimCalls();
        (Account.Authorization memory a,bytes memory sig,Relay.Sponsorship memory s,bytes memory ss)=envelope(calls);
        uint256 oldEpoch=gate.epoch();
        vm.prank(RISK);gate.setHold(true);
        RecoveryFixture(gate.guardian()).resume(gate);
        require(!gate.held()&&gate.epoch()==oldEpoch+2&&!gate.isPermitted(digest));
        vm.expectRevert(Adapter.CreatorClaimUnavailable.selector);
        vm.prank(PAYER,PAYER);relay.sponsor(calls,a,sig,s,ss);
        ensureUnpaid();
        require(account.nonce()==0&&!relay.spent(relay.sponsorshipDigest(s)));
        uint256 policy=gate.policyVersion();uint256 epoch=gate.epoch();
        vm.prank(RISK);gate.permitWithEvidence(digest,policy,epoch,E,1780000100);
        vm.prank(PAYER,PAYER);require(relay.sponsor(calls,a,sig,s,ss));
    }
    function testTimeAttackExactSignedEnvelopeReplay() public {
        Account.Call[] memory calls=claimCalls();
        (Account.Authorization memory a,bytes memory sig,Relay.Sponsorship memory s,bytes memory ss)=envelope(calls);
        bytes32 h=relay.sponsorshipDigest(s);
        vm.prank(PAYER,PAYER);require(relay.sponsor(calls,a,sig,s,ss));
        require(relay.spent(h));
        uint256 pending=relay.pendingUsdE18();uint256 remaining=relay.sponsorRemaining(PAYER);
        vm.expectRevert(Relay.InvalidRequest.selector);
        vm.prank(PAYER,PAYER);relay.sponsor(calls,a,sig,s,ss);
        require(relay.pendingUsdE18()==pending&&relay.sponsorRemaining(PAYER)==remaining);
        require(account.nonce()==1&&vault.payoutNonce(address(account))==1&&gate.used(digest));
        require(token.balanceOf(address(account))==20 ether&&vault.accounted(address(token))==80 ether);
    }
}
