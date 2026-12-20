// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ProtectedEcosystemAccount,ILaunchRights,ISpaceMembership} from "./ProtectedEcosystemAccount.sol";
import {SponsoredEcosystemAccount,ILaunchTerms} from "./SponsoredEcosystemAccount.sol";
import {FencedRelayPolicy} from "./FencedRelayPolicy.sol";
import {CreatorFinanceGate} from "./CreatorFinanceGate.sol";
import {IEcosystemSponsorship as Sponsor,EcosystemSponsorship as S} from "./EcosystemSponsorship.sol";

/// Read-only admission checks. The deploying account is the sole caller.
/// All signature verification, nonce updates and payment calls remain in the account.
contract EcosystemAdmissionChecks {
    address public immutable account=msg.sender;
    error InvalidEcosystem();
    error InvalidAuthorization();
    modifier bound() { if(msg.sender!=account)revert InvalidEcosystem(); _; }

    function checkBinding(FencedRelayPolicy candidate,bytes32 hash) external view bound {
        ProtectedEcosystemAccount a=ProtectedEcosystemAccount(account);
        if(address(candidate).code.length==0||address(candidate).codehash!=hash||
            candidate.target()!=account||candidate.selector()!=a.executeContribution.selector||
            candidate.policy()!=a.policy()||candidate.relayer()!=a.operator()||candidate.incidentAuthority()!=a.incident()||
            address(candidate.risk())!=address(a.risk())||candidate.riskRuntimeHash()!=a.riskHash())revert InvalidEcosystem();
    }

    function checkContribution(ProtectedEcosystemAccount.Contribution calldata o,uint256 deadline) external view bound {
        ProtectedEcosystemAccount a=ProtectedEcosystemAccount(account);
        if(deadline!=o.deadline||o.deadline<=block.timestamp||o.accountNonce!=a.nonce()||o.amount==0||
            a.launchRuntime(o.sale)==0||o.sale.codehash!=a.launchRuntime(o.sale)||
            ILaunchRights(o.sale).projectId()!=o.projectId||ILaunchRights(o.sale).termsHash()!=o.termsHash)revert InvalidEcosystem();
        _transport(a,FencedRelayPolicy(a.relay()),o.transportEpoch,o.transportVersion,o.riskEpoch,o.deadline,true);
    }

    function checkRights(address target,bytes calldata data,bytes4 selector) external view bound returns(uint256 exact) {
        ProtectedEcosystemAccount a=ProtectedEcosystemAccount(account);
        if(a.launchRuntime(target)==0||target.codehash!=a.launchRuntime(target)||data.length!=68||
            (selector!=ILaunchRights.claim.selector&&selector!=ILaunchRights.refund.selector))revert InvalidAuthorization();
        uint256 project;
        (project,exact)=abi.decode(data[4:],(uint256,uint256));
        ILaunchRights sale=ILaunchRights(target);
        ILaunchRights.ClaimView memory position=sale.claimStatus(account);
        if(project!=sale.projectId()||exact==0||exact!=(selector==ILaunchRights.claim.selector?position.available:position.refundable))
            revert InvalidAuthorization();
    }

    function checkMembership(bytes calldata data) external view bound returns(bytes4 selector) {
        ProtectedEcosystemAccount a=ProtectedEcosystemAccount(account);
        if(a.spaces().codehash!=a.spacesHash()||data.length<4)revert InvalidEcosystem();
        selector=bytes4(data[:4]);
        if(a.managerAccount()?(selector!=ISpaceMembership.approveCreator.selector||data.length!=68):
            (selector!=ISpaceMembership.activateCreator.selector||data.length!=36))revert InvalidEcosystem();
    }

    function signatureKind(address caller) external view bound returns(uint8) {
        ProtectedEcosystemAccount a=ProtectedEcosystemAccount(account);
        if(caller==a.spaces()&&a.spaces().codehash==a.spacesHash())return 1;
        if(caller==a.vault()&&a.vault().codehash==a.vaultHash()&&address(a.payoutRelay()).codehash==a.payoutRelayHash()&&
            address(a.risk()).codehash==a.riskHash()&&!a.payoutRelay().frozen()&&!a.risk().swapsPaused())return 2;
        return 0;
    }

    function creatorDigest(bytes32 payout) external view bound returns(bytes32) {
        ProtectedEcosystemAccount a=ProtectedEcosystemAccount(account);
        bytes32 kind=a.managerAccount()?keccak256("SpaceManagerPayout(bytes32 payoutDigest,uint256 epoch,address relay,uint64 transportEpoch,uint64 transportVersion,uint256 riskEpoch)"):
            keccak256("CreatorPayout(bytes32 payoutDigest,uint256 epoch,address relay,uint64 transportEpoch,uint64 transportVersion,uint256 riskEpoch)");
        return keccak256(abi.encodePacked(hex"1901",a.domainSeparator(),keccak256(abi.encode(kind,payout,a.epoch(),address(a.payoutRelay()),
            a.payoutRelay().epoch(),a.payoutRelay().policyVersion(),a.risk().recoveryEpoch()))));
    }

    function checkSponsored(Sponsor.Order calldata o,uint8 action,uint256 deadline) external view bound {
        ProtectedEcosystemAccount a=ProtectedEcosystemAccount(account);
        if(!S.valid(o,action,account)||o.accountNonce!=a.nonce()||o.deadline!=deadline||o.deadline<=block.timestamp)
            revert InvalidAuthorization();
        FencedRelayPolicy transport=action<=S.REFUND?FencedRelayPolicy(a.relay()):a.payoutRelay();
        bytes32 hash=action<=S.REFUND?a.relayHash():a.payoutRelayHash();
        if(address(transport)==address(0)||address(transport).codehash!=hash)revert InvalidEcosystem();
        _transport(a,transport,o.transportEpoch,o.transportVersion,o.riskEpoch,o.deadline,action==S.PARTICIPATE||action>=S.CREATOR);
    }

    function _transport(ProtectedEcosystemAccount a,FencedRelayPolicy t,uint64 epoch,uint64 version,uint256 riskEpoch,uint64 deadline,bool growth) private view {
        if(address(a.risk()).codehash!=a.riskHash()||t.frozen()||t.epoch()!=epoch||t.policyVersion()!=version||
            a.risk().recoveryEpoch()!=riskEpoch||deadline>t.leaseEnd()||(growth&&a.risk().swapsPaused()))revert InvalidEcosystem();
    }

    function checkLaunch(Sponsor.Order calldata o,uint8 action) external view bound {
        ProtectedEcosystemAccount a=ProtectedEcosystemAccount(account);
        ILaunchRights sale=ILaunchRights(o.target);
        if(a.launchRuntime(o.target)==0||o.target.codehash!=a.launchRuntime(o.target)||sale.projectId()!=o.projectId||sale.termsHash()!=o.termsHash)
            revert InvalidEcosystem();
        (address saleToken,address paymentToken,,,,,,,)=ILaunchTerms(o.target).terms();
        if(paymentToken!=address(a.payment())||o.asset!=(action==S.CLAIM?saleToken:paymentToken))revert InvalidEcosystem();
        if(action==S.PARTICIPATE){
            if(o.asset!=address(a.payment())||o.amount>type(uint128).max)revert InvalidEcosystem();
        } else {
            ILaunchRights.ClaimView memory position=sale.claimStatus(account);
            if(o.amount!=(action==S.CLAIM?position.available:position.refundable))revert InvalidEcosystem();
            if(action!=S.CLAIM&&o.asset!=address(a.payment()))revert InvalidEcosystem();
        }
    }

    function checkReward(Sponsor.Order calldata o,uint8 action) external view bound {
        SponsoredEcosystemAccount a=SponsoredEcosystemAccount(account);
        if(o.target!=a.vault()||a.vault().codehash!=a.vaultHash()||address(a.sponsoredExecutor()).codehash!=a.sponsoredExecutorHash()||
            (action==S.SPACE)!=a.managerAccount()||a.activePayoutDigest()!=0||a.activeSponsoredDigest()!=0)revert InvalidEcosystem();
        CreatorFinanceGate gate=a.sponsoredExecutor().gate();
        (bytes32 source,,address recipient,uint256 amount,bytes32 finalized)=gate.grants(o.rewardId);
        if(source!=o.source||recipient!=account||amount!=o.amount||finalized==0||o.asset!=gate.asset()||
            gate.financeApproval(o.rewardId)!=o.financeApproval||o.spaceId!=gate.SPACE())revert InvalidEcosystem();
    }
}
