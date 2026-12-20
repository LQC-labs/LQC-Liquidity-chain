// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {KeyManagedAccount} from "./KeyManagedAccount.sol";
import {IProtectedToken} from "./HybridSmartAccount.sol";
import {IQShieldVerifier} from "./QShieldAdapter.sol";
import {FencedRelayPolicy,IExistingSpotRisk} from "./FencedRelayPolicy.sol";

interface ILaunchRights {
    struct ClaimView {uint256 contributed;uint256 allocated;uint256 paid;uint256 available;uint256 unvested;uint256 nextClaimAt;uint256 refundable;bool refunded;}
    function projectId() external view returns(uint256);
    function termsHash() external view returns(bytes32);
    function claimStatus(address) external view returns(ClaimView memory);
    function contribute(uint128) external;
    function claim() external;
    function refund() external;
}
interface ISpaceMembership {
    function applyCreator(uint8,uint256,bytes calldata) external;
    function activateCreator(uint256) external;
    function approveCreator(address,uint256) external;
}

/// @notice Fixed Launchpad participation and self rights, plus distinct
/// QShield ERC-1271 domains for Space membership and Creator payment.
contract ProtectedEcosystemAccount is KeyManagedAccount {
    struct Contribution {address sale;uint256 projectId;bytes32 termsHash;uint128 amount;uint256 accountNonce;uint64 deadline;uint64 transportEpoch;uint64 transportVersion;uint256 riskEpoch;}
    bytes32 private constant CONTRIBUTE=keccak256("LaunchContribution(address sale,uint256 projectId,bytes32 termsHash,uint128 amount,uint256 accountNonce,uint64 deadline,uint64 transportEpoch,uint64 transportVersion,uint256 riskEpoch)");
    bytes32 private constant CREATOR=keccak256("CreatorPayout(bytes32 payoutDigest,uint256 epoch,address relay,uint64 transportEpoch,uint64 transportVersion,uint256 riskEpoch)");
    bytes32 private constant MANAGER=keccak256("SpaceManagerPayout(bytes32 payoutDigest,uint256 epoch,address relay,uint64 transportEpoch,uint64 transportVersion,uint256 riskEpoch)");
    bytes32 private constant SPACE=keccak256("SpaceRegistration(bytes32 registrationDigest,uint256 epoch)");
    bytes32 private constant MEMBERSHIP=keccak256("SpaceMembership(address spaces,bytes32 callHash)");
    bool public immutable managerAccount;
    address public immutable policy;
    address public immutable operator;
    address public immutable incident;
    IExistingSpotRisk public immutable risk;
    bytes32 public immutable riskHash;
    IProtectedToken public immutable payment;
    address public immutable spaces;
    address public immutable vault;
    bytes32 public immutable spacesHash;
    bytes32 public immutable vaultHash;
    FencedRelayPolicy public immutable payoutRelay;
    bytes32 public immutable payoutRelayHash;
    mapping(address=>bytes32) public launchRuntime;
    address public relay;
    bytes32 public relayHash;

    error InvalidEcosystem();
    event Participation(bytes32 indexed digest,address indexed sale,uint256 nonce,uint256 amount);
    event MembershipExecuted(bytes32 indexed digest,bytes4 selector,uint256 nonce);

    constructor(address owner_,IProtectedToken idle,IQShieldVerifier verifier_,bytes32 verifierHash,bytes memory key,
        IProtectedToken payment_,address spaces_,address vault_,address[2] memory sales,IExistingSpotRisk risk_,
        FencedRelayPolicy payoutRelay_,address operator_,address incident_,bool isManager)
        KeyManagedAccount(owner_,idle,verifier_,verifierHash,key,[bytes32(0),bytes32(0),bytes32(0)],60,
            address(risk_),spaces_,bytes32(uint256(1)),Finance(payment_,spaces_,vault_,1))
    {
        if(address(idle)==address(payment_)||address(risk_).code.length==0||spaces_.code.length==0||vault_.code.length==0||
            address(payoutRelay_).code.length==0||operator_==address(0)||incident_==address(0)||operator_==incident_||
            operator_==msg.sender||incident_==msg.sender)revert InvalidEcosystem();
        managerAccount=isManager;policy=msg.sender;operator=operator_;incident=incident_;risk=risk_;riskHash=address(risk_).codehash;
        payment=payment_;spaces=spaces_;vault=vault_;spacesHash=spaces_.codehash;vaultHash=vault_.codehash;
        payoutRelay=payoutRelay_;payoutRelayHash=address(payoutRelay_).codehash;
        for(uint256 i;i<2;++i){
            if(sales[i].code.length==0||launchRuntime[sales[i]]!=0)revert InvalidEcosystem();
            launchRuntime[sales[i]]=sales[i].codehash;
        }
    }
    function bindRelay(FencedRelayPolicy candidate,bytes32 hash) external guarded {
        if(msg.sender!=policy||relay!=address(0)||address(candidate).code.length==0||address(candidate).codehash!=hash||
            candidate.target()!=address(this)||candidate.selector()!=this.executeContribution.selector||
            candidate.policy()!=policy||candidate.relayer()!=operator||candidate.incidentAuthority()!=incident||
            address(candidate.risk())!=address(risk)||candidate.riskRuntimeHash()!=riskHash)revert InvalidEcosystem();
        relay=address(candidate);relayHash=hash;
    }
    function contributionHash(Contribution calldata order) public pure returns(bytes32){
        return keccak256(abi.encode(CONTRIBUTE,order));
    }
    function executeContribution(Contribution calldata order,Authorization calldata auth,bytes calldata classical,
        bytes calldata publicKey,bytes calldata pq) external guarded
    {
        if(msg.sender!=relay||msg.sender.codehash!=relayHash)revert InvalidEcosystem();
        checkAuthorization(auth);
        if(auth.callsHash!=contributionHash(order)||auth.deadline!=order.deadline||order.deadline<=block.timestamp||
            order.accountNonce!=nonce||order.amount==0||launchRuntime[order.sale]==0||order.sale.codehash!=launchRuntime[order.sale]||
            ILaunchRights(order.sale).projectId()!=order.projectId||ILaunchRights(order.sale).termsHash()!=order.termsHash)
            revert InvalidEcosystem();
        FencedRelayPolicy transport=FencedRelayPolicy(relay);
        if(address(risk).codehash!=riskHash||risk.swapsPaused()||transport.frozen()||transport.epoch()!=order.transportEpoch||
            transport.policyVersion()!=order.transportVersion||risk.recoveryEpoch()!=order.riskEpoch||order.deadline>transport.leaseEnd())
            revert InvalidEcosystem();
        bytes32 digest=executionDigest(auth);checkProof(digest,classical,publicKey,pq);++nonce;
        if(!payment.approve(order.sale,order.amount))revert TransferFailed();
        ILaunchRights(order.sale).contribute(order.amount);
        if(!payment.approve(order.sale,0))revert TransferFailed();
        emit Participation(digest,order.sale,auth.nonce,order.amount);
    }
    function validate(Call calldata item,bytes4 selector) internal view override returns(Spend memory){
        if(launchRuntime[item.to]==0||item.to.codehash!=launchRuntime[item.to]||item.data.length!=68||
            (selector!=ILaunchRights.claim.selector&&selector!=ILaunchRights.refund.selector))revert InvalidAuthorization();
        (uint256 project,uint256 exact)=abi.decode(item.data[4:],(uint256,uint256));
        ILaunchRights sale=ILaunchRights(item.to);
        ILaunchRights.ClaimView memory position=sale.claimStatus(address(this));
        if(project!=sale.projectId()||exact==0||exact!=(selector==ILaunchRights.claim.selector?position.available:position.refundable))
            revert InvalidAuthorization();
        return Spend(IProtectedToken(address(0)),0,exact,0);
    }
    function membershipHash(bytes calldata data) public view returns(bytes32){
        return keccak256(abi.encode(MEMBERSHIP,spaces,keccak256(data)));
    }
    function applySpace(uint8 space,uint256 deadline,bytes calldata signature) external guarded{
        if(managerAccount||spaces.codehash!=spacesHash)revert InvalidEcosystem();
        // Spaces performs its own registration nonce and signature check.
        ISpaceMembership(spaces).applyCreator(space,deadline,signature);
    }
    function executeMembership(bytes calldata data,Authorization calldata auth,bytes calldata classical,bytes calldata publicKey,bytes calldata pq)
        external guarded
    {
        checkAuthorization(auth);
        if(spaces.codehash!=spacesHash||auth.callsHash!=membershipHash(data)||data.length<4)revert InvalidEcosystem();
        bytes4 selector=bytes4(data[:4]);
        if(managerAccount?(selector!=ISpaceMembership.approveCreator.selector||data.length!=68):
            (selector!=ISpaceMembership.activateCreator.selector||data.length!=36))revert InvalidEcosystem();
        bytes32 digest=executionDigest(auth);checkProof(digest,classical,publicKey,pq);++nonce;
        (bool ok,)=spaces.call(data);if(!ok)revert InvalidEcosystem();
        emit MembershipExecuted(digest,selector,auth.nonce);
    }
    function spaceDigest(bytes32 registration) public view returns(bytes32){
        return typed(keccak256(abi.encode(SPACE,registration,epoch)));
    }
    function creatorDigest(bytes32 payout) public view returns(bytes32){
        return typed(keccak256(abi.encode(managerAccount?MANAGER:CREATOR,payout,epoch,address(payoutRelay),payoutRelay.epoch(),
            payoutRelay.policyVersion(),risk.recoveryEpoch())));
    }
    function isValidSignature(bytes32 digest,bytes calldata signature) public view override returns(bytes4){
        if(signature.length!=5326)return 0xffffffff;
        if(msg.sender==spaces&&spaces.codehash==spacesHash){
            checkProof(spaceDigest(digest),signature[:65],signature[65:2017],signature[2017:]);
        } else if(msg.sender==vault&&vault.codehash==vaultHash&&address(payoutRelay).codehash==payoutRelayHash&&
            address(risk).codehash==riskHash&&!payoutRelay.frozen()&&!risk.swapsPaused()){
            checkProof(creatorDigest(digest),signature[:65],signature[65:2017],signature[2017:]);
        } else return 0xffffffff;
        return 0x1626ba7e;
    }
}
