// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

library RwaPreparation {
    bytes32 internal constant DOMAIN = keccak256("LQC RWA isolated preparation v1");
    struct Record {
        bytes32 intent;
        bytes32 registrationHash;
        address solver;
        uint256 solverNonce;
        uint256 registryEpoch;
        uint256 sourceGeneration;
        uint256 destinationGeneration;
        bytes32 destinationRoute;
        uint256 maximumDebit;
        uint256 quantity;
        uint256 observedPayment;
        uint256 expires;
    }

    function id(uint256 origin, address ledger, bytes32 scope, Record memory record) internal pure returns (bytes32) {
        return keccak256(abi.encode(DOMAIN, origin, ledger, scope, record));
    }
}
