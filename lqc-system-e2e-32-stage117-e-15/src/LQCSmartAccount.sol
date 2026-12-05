// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface IERC1271Owner {
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4);
}

/// @notice Constructor-initialized user account with signed execution and no protocol privileges.
contract LQCSmartAccount {
    struct Call { address to; uint256 value; bytes data; }
    struct Authorization {
        bytes32 callsHash;
        address executor;
        uint256 nonce;
        uint256 epoch;
        uint256 deadline;
        uint256 maxGasPrice;
    }

    error Unauthorized();
    error InvalidConfiguration();
    error InvalidAuthorization();
    error Reentered();
    error CallFailed(uint256 index, bytes reason);

    event Executed(bytes32 indexed digest, uint256 indexed nonce, address indexed executor);
    event OwnerNominated(address indexed nominee);
    event OwnerChanged(address indexed previousOwner, address indexed newOwner, uint256 epoch);
    event RecoveryConfigured(address indexed guardian, address indexed recoveryOwner);
    event RecoveryScheduled(uint256 readyAt);
    event RecoveryCancelled();

    uint256 public constant RECOVERY_DELAY = 2 days;
    uint256 private constant MAX_CALLS = 16;
    bytes4 private constant MAGIC = 0x1626ba7e;
    uint256 private constant HALF_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    bytes32 private constant DOMAIN = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant CALL = keccak256("Call(address to,uint256 value,bytes data)");
    bytes32 private constant EXECUTION = keccak256("Authorization(bytes32 callsHash,address executor,uint256 nonce,uint256 epoch,uint256 deadline,uint256 maxGasPrice)");
    bytes32 private constant SIGNATURE = keccak256("AccountSignature(bytes32 hash,uint256 epoch)");

    address public owner;
    address public pendingOwner;
    address public guardian;
    address public recoveryOwner;
    uint256 public recoveryReadyAt;
    uint256 public nonce;
    uint256 public epoch = 1;
    uint256 private unlocked = 1;

    constructor(address owner_, address guardian_, address recoveryOwner_) {
        if (owner_ == address(0) || owner_ == address(this)) revert InvalidConfiguration();
        owner = owner_;
        _setRecovery(guardian_, recoveryOwner_);
        emit OwnerChanged(address(0), owner_, epoch);
    }

    receive() external payable {}

    modifier guarded() {
        if (unlocked != 1) revert Reentered();
        unlocked = 2;
        _;
        unlocked = 1;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN, keccak256("LQC Smart Account"), keccak256("1"), block.chainid, address(this)));
    }

    function _typed(bytes32 hash) private view returns (bytes32) {
        return keccak256(abi.encodePacked(hex"1901", domainSeparator(), hash));
    }

    function executionDigest(Authorization calldata auth) public view returns (bytes32) {
        return _typed(keccak256(abi.encode(EXECUTION,auth.callsHash,auth.executor,auth.nonce,auth.epoch,auth.deadline,auth.maxGasPrice)));
    }

    function signatureDigest(bytes32 hash) public view returns (bytes32) {
        return _typed(keccak256(abi.encode(SIGNATURE,hash,epoch)));
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        return _valid(signatureDigest(hash),signature) ? MAGIC : bytes4(0xffffffff);
    }

    function callsHash(Call[] calldata calls) public pure returns (bytes32) {
        if (calls.length == 0 || calls.length > MAX_CALLS) revert InvalidAuthorization();
        bytes32[] memory hashes = new bytes32[](calls.length);
        for (uint256 i; i < calls.length; ++i) {
            Call calldata item = calls[i];
            hashes[i] = keccak256(abi.encode(CALL,item.to,item.value,keccak256(item.data)));
        }
        return keccak256(abi.encodePacked(hashes));
    }

    function execute(Call[] calldata calls, Authorization calldata auth, bytes calldata signature) external guarded {
        if (auth.executor != msg.sender || auth.nonce != nonce || auth.epoch != epoch || auth.deadline < block.timestamp ||
            tx.gasprice > auth.maxGasPrice || auth.callsHash != callsHash(calls)) revert InvalidAuthorization();
        bytes32 digest = executionDigest(auth);
        if (!_valid(digest,signature)) revert Unauthorized();
        ++nonce;
        for (uint256 i; i < calls.length; ++i) {
            Call calldata item = calls[i];
            if (item.to == address(0) || item.to == address(this)) revert InvalidAuthorization();
            (bool success, bytes memory result) = item.to.call{value:item.value}(item.data);
            if (!success) revert CallFailed(i,result);
        }
        emit Executed(digest,auth.nonce,msg.sender);
    }

    function nominateOwner(address nominee) external guarded onlyOwner {
        if (nominee == owner || nominee == address(this) || (nominee != address(0) &&
            (nominee == guardian || nominee == recoveryOwner))) revert InvalidConfiguration();
        pendingOwner = nominee;
        emit OwnerNominated(nominee);
    }

    function acceptOwnership() external guarded {
        if (msg.sender != pendingOwner || msg.sender == address(0)) revert Unauthorized();
        _changeOwner(msg.sender);
    }

    function setRecovery(address newGuardian, address newRecoveryOwner) external guarded onlyOwner {
        _setRecovery(newGuardian,newRecoveryOwner);
        ++epoch;
    }

    function invalidateAuthorizations() external guarded onlyOwner {
        ++epoch;
    }

    function scheduleRecovery() external guarded {
        if (msg.sender != guardian || recoveryReadyAt != 0) revert Unauthorized();
        recoveryReadyAt = block.timestamp + RECOVERY_DELAY;
        emit RecoveryScheduled(recoveryReadyAt);
    }

    function cancelRecovery() external guarded onlyOwner {
        if (recoveryReadyAt == 0) revert Unauthorized();
        recoveryReadyAt = 0;
        emit RecoveryCancelled();
    }

    function finishRecovery() external guarded {
        if (msg.sender != recoveryOwner || recoveryReadyAt == 0 || block.timestamp < recoveryReadyAt) revert Unauthorized();
        _changeOwner(msg.sender);
    }

    function _changeOwner(address newOwner) private {
        address previous = owner;
        owner = newOwner;
        pendingOwner = address(0);
        _setRecovery(address(0),address(0));
        ++epoch;
        emit OwnerChanged(previous,newOwner,epoch);
    }

    function _setRecovery(address newGuardian, address newRecoveryOwner) private {
        if ((newGuardian == address(0)) != (newRecoveryOwner == address(0)) ||
            (newGuardian != address(0) && (newGuardian == newRecoveryOwner || newGuardian == owner ||
            newRecoveryOwner == owner || newGuardian == address(this) || newRecoveryOwner == address(this) ||
            newGuardian == pendingOwner || newRecoveryOwner == pendingOwner))) revert InvalidConfiguration();
        guardian = newGuardian;
        recoveryOwner = newRecoveryOwner;
        recoveryReadyAt = 0;
        emit RecoveryConfigured(newGuardian,newRecoveryOwner);
    }

    function _valid(bytes32 digest, bytes calldata signature) private view returns (bool) {
        address signer = owner;
        if (signer.code.length != 0) {
            (bool ok, bytes memory result) = signer.staticcall(abi.encodeCall(IERC1271Owner.isValidSignature,(digest,signature)));
            return ok && result.length >= 32 && bytes4(result) == MAGIC;
        }
        if (signature.length != 65) return false;
        bytes32 r = bytes32(signature[:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        return uint256(s) <= HALF_ORDER && (v == 27 || v == 28) && ecrecover(digest,v,r,s) == signer;
    }
}
