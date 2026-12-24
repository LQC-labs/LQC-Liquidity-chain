// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCLendingOracleManagerV2} from "approved/src/LQCLendingOracleManagerV2.sol";

/// @notice Optional two-signature renewal for the existing immutable price policy.
contract LQCLendingOracleManagerV2Signed is LQCLendingOracleManagerV2 {
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant OBSERVATION_TYPEHASH =
        keccak256("Observation(uint64 nonce,bytes32 finalizedBlockHash,uint64 observedAt,uint64 validUntil,address implementation,bytes32 implementationCodeHash,bytes32 policyHash)");
    uint256 private constant LOWER_HALF_ORDER =
        0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    struct Observation {
        // The finalized height is also the monotonic nonce shared with direct witness voting.
        uint64 nonce;
        bytes32 finalizedBlockHash;
        uint64 observedAt;
        uint64 validUntil;
        address implementation;
        bytes32 implementationCodeHash;
        bytes32 policyHash;
    }

    constructor(Roles memory roles, PythPolicy memory pyth, ReferencePolicy memory ref, MarketPolicy memory market)
        LQCLendingOracleManagerV2(roles, pyth, ref, market) {}

    function observationDigest(Observation calldata report) public view returns (bytes32) {
        bytes32 domain = keccak256(abi.encode(DOMAIN_TYPEHASH, keccak256("LQC Lending Oracle Observation"),
            keccak256("1"), block.chainid, address(this)));
        return keccak256(abi.encodePacked(hex"1901", domain, keccak256(abi.encode(OBSERVATION_TYPEHASH, report))));
    }

    /// @dev A permissionless submitter has no price or witness authority. The original
    /// witness entry point remains available for a single authorized mismatch report.
    function submitObservation(Observation calldata report, bytes calldata signatureA, bytes calldata signatureB) external {
        if (retired || report.nonce <= observationBlock || report.nonce >= block.number ||
            report.finalizedBlockHash == bytes32(0) || blockhash(report.nonce) != report.finalizedBlockHash ||
            report.observedAt > block.timestamp || report.validUntil <= block.timestamp ||
            uint256(report.validUntil) > uint256(report.observedAt) + MAX_OBSERVATION_SECONDS ||
            report.implementation != implementation || report.implementationCodeHash != implementationHash ||
            implementation.codehash != implementationHash || report.policyHash != policyHash) revert InvalidObservation();
        bytes32 digest = observationDigest(report);
        if (_recoverWitness(digest, signatureA) != observer || _recoverWitness(digest, signatureB) != secondObserver)
            revert InvalidSignature();
        observationBlock = report.nonce;
        observationUntil = report.validUntil;
        if (pendingObservationBlock != 0 && pendingObservationBlock <= report.nonce) {
            pendingObservationBlock = 0;
            pendingObservationUntil = 0;
            pendingObserver = address(0);
        }
        emit Observed(report.nonce, report.validUntil);
    }

    function _recoverWitness(bytes32 digest, bytes calldata signature) private pure returns (address) {
        if (signature.length != 65) revert InvalidSignature();
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        if ((v != 27 && v != 28) || uint256(s) > LOWER_HALF_ORDER) revert InvalidSignature();
        return ecrecover(digest, v, bytes32(signature[:32]), s);
    }
}
