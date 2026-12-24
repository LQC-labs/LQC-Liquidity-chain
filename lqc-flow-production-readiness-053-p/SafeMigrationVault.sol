// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ISafeRuntime, SafeLockGuard} from "./SafeLockGuard.sol";
import {ISafePolicy, SafeProtectedAuthority} from "./SafeProtectedAuthority.sol";
import {DualMlDsaPolicy} from "./DualMlDsaPolicy.sol";
import {VerifierBoundGate} from "./VerifierBoundGate.sol";

interface IMigrationAsset {
    function balanceOf(address account) external view returns(uint256);
    function allowance(address owner,address spender) external view returns(uint256);
    function transfer(address recipient,uint256 amount) external returns(bool);
}

/// @notice Single-asset custody candidate with a fixed, pre-existing creditor claim.
contract SafeMigrationVault {
    IMigrationAsset public immutable asset;
    ISafeRuntime public immutable source;
    SafeLockGuard public immutable primaryGuard;
    SafeLockGuard public immutable backupGuard;
    address public immutable primaryGate;
    address public immutable backupGate;
    address public immutable primaryVerifier;
    address public immutable backupVerifier;
    bytes32 public immutable primaryVerifierHash;
    bytes32 public immutable backupVerifierHash;
    DualMlDsaPolicy public immutable primaryPolicy;
    DualMlDsaPolicy public immutable backupPolicy;
    bytes32 public immutable primaryPolicyHash;
    bytes32 public immutable backupPolicyHash;
    bytes32 public immutable assetHash;
    uint256 public immutable threshold;
    uint256 public immutable ownerCount;
    uint256 public constant minimumRecoveryDelay=60 seconds;
    address public immutable creditor;
    uint256 public immutable migrationAmount;
    address[] private knownSpenders;

    uint256 public liability;
    bool public migrated;
    bool public recovered;
    bytes32 public migrationHash;
    uint256 public migrationDeadline;
    bytes32 public completedHash;

    error InvalidMigration();
    error AllowanceOutstanding();
    error Unauthorized();
    error RecoveryUnavailable();
    error ReservedAssets();

    event MigrationAuthorized(bytes32 indexed transactionHash,uint256 deadline);
    event MigrationCompleted(bytes32 indexed transactionHash,uint256 assets,uint256 reserved);
    event BackupActivated(address indexed authority,uint256 assets,uint256 reserved);
    event ClaimPaid(address indexed creditor,uint256 amount);

    constructor(IMigrationAsset asset_,ISafeRuntime source_,SafeLockGuard primaryGuard_,SafeLockGuard backupGuard_,
        address primaryGate_,address backupGate_,DualMlDsaPolicy primaryPolicy_,DualMlDsaPolicy backupPolicy_,
        address creditor_,uint256 amount_,uint256 liability_,address[] memory spenders_)
    {
        require(address(asset_).code.length!=0&&address(source_).code.length!=0&&address(primaryGuard_)!=address(0)&&
            address(backupGuard_)!=address(0)&&address(primaryGuard_)!=address(backupGuard_)&&primaryGate_!=backupGate_&&
            primaryGate_!=address(0)&&backupGate_!=address(0)&&
            creditor_!=address(0)&&creditor_!=address(this)&&liability_!=0&&amount_>=liability_&&spenders_.length>0);
        require(!primaryPolicy_.recovery()&&backupPolicy_.recovery()&&
            primaryPolicy_.primary()==backupPolicy_.primary()&&primaryPolicy_.independent()==backupPolicy_.independent()&&
            primaryPolicy_.primaryHash()==backupPolicy_.primaryHash()&&primaryPolicy_.independentHash()==backupPolicy_.independentHash()&&
            primaryPolicy_.primaryHash()!=primaryPolicy_.independentHash());
        asset=asset_;
        assetHash=address(asset_).codehash;
        source=source_;
        threshold=ISafePolicy(address(source_)).getThreshold();
        ownerCount=ISafePolicy(address(source_)).getOwners().length;
        primaryGuard=primaryGuard_;
        backupGuard=backupGuard_;
        primaryGate=primaryGate_;
        backupGate=backupGate_;
        primaryPolicy=primaryPolicy_;
        backupPolicy=backupPolicy_;
        primaryPolicyHash=address(primaryPolicy_).codehash;
        backupPolicyHash=address(backupPolicy_).codehash;
        primaryVerifier=address(primaryPolicy_.primary());
        backupVerifier=address(primaryPolicy_.independent());
        primaryVerifierHash=primaryPolicy_.primaryHash();
        backupVerifierHash=primaryPolicy_.independentHash();
        creditor=creditor_;
        migrationAmount=amount_;
        liability=liability_;
        knownSpenders=spenders_;
    }

    function checkInventory() public view {
        if(migrated||address(asset).codehash!=assetHash||asset.balanceOf(address(source))!=migrationAmount||
            asset.balanceOf(address(this))!=0) revert InvalidMigration();
        _checkAllowances();
    }

    function checkInstallInventory() external view {
        if(migrated||address(asset).codehash!=assetHash||asset.balanceOf(address(this))!=0)
            revert InvalidMigration();
        uint256 held=asset.balanceOf(address(source));
        if(held!=0&&held!=migrationAmount) revert InvalidMigration();
        _checkAllowances();
    }

    function primaryAvailable() public view returns(bool) {
        return primaryVerifier.codehash==primaryVerifierHash&&address(primaryPolicy).codehash==primaryPolicyHash&&
            _independentAvailable()&&_available(primaryGuard,primaryGate,primaryPolicy);
    }

    function backupAvailable() public view returns(bool) {
        if((primaryVerifier.code.length!=0&&primaryVerifier.codehash!=primaryVerifierHash)||
            (address(primaryPolicy).code.length!=0&&address(primaryPolicy).codehash!=primaryPolicyHash)||
            !_independentAvailable()||!_available(backupGuard,backupGate,backupPolicy)) return false;
        SafeProtectedAuthority policy=SafeProtectedAuthority(backupGate);
        ISafePolicy safe=ISafePolicy(address(backupGuard.safe()));
        return address(backupGuard.safe())!=address(source)&&policy.authority()==address(safe)&&
            address(policy.guard())==address(backupGuard)&&policy.threshold()==threshold&&
            safe.getThreshold()==threshold&&safe.getOwners().length==ownerCount&&
            policy.minimumDelay()>=minimumRecoveryDelay;
    }

    function _independentAvailable() private view returns(bool) {
        return backupVerifier.codehash==backupVerifierHash&&address(backupPolicy).codehash==backupPolicyHash;
    }

    function _available(SafeLockGuard guard,address gate,DualMlDsaPolicy verificationPolicy) private view returns(bool) {
        if(address(guard).code.length==0) return false;
        try guard.gate() returns(address boundGate) { if(boundGate!=gate) return false; } catch { return false; }
        try guard.checkPolicy() {} catch { return false; }
        try VerifierBoundGate(gate).verificationPolicy() returns(DualMlDsaPolicy boundPolicy) {
            return boundPolicy==verificationPolicy;
        } catch { return false; }
    }

    function transferHash(bytes memory data,uint256 nonce) public view returns(bytes32) {
        return source.getTransactionHash(address(asset),0,data,0,0,0,0,address(0),address(0),nonce);
    }

    function permitActive() public view returns(bool) {
        return migrationHash!=bytes32(0)&&block.timestamp<=migrationDeadline;
    }

    function authorizeMigration(uint256 deadline) external {
        if(msg.sender!=primaryGate) revert Unauthorized();
        if(permitActive()||deadline<=block.timestamp||deadline>block.timestamp+5 minutes||
            !primaryAvailable()||!backupAvailable()) revert InvalidMigration();
        checkInventory();
        bytes memory data=abi.encodeCall(IMigrationAsset.transfer,(address(this),migrationAmount));
        migrationHash=transferHash(data,source.nonce());
        migrationDeadline=deadline;
        emit MigrationAuthorized(migrationHash,deadline);
    }

    function checkTransfer(bytes32 transactionHash) external view {
        if(!permitActive()||transactionHash!=migrationHash||!primaryAvailable()||!backupAvailable())
            revert InvalidMigration();
        checkInventory();
    }

    function finishMigration(bytes32 transactionHash) external {
        if(msg.sender!=address(primaryGuard)) revert Unauthorized();
        if(migrated||!permitActive()||transactionHash!=migrationHash||address(asset).codehash!=assetHash||
            asset.balanceOf(address(source))!=0||asset.balanceOf(address(this))!=migrationAmount)
            revert InvalidMigration();
        _checkAllowances();
        migrated=true;
        completedHash=transactionHash;
        delete migrationHash;
        delete migrationDeadline;
        emit MigrationCompleted(transactionHash,migrationAmount,liability);
    }

    function activateBackup() external {
        if(msg.sender!=backupGate) revert Unauthorized();
        if(!migrated||recovered||primaryAvailable()||!backupAvailable()||address(asset).codehash!=assetHash||
            asset.balanceOf(address(this))<liability) revert RecoveryUnavailable();
        _checkAllowances();
        recovered=true;
        emit BackupActivated(backupGate,asset.balanceOf(address(this)),liability);
    }

    function spend(address recipient,uint256 amount) external {
        _checkController();
        if(address(asset).codehash!=assetHash||recipient==address(0)||recipient==address(this)||amount==0||
            asset.balanceOf(address(this))<amount+liability) revert ReservedAssets();
        _send(recipient,amount);
    }

    function payClaim() external {
        _checkController();
        uint256 due=liability;
        if(address(asset).codehash!=assetHash||due==0) revert ReservedAssets();
        liability=0;
        _send(creditor,due);
        emit ClaimPaid(creditor,due);
    }

    function _checkController() private view {
        if(!migrated||msg.sender!=(recovered?backupGate:primaryGate)||
            !(recovered?backupAvailable():primaryAvailable())) revert Unauthorized();
    }

    function _checkAllowances() private view {
        for(uint256 i;i<knownSpenders.length;++i){
            if(asset.allowance(address(source),knownSpenders[i])!=0||asset.allowance(address(this),knownSpenders[i])!=0)
                revert AllowanceOutstanding();
        }
    }

    function _send(address recipient,uint256 amount) private {
        uint256 beforeVault=asset.balanceOf(address(this));
        uint256 beforeRecipient=asset.balanceOf(recipient);
        if(!asset.transfer(recipient,amount)||asset.balanceOf(address(this))!=beforeVault-amount||
            asset.balanceOf(recipient)!=beforeRecipient+amount) revert ReservedAssets();
    }
}
