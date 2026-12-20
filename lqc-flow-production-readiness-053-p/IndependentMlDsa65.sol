// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {MLDSA} from "./vendor/skale/MLDSA.sol";
import {ML_DSA_65} from "./vendor/skale/IMLDSAVerifier.sol";

/// @notice FIPS 204 pure ML-DSA-65, with a separate upstream implementation.
contract IndependentMlDsa65 {
    function verify(bytes calldata pk,bytes calldata message,bytes calldata signature) external view returns(bool) {
        return MLDSA.verify(ML_DSA_65,pk,message,signature);
    }

    function verifyWithContext(bytes calldata pk,bytes calldata message,bytes calldata signature,bytes calldata context)
        external view returns(bool)
    {
        return MLDSA.verifyWithContext(ML_DSA_65,pk,context,message,signature);
    }
}
