// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

library RwaIntentIdentity {
    struct Registration {
        address account;address wallet;uint256 chainId;address venue;
        bytes32 providerId;bytes32 productId;address stock;address payment;
        uint8 side;uint256 total;uint256 capitalCap;uint256 exposureCap;
        uint256 nonce;uint256 policyVersion;uint256 corporateVersion;uint256 epoch;uint256 deadline;
    }
    struct Terminal {
        bytes32 registrationHash;bytes32 providerId;uint256 policyVersion;uint256 sequence;
        uint256 filled;uint256 spent;uint256 payment;bool completed;
    }
    function id(Registration memory r) internal pure returns(bytes32){
        return keccak256(abi.encode(keccak256("LQC_RWA_REGISTERED_INTENT_V3"),r));
    }
    function terms(Registration memory r) internal pure returns(bytes32){
        return keccak256(abi.encode(r.account,r.wallet,r.chainId,r.venue,r.providerId,r.productId,r.stock,
            r.payment,r.side,id(r),r.total,r.capitalCap));
    }
    function terminalHash(Terminal memory t) internal pure returns(bytes32){return keccak256(abi.encode(t));}
}
