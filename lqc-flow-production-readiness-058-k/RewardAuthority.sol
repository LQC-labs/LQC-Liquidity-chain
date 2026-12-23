// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface ITrialToken {
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner,address spender) external view returns (uint256);
    function approve(address spender,uint256 amount) external returns (bool);
}
interface ITrialVault {
    struct Payout { bytes32 id; address asset; address recipient; uint256 amount; uint256 nonce; uint64 deadline; }
    function treasury() external view returns(address);
    function activationAuthority() external view returns(address);
    function fund(bytes32 campaign,uint8 category,address asset,uint256 amount) external;
    function payoutGate() external view returns(address);
    function payoutApproval(bytes32 id) external view returns(bytes32);
    function payoutDigest(Payout calldata request) external view returns(bytes32);
}
interface ITrialFinance {
    function consensusVerifier() external view returns(address);
    function consensusRuntimeHash() external view returns(bytes32);
    function vault() external view returns(address);
    function asset() external view returns(address);
    function grants(bytes32 id) external view returns(bytes32,uint256,address,uint256,bytes32);
    function financeApproval(bytes32 id) external view returns(bytes32);
    function grantHeight(bytes32 id) external view returns(uint256);
    function operation(ITrialVault.Payout calldata request) external view returns(bytes32);
}
interface ITrialFinality { function isFinalized(uint256 chain,uint256 height,bytes32 hash) external view returns(bool); }
interface ITrialRisk { function swapsPaused() external view returns(bool); }
interface ITrialPayoutGate {
    function vault() external view returns(address);
    function guardian() external view returns(address);
    function risk() external view returns(address);
    function epoch() external view returns(uint256);
    function policyVersion() external view returns(uint256);
    function recoveryNonce() external view returns(uint256);
    function held() external view returns(bool);
    function permitWithEvidence(bytes32,uint256,uint256,bytes32,uint64) external;
    function setHold(bool) external;
    function recoverHold(uint256,uint256,uint256) external;
}

/// @notice A Safe-managed, single-asset funding entry point. It cannot pay a recipient.
contract RewardFunding {
    address public immutable authority;
    ITrialVault public immutable vault;
    ITrialToken public immutable asset;
    bytes32 public immutable assetHash;
    bool private funded;
    error InvalidFunding();
    constructor(address authority_,ITrialVault vault_,ITrialToken asset_) {
        if (authority_==address(0)||address(vault_)==address(0)||address(asset_).code.length==0) revert InvalidFunding();
        authority=authority_;vault=vault_;asset=asset_;assetHash=address(asset_).codehash;
    }
    function fund(bytes32 campaign,uint256 amount) external {
        if (msg.sender!=authority||funded||vault.treasury()!=address(this)||amount==0||campaign==0||address(asset).codehash!=assetHash) revert InvalidFunding();
        funded=true;
        uint256 held=asset.balanceOf(address(this));
        uint256 beforeVault=asset.balanceOf(address(vault));
        if (held!=amount||asset.allowance(address(this),address(vault))!=0||!asset.approve(address(vault),amount)) revert InvalidFunding();
        vault.fund(campaign,2,address(asset),amount);
        if (!asset.approve(address(vault),0)||asset.balanceOf(address(this))!=0||asset.balanceOf(address(vault))!=beforeVault+amount||asset.allowance(address(this),address(vault))!=0) revert InvalidFunding();
    }
}

/// @notice The existing V2 creator payout gate's risk and recovery interfaces
/// are bound to the independent reward finality and original finance approval.
/// Separate instances are deliberately used as risk and guardian principals.
contract RewardPermit {
    ITrialFinance public immutable finance;
    ITrialVault public immutable vault;
    ITrialRisk public immutable riskRegistry;
    address public immutable incident;
    bytes32 public immutable financeHash;
    bytes32 public immutable vaultHash;
    bytes32 public immutable riskHash;
    error InvalidPermit();
    constructor(ITrialFinance finance_,ITrialVault vault_,ITrialRisk risk_,address incident_) {
        if(address(finance_).code.length==0||address(vault_).code.length==0||address(risk_).code.length==0||incident_==address(0)) revert InvalidPermit();
        finance=finance_;vault=vault_;riskRegistry=risk_;incident=incident_;
        financeHash=address(finance_).codehash;vaultHash=address(vault_).codehash;riskHash=address(risk_).codehash;
    }
    function _gate() private view returns(ITrialPayoutGate g) {
        if(address(finance).codehash!=financeHash||address(vault).codehash!=vaultHash||address(riskRegistry).codehash!=riskHash||finance.vault()!=address(vault)) revert InvalidPermit();
        g=ITrialPayoutGate(vault.payoutGate());
        if(address(g).code.length==0||g.risk()!=address(this)||g.vault()!=address(vault)) revert InvalidPermit();
    }
    function hold() external { if(msg.sender!=incident) revert InvalidPermit(); _gate().setHold(true); }
    function permit(ITrialVault.Payout calldata request,uint256 height,bytes32 hash) external {
        ITrialPayoutGate g=_gate();
        (,uint256 cutoff,address recipient,uint256 amount,bytes32 grantHash)=finance.grants(request.id);
        bytes32 operation=finance.financeApproval(request.id);
        bytes32 digest=vault.payoutDigest(request);
        address verifier=finance.consensusVerifier();
        if(riskRegistry.swapsPaused()||g.held()||recipient!=request.recipient||amount!=request.amount||finance.asset()!=request.asset||cutoff>block.timestamp||grantHash!=hash||finance.grantHeight(request.id)!=height||hash==0||operation==0||finance.operation(request)!=operation||vault.payoutApproval(request.id)!=digest||request.deadline<=block.timestamp||verifier.codehash!=finance.consensusRuntimeHash()||!ITrialFinality(verifier).isFinalized(block.chainid,height,hash)) revert InvalidPermit();
        uint64 until=request.deadline;
        if(until>block.timestamp+120) until=uint64(block.timestamp+120);
        g.permitWithEvidence(digest,g.policyVersion(),g.epoch(),keccak256(abi.encode(block.chainid,address(finance),address(vault),request.id,digest,operation,height,hash,verifier,finance.consensusRuntimeHash(),g.policyVersion(),g.epoch(),until)),until);
    }
}
contract RewardRecovery {
    address public immutable governance;
    ITrialVault public immutable vault;
    ITrialFinance public immutable finance;
    ITrialRisk public immutable riskRegistry;
    bytes32 public immutable vaultHash;
    bytes32 public immutable financeHash;
    bytes32 public immutable riskHash;
    error InvalidRecovery();
    constructor(address governance_,ITrialVault vault_,ITrialFinance finance_,ITrialRisk risk_) {
        if(governance_==address(0)||address(vault_).code.length==0||address(finance_).code.length==0||address(risk_).code.length==0) revert InvalidRecovery();
        governance=governance_;vault=vault_;finance=finance_;riskRegistry=risk_;
        vaultHash=address(vault_).codehash;financeHash=address(finance_).codehash;riskHash=address(risk_).codehash;
    }
    function payout() external view returns(address) { return vault.payoutGate(); }
    function recover(uint256 policy,uint256 epoch,uint256 nonce,uint256 height,bytes32 hash) external {
        ITrialPayoutGate g=ITrialPayoutGate(vault.payoutGate());
        address verifier=finance.consensusVerifier();
        if(msg.sender!=governance||address(vault).codehash!=vaultHash||address(finance).codehash!=financeHash||address(riskRegistry).codehash!=riskHash||vault.activationAuthority()!=governance||finance.vault()!=address(vault)||riskRegistry.swapsPaused()||g.vault()!=address(vault)||g.guardian()!=address(this)||hash==0||verifier.codehash!=finance.consensusRuntimeHash()||!ITrialFinality(verifier).isFinalized(block.chainid,height,hash)) revert InvalidRecovery();
        g.recoverHold(policy,epoch,nonce);
    }
}
