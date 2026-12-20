// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IQShieldVerifier {
    function verifyWithContext(bytes calldata publicKey,bytes calldata message,bytes calldata signature,bytes calldata context)
        external view returns (bool);
    function verify(bytes calldata publicKey,bytes calldata message,bytes calldata signature)
        external view returns (bool);
}

/// @notice Local measurement adapter for the empty-context QShield verifier ABI.
contract QShieldAdapter {
    IQShieldVerifier public immutable verifier;
    bytes32 public immutable runtimeHash;

    error VerifierIdentityMismatch();

    constructor(IQShieldVerifier target,bytes32 expectedRuntimeHash) {
        verifier=target;
        runtimeHash=expectedRuntimeHash;
        checkIdentity();
    }

    function checkIdentity() private view {
        if (address(verifier).code.length==0 || address(verifier).codehash!=runtimeHash)
            revert VerifierIdentityMismatch();
    }

    function verify(bytes calldata publicKey,bytes calldata message,bytes calldata signature)
        external view returns (bool)
    {
        checkIdentity();
        return verifier.verify(publicKey,message,signature);
    }
    function verifyWithContext(bytes calldata publicKey,bytes calldata message,bytes calldata signature,bytes calldata context)
        external view returns (bool)
    {
        checkIdentity();
        return verifier.verifyWithContext(publicKey,message,signature,context);
    }

}
