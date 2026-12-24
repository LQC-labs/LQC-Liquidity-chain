// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "creator-core/interfaces/IERC20.sol";
import {SafeTransferLib} from "creator-core/libraries/SafeTransferLib.sol";

import {LQCPayoutGate} from "creator-core/LQCPayoutGate.sol";
import {LQCCreatorRevenueAllocation as RevenueAllocation} from "space/LQCCreatorRevenueAllocation.sol";
import {LQCServiceRevenueLedger as RevenueLedger} from "space/LQCServiceRevenueLedger.sol";
import {LQCServiceRevenueProof as RevenueVerifier} from "space/LQCServiceRevenueProof.sol";

import {CreatorObligationRegistry} from "./CreatorObligationRegistry.sol";

interface ISpaceCampaignRegistry {
    function vault() external view returns (address);
    function campaign(uint8 space) external view returns (bytes32);
}

interface ILegacyRewardSources {
    function usedSource(bytes32 source) external view returns (bool);
}

/// @notice Space rewards backed by dedicated Treasury deposits.
contract CreatorSpaceVault {
    using SafeTransferLib for address;

    enum Category { Production, Activity, NetRevenue }
    struct Reward {
        bytes32 source;
        bytes32 campaign;
        Category category;
        address asset;
        address recipient;
        uint256 amount;
        bool paid;
    }

    struct Payout {
        bytes32 id;
        address asset;
        address recipient;
        uint256 amount;
        uint256 nonce;
        uint64 deadline;
    }

    bytes32 private constant DOMAIN = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant PAYOUT = keccak256("Payout(bytes32 id,address asset,address recipient,uint256 amount,uint256 nonce,uint64 deadline,uint256 epoch)");

    address public immutable treasury;
    address public immutable approver;
    address public immutable activationAuthority;
    bool public paymentsEnabled;
    uint256 public payoutEpoch;
    mapping(bytes32 => uint256) public payoutApprovalEpoch;
    uint256 private unlocked = 1;
    mapping(address => bool) public allowedAsset;
    mapping(bytes32 => uint256) public available;
    mapping(address => uint256) public accounted;
    mapping(bytes32 => Reward) public rewards;
    mapping(bytes32 => bool) public usedSource;
    mapping(address => bytes32[]) private recipientRewards;

    address public payoutExecutor;
    mapping(address => uint256) public payoutNonce;
    mapping(bytes32 => bytes32) public payoutApproval;
    mapping(bytes32 => bool) public retiredPayoutDigest;

    struct AssetTotals {
        uint256 funded;
        uint256 confirmed;
        uint256 paid;
    }
    mapping(address => AssetTotals) public assetTotals;
    struct Schedule { uint256 nonce; uint64 deadline; }
    mapping(bytes32 => Schedule) public payoutSchedule;

    LQCPayoutGate public payoutGate;
    ILegacyRewardSources public immutable legacyVault;
    address public immutable legacyAttestor;
    CreatorObligationRegistry public immutable obligationRegistry;
    bytes32 public legacyClearance;
    ISpaceCampaignRegistry public spaceRegistry;
    mapping(bytes32 => bool) public spaceCampaign;
    uint256 public outstandingRewards;

    RevenueAllocation public revenueAllocation;
    bytes32 public revenueAllocationHash;
    address public authenticatedLedger;
    bytes32 public authenticatedLedgerHash;
    address public authenticatedVerifier;
    bytes32 public authenticatedVerifierHash;
    event AuthenticatedRevenueBound(address indexed ledger,address indexed verifier);
    bool public revenueAuthenticationHeld;
    event RevenueAuthenticationHold(bool held, uint256 epoch);

    // Emergency hold preserves all existing liabilities and invalidates approvals.
    function holdRevenueAuthentication() external guarded {
        if (msg.sender != activationAuthority && msg.sender != legacyAttestor) revert Unauthorized();
        if (revenueAuthenticationHeld) revert Unauthorized();
        revenueAuthenticationHeld = true;
        ++payoutEpoch;
        paymentsEnabled = false;
        emit PaymentPolicy(false);
        emit RevenueAuthenticationHold(true, payoutEpoch);
    }

    // Governance may clear the hold only after rechecking the original binding.
    // Payments remain disabled until separately activated.
    function clearRevenueAuthenticationHold() external guarded {
        if (msg.sender != activationAuthority || !revenueAuthenticationHeld || paymentsEnabled) revert Unauthorized();
        revenueAuthenticationHeld = false;
        _requireAuthenticatedRevenue();
        ++payoutEpoch;
        emit RevenueAuthenticationHold(false, payoutEpoch);
    }
    mapping(bytes32=>bool) public revenueFunded;
    mapping(bytes32=>bool) public revenueConfirmed;
    mapping(bytes32=>bytes32) public rewardRevenueEvent;
    event RevenueAllocationBound(address indexed allocation,bytes32 runtimeHash);
    event RevenueFunded(bytes32 indexed eventId,uint256 amount);
    event RevenueConfirmed(bytes32 indexed eventId,bytes32 creatorReward,bytes32 spaceReward);

    event PayoutGateBound(address indexed gate);
    event LegacyClearanceUpdated(bytes32 indexed evidence);
    event SpaceRegistryBound(address indexed registry);

    function bindSpaceRegistry(ISpaceCampaignRegistry registry) external guarded {
        if (msg.sender != activationAuthority || address(spaceRegistry) != address(0) ||
            address(registry).code.length == 0 || registry.vault() != address(this)) revert Unauthorized();
        spaceRegistry = registry;
        for (uint8 space = 1; space <= 10; ++space) {
            bytes32 campaign = registry.campaign(space);
            if (campaign == bytes32(0) || spaceCampaign[campaign]) revert InvalidReward();
            spaceCampaign[campaign] = true;
        }
        emit SpaceRegistryBound(address(registry));
    }

    /// @notice Independent attestation of reviewed legacy liabilities. This contract cannot move legacy assets.
    function setLegacyClearance(bytes32 evidence) external guarded {
        if (msg.sender != legacyAttestor) revert Unauthorized();
        ++payoutEpoch;
        legacyClearance = evidence;
        if (paymentsEnabled) {
            paymentsEnabled = false;
            emit PaymentPolicy(false);
        }
        emit LegacyClearanceUpdated(evidence);
    }

    function configurePayoutGate(address risk, address guardian) external guarded returns (LQCPayoutGate gate) {
        if (msg.sender != activationAuthority || address(payoutGate) != address(0)) revert Unauthorized();
        if (risk == legacyAttestor || guardian == legacyAttestor || risk == payoutExecutor || risk == approver || risk == treasury || risk == activationAuthority ||
            guardian == payoutExecutor || guardian == approver || guardian == treasury || guardian == activationAuthority) {
            revert Unauthorized();
        }
        gate = new LQCPayoutGate(address(this), risk, guardian);
        payoutGate = gate;
        emit PayoutGateBound(address(gate));
    }

    error Unauthorized();
    error InvalidReward();
    error InsufficientFunding();
    error TransfersDisabled();
    error TransferMismatch();
    error Reentrancy();

    event PayoutExecutorBound(address indexed executor);
    event PayoutApproved(bytes32 indexed id, bytes32 indexed digest);
    event PayoutRevoked(bytes32 indexed id);
    event AssetPolicy(address indexed asset, bool allowed);
    event PaymentPolicy(bool enabled);
    event Funded(bytes32 indexed campaign, Category indexed category, address indexed asset, uint256 amount);
    event Confirmed(bytes32 indexed id, bytes32 indexed source, address indexed recipient, address asset, uint256 amount);
    event Paid(bytes32 indexed id, address indexed recipient, address indexed asset, uint256 amount);

    constructor(address treasury_, address approver_, address activation_, ILegacyRewardSources legacy_, address attestor_) {
        if (treasury_ == address(0) || approver_ == address(0) || activation_ == address(0) ||
            treasury_ == approver_ || treasury_ == activation_ || approver_ == activation_) revert Unauthorized();
        if (address(legacy_).code.length == 0 || address(legacy_) == treasury_ ||
            attestor_ == address(0) || attestor_ == treasury_ || attestor_ == approver_ ||
            attestor_ == activation_ || attestor_ == address(legacy_)) revert Unauthorized();
        legacyVault = legacy_;
        legacyAttestor = attestor_;
        obligationRegistry = new CreatorObligationRegistry(activation_,attestor_,address(legacy_));
        treasury = treasury_;
        approver = approver_;
        activationAuthority = activation_;
    }

    modifier guarded() {
        if (unlocked != 1) revert Reentrancy();
        unlocked = 2;
        _;
        unlocked = 1;
    }

    function setAsset(address asset, bool allowed) external guarded {
        if (msg.sender != activationAuthority) revert Unauthorized();
        if (asset.code.length == 0) revert InvalidReward();
        allowedAsset[asset] = allowed;
        emit AssetPolicy(asset, allowed);
    }

    function bindPayoutExecutor(address executor) external guarded {
        if (msg.sender != activationAuthority || payoutExecutor != address(0) || executor == address(0) ||
            executor == legacyAttestor || executor == approver || executor == treasury || executor == activationAuthority ||
            (address(payoutGate) != address(0) && (executor == payoutGate.risk() || executor == payoutGate.guardian()))) revert Unauthorized();
        payoutExecutor = executor;
        emit PayoutExecutorBound(executor);
    }

    function setPaymentsEnabled(bool enabled) external guarded {
        if (msg.sender != activationAuthority) revert Unauthorized();
        if (enabled && (address(payoutGate) == address(0) || payoutExecutor == address(0) ||
            address(spaceRegistry) == address(0) || legacyClearance == bytes32(0))) revert Unauthorized();
        if (enabled) {
            _requireAuthenticatedRevenue();
            if (obligationRegistry.certifiedManifest() == bytes32(0)) revert Unauthorized();
        }
        if (!enabled && paymentsEnabled) ++payoutEpoch;
        paymentsEnabled = enabled;
        emit PaymentPolicy(enabled);
    }

    function book(bytes32 campaign, Category category, address asset) public pure returns (bytes32) {
        return keccak256(abi.encode(campaign, category, asset));
    }

    function assetReconciliation(address asset) external view returns (
        uint256 actual, uint256 assigned, uint256 availableBudget,
        uint256 unpaid, uint256 paid, uint256 unallocated
    ) {
        AssetTotals storage totals = assetTotals[asset];
        actual = IERC20(asset).balanceOf(address(this));
        assigned = accounted[asset];
        availableBudget = totals.funded - totals.confirmed;
        paid = totals.paid;
        unpaid = totals.confirmed - paid;
        if (actual < assigned) revert InsufficientFunding();
        if (availableBudget + unpaid != assigned) revert TransferMismatch();
        unallocated = actual - assigned;
    }

    function rewardCount(address recipient) external view returns (uint256) { return recipientRewards[recipient].length; }
    function rewardAt(address recipient, uint256 index) external view returns (bytes32) {
        return recipientRewards[recipient][index];
    }

    // Retain the selector but disable unauthenticated binding.
    function bindRevenueAllocation(RevenueAllocation,bytes32) external pure {
        revert Unauthorized();
    }

    /// @notice One-time strict-mode binding. The reviewed deployment manifest must select this path.
    function bindAuthenticatedRevenue(RevenueAllocation allocation,bytes32 allocationHash,
        RevenueLedger ledger,bytes32 ledgerHash,RevenueVerifier verifier,bytes32 verifierHash) external guarded {
        if(address(ledger).code.length==0||address(ledger).codehash!=ledgerHash||
           address(verifier).code.length==0||address(verifier).codehash!=verifierHash||
           address(allocation.ledger())!=address(ledger)||allocation.ledgerHash()!=ledgerHash||
           address(ledger.revenueVerifier())!=address(verifier)||ledger.revenueVerifierHash()!=verifierHash||
           verifier.chainId()!=block.chainid||verifier.reviewEvidence()==0)revert Unauthorized();
        _bindRevenueAllocation(allocation,allocationHash);
        authenticatedLedger=address(ledger);authenticatedLedgerHash=ledgerHash;
        authenticatedVerifier=address(verifier);authenticatedVerifierHash=verifierHash;
        emit AuthenticatedRevenueBound(address(ledger),address(verifier));
    }

    function _bindRevenueAllocation(RevenueAllocation allocation,bytes32 expectedHash) private {
        if(msg.sender!=activationAuthority||paymentsEnabled||outstandingRewards!=0||
            address(revenueAllocation)!=address(0)||address(allocation).code.length==0||
            address(allocation).codehash!=expectedHash||allocation.governance()!=activationAuthority||
            allocation.ledger().allocator()!=address(allocation)||
            allocation.ledger().allocatorHash()!=expectedHash)revert Unauthorized();
        revenueAllocation=allocation;revenueAllocationHash=expectedHash;
        emit RevenueAllocationBound(address(allocation),expectedHash);
    }

    /// @dev Binding permanently disables legacy discretionary funding/confirmation.
    /// Only event-specific Treasury deposits may back new revenue allocations.
    function fund(bytes32 campaign, Category category, address asset, uint256 amount) external guarded {
        // No new discretionary revenue funding on the strict candidate.
        revert Unauthorized();
    }

    function _fund(bytes32 campaign,Category category,address asset,uint256 amount) private {
        if (!allowedAsset[asset] || !spaceCampaign[campaign] || category != Category.NetRevenue || amount == 0) revert InvalidReward();
        IERC20 token = IERC20(asset);
        uint256 held = token.balanceOf(address(this));
        uint256 sender = token.balanceOf(msg.sender);
        if (held < accounted[asset]) revert InsufficientFunding();
        available[book(campaign, category, asset)] += amount;
        accounted[asset] += amount;
        assetTotals[asset].funded += amount;
        asset.safeTransferFrom(msg.sender, address(this), amount);
        if (token.balanceOf(address(this)) != held + amount || token.balanceOf(msg.sender) != sender - amount) {
            revert TransferMismatch();
        }
        emit Funded(campaign, category, asset, amount);
    }

    function confirm(bytes32 source, bytes32 campaign, Category category, address asset, address recipient, uint256 amount)
        external guarded returns (bytes32 id)
    {
        // No new discretionary revenue confirmation on the strict candidate.
        revert Unauthorized();
    }

    function _confirm(bytes32 source,bytes32 campaign,Category category,address asset,address recipient,uint256 amount)
        private returns(bytes32 id)
    {
        if(legacyClearance==bytes32(0))revert Unauthorized();
        if (source == bytes32(0) || usedSource[source] ||
            legacyVault.usedSource(source) || !spaceCampaign[campaign] || category != Category.NetRevenue || recipient == address(0) ||
            recipient == address(this) || amount == 0 || !allowedAsset[asset]) revert InvalidReward();
        bytes32 key = book(campaign, category, asset);
        if (amount > available[key] || IERC20(asset).balanceOf(address(this)) < accounted[asset]) {
            revert InsufficientFunding();
        }
        id = keccak256(abi.encode(block.chainid, address(this), source, campaign, category, asset, recipient, amount));
        available[key] -= amount;
        usedSource[source] = true;
        assetTotals[asset].confirmed += amount;
        rewards[id] = Reward(source, campaign, category, asset, recipient, amount, false);
        recipientRewards[recipient].push(id);
        ++outstandingRewards;
        emit Confirmed(id, source, recipient, asset, amount);
    }

    struct RevenuePayout {
        bytes32 campaign;address asset;address creator;address spaceOperator;address treasury;
        uint256 creatorAmount;uint256 spaceAmount;
    }
    function _requireAuthenticatedRevenue() private view {
        if (revenueAuthenticationHeld) revert Unauthorized();
        RevenueAllocation a = revenueAllocation;
        RevenueLedger l = RevenueLedger(authenticatedLedger);
        RevenueVerifier v = RevenueVerifier(authenticatedVerifier);
        if (address(a).code.length == 0 || address(a).codehash != revenueAllocationHash ||
            address(l).code.length == 0 || address(l).codehash != authenticatedLedgerHash ||
            address(v).code.length == 0 || address(v).codehash != authenticatedVerifierHash ||
            address(a.ledger()) != address(l) || a.ledgerHash() != authenticatedLedgerHash ||
            l.allocator() != address(a) || l.allocatorHash() != revenueAllocationHash ||
            address(l.revenueVerifier()) != address(v) || l.revenueVerifierHash() != authenticatedVerifierHash ||
            v.chainId() != block.chainid || v.reviewEvidence() == 0) revert Unauthorized();
    }

    function _revenue(bytes32 eventId) private view returns(RevenuePayout memory p) {
        _requireAuthenticatedRevenue();
        RevenueAllocation a=revenueAllocation;
        if(address(a)==address(0)||address(a).codehash!=revenueAllocationHash)revert Unauthorized();
        {
            if(authenticatedLedger==address(0)||authenticatedVerifier==address(0))revert Unauthorized();
            RevenueLedger l=RevenueLedger(authenticatedLedger);
            if(authenticatedLedger.codehash!=authenticatedLedgerHash||
               authenticatedVerifier.codehash!=authenticatedVerifierHash||
               address(a.ledger())!=authenticatedLedger||a.ledgerHash()!=authenticatedLedgerHash||
               address(l.revenueVerifier())!=authenticatedVerifier||
               l.revenueVerifierHash()!=authenticatedVerifierHash||l.verifiedBlock(eventId)==0)
                revert Unauthorized();
        }
        (p.campaign,p.asset,p.creator,p.spaceOperator,p.treasury,p.creatorAmount,p.spaceAmount)=a.payoutAllocation(eventId);
        if(p.treasury!=treasury||p.creatorAmount+p.spaceAmount==0)revert InvalidReward();
        RevenueLedger ledger = RevenueLedger(authenticatedLedger);
        RevenueLedger.Evidence memory origin = ledger.record(eventId).evidence;
        obligationRegistry.requireNewOnly(
            CreatorObligationRegistry.Origin(origin.sourceChain,origin.transactionHash,origin.eventIndex,origin.source,ledger.verifiedBlock(eventId)),
            CreatorObligationRegistry.Terms(p.asset,p.creator,p.spaceOperator,p.creatorAmount,p.spaceAmount)
        );
    }
    /// @notice Deposit exactly the two recipient shares; Treasury retains its own share.
    function fundRevenue(bytes32 eventId) external guarded {
        if(msg.sender!=treasury||revenueFunded[eventId])revert Unauthorized();
        RevenuePayout memory p=_revenue(eventId);
        revenueFunded[eventId]=true;
        _fund(p.campaign,Category.NetRevenue,p.asset,p.creatorAmount+p.spaceAmount);
        emit RevenueFunded(eventId,p.creatorAmount+p.spaceAmount);
    }
    /// @notice Finance cannot override the independently approved allocation.
    function confirmRevenue(bytes32 eventId) external guarded returns(bytes32 creatorReward,bytes32 spaceReward) {
        if(msg.sender!=approver||!revenueFunded[eventId]||revenueConfirmed[eventId])revert Unauthorized();
        RevenuePayout memory p=_revenue(eventId);
        revenueConfirmed[eventId]=true;
        if(p.creatorAmount!=0){
            creatorReward=_confirm(revenueSource(eventId,1),p.campaign,Category.NetRevenue,p.asset,p.creator,p.creatorAmount);
            rewardRevenueEvent[creatorReward]=eventId;
        }
        if(p.spaceAmount!=0){
            spaceReward=_confirm(revenueSource(eventId,2),p.campaign,Category.NetRevenue,p.asset,p.spaceOperator,p.spaceAmount);
            rewardRevenueEvent[spaceReward]=eventId;
        }
        emit RevenueConfirmed(eventId,creatorReward,spaceReward);
    }
    function revenueSource(bytes32 eventId,uint8 role) public pure returns(bytes32) {
        return keccak256(abi.encode(keccak256("LQC_CANONICAL_SERVICE_REVENUE_V1"),eventId,role));
    }

    function checkRevenueAuthentication() external view returns (bool) {
        _requireAuthenticatedRevenue();
        return true;
    }

    function checkRewardObligation(bytes32 id) external view returns(bool) {
        _checkRewardObligation(id);
        return true;
    }

    function _checkRewardObligation(bytes32 id) private view {
        bytes32 eventId=rewardRevenueEvent[id];
        if(eventId==0)revert InvalidReward();
        _revenue(eventId);
    }

    function claimable(bytes32 id) public view returns (uint256) {
        try this.checkRewardObligation(id) returns (bool valid) {
            if (!valid) return 0;
        } catch { return 0; }
        Reward storage reward = rewards[id];
        if (!paymentsEnabled || payoutApprovalEpoch[id] != payoutEpoch || !payoutGate.isPermitted(payoutApproval[id]) || reward.paid || reward.amount == 0 || !allowedAsset[reward.asset]) return 0;
        if (IERC20(reward.asset).balanceOf(address(this)) < accounted[reward.asset]) return 0;
        return reward.amount;
    }

    /// @dev Retain the legacy selector. Payouts use executeApprovedPayout.
    function claim(bytes32) external pure { revert Unauthorized(); }

    function payoutDigest(Payout calldata request) public view returns (bytes32) {
        bytes32 domain = keccak256(abi.encode(DOMAIN, keccak256("LQC Creator Space Vault"), keccak256("3"),
            block.chainid, address(this)));
        return keccak256(abi.encodePacked(hex"1901", domain, keccak256(abi.encode(
            PAYOUT, request.id, request.asset, request.recipient, request.amount, request.nonce, request.deadline, payoutEpoch))));
    }

    // Legacy selector cannot express the intended epoch.
    function approvePayout(Payout calldata) external pure { revert Unauthorized(); }

    function approvePayoutAtEpoch(Payout calldata request, uint256 expectedEpoch) external guarded {
        if (expectedEpoch != payoutEpoch) revert Unauthorized();
        if (msg.sender != approver || payoutExecutor == address(0) || !paymentsEnabled) revert Unauthorized();
        _requireAuthenticatedRevenue();
        _checkPayout(request);
        if (payoutApproval[request.id] != bytes32(0)) revert InvalidReward();
        bytes32 digest = payoutDigest(request);
        if (retiredPayoutDigest[digest]) revert InvalidReward();
        payoutApproval[request.id] = digest;
        payoutApprovalEpoch[request.id] = payoutEpoch;
        payoutSchedule[request.id] = Schedule(request.nonce, request.deadline);
        emit PayoutApproved(request.id, digest);
    }

    // Retire only a stale approval. Never mutate the underlying reward or debt.
    function retireStalePayout(bytes32 id, bytes32 expectedDigest, uint256 expectedEpoch) external guarded {
        if (msg.sender != approver || expectedEpoch != payoutEpoch) revert Unauthorized();
        bytes32 digest = payoutApproval[id];
        if (digest == bytes32(0) || digest != expectedDigest || payoutApprovalEpoch[id] == payoutEpoch)
            revert Unauthorized();
        retiredPayoutDigest[digest] = true;
        delete payoutApproval[id];
        delete payoutSchedule[id];
        delete payoutApprovalEpoch[id];
        emit PayoutRevoked(id);
    }

    function revokePayout(bytes32 id) external guarded {
        if (msg.sender != approver) revert Unauthorized();
        bytes32 digest = payoutApproval[id];
        if (digest == bytes32(0)) revert InvalidReward();
        retiredPayoutDigest[digest] = true;
        delete payoutApproval[id];
        delete payoutSchedule[id];
        delete payoutApprovalEpoch[id];
        emit PayoutRevoked(id);
    }

    /// @notice Read-only validation of the current approved request and its funding.
    /// @dev Not a reservation or authorization; execution independently checks all conditions.
    function previewPayout(Payout calldata request) external view returns (bytes32 digest, uint256 amount) {
        if (!paymentsEnabled || payoutExecutor == address(0)) revert TransfersDisabled();
        _requireAuthenticatedRevenue();
        _checkPayout(request);
        digest = _checkApproval(request);
        if (!payoutGate.isPermitted(digest)) revert Unauthorized();
        return (digest, request.amount);
    }

    function _checkApproval(Payout calldata request) private view returns (bytes32 digest) {
        digest = payoutDigest(request);
        if (payoutApprovalEpoch[request.id] != payoutEpoch || payoutApproval[request.id] != digest)
            revert Unauthorized();
    }

    function executeApprovedPayout(Payout calldata request, bytes calldata signature) external guarded {
        if (msg.sender != payoutExecutor || msg.sender == request.recipient) revert Unauthorized();
        if (!paymentsEnabled) revert TransfersDisabled();
        _requireAuthenticatedRevenue();
        _checkPayout(request);
        bytes32 digest = _checkApproval(request);
        if (!_signed(request.recipient, digest, signature)) revert Unauthorized();
        payoutGate.consume(digest);
        delete payoutApproval[request.id];
        delete payoutSchedule[request.id];
        delete payoutApprovalEpoch[request.id];
        ++payoutNonce[request.recipient];
        rewards[request.id].paid = true;
        --outstandingRewards;
        accounted[request.asset] -= request.amount;
        assetTotals[request.asset].paid += request.amount;
        IERC20 token = IERC20(request.asset);
        uint256 held = token.balanceOf(address(this));
        uint256 recipient = token.balanceOf(request.recipient);
        request.asset.safeTransfer(request.recipient, request.amount);
        if (token.balanceOf(address(this)) != held - request.amount ||
            token.balanceOf(request.recipient) != recipient + request.amount) revert TransferMismatch();
        emit Paid(request.id, request.recipient, request.asset, request.amount);
    }

    function _checkPayout(Payout calldata request) private view {
        _checkRewardObligation(request.id);
        Reward storage reward = rewards[request.id];
        if (reward.paid || request.amount == 0 || reward.amount != request.amount ||
            reward.asset != request.asset || reward.recipient != request.recipient ||
            request.nonce != payoutNonce[request.recipient] || request.deadline <= block.timestamp ||
            !allowedAsset[request.asset]) revert InvalidReward();
        if (IERC20(request.asset).balanceOf(address(this)) < accounted[request.asset]) revert InsufficientFunding();
    }

    function _signed(address signer, bytes32 digest, bytes calldata signature) private view returns (bool) {
        if (signer.code.length != 0) {
            (bool ok, bytes memory result) = signer.staticcall(abi.encodeWithSelector(bytes4(0x1626ba7e), digest, signature));
            if (!ok || result.length < 32) return false;
            // ERC-1271 returns ABI-encoded bytes4, left aligned with zero padding.
            // Load the full first word only after checking its length.
            bytes32 response;
            assembly ("memory-safe") {
                response := mload(add(result, 32))
            }
            return response == bytes32(bytes4(0x1626ba7e));
        }
        if (signature.length != 65) return false;
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly ("memory-safe") {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (uint256(s) > 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0 ||
            (v != 27 && v != 28)) return false;
        return ecrecover(digest, v, r, s) == signer;
    }
}
