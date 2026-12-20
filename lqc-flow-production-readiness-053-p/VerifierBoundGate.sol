// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {SafeProtectedAuthority} from "./SafeProtectedAuthority.sol";
import {DualMlDsaPolicy} from "./DualMlDsaPolicy.sol";

interface IVerifierBoundMember {
    function verifier() external view returns(address);
    function verifierRuntimeHash() external view returns(bytes32);
}

/// @notice Keeps approvals specific to the verifier identities at execution.
contract VerifierBoundGate is SafeProtectedAuthority {
    DualMlDsaPolicy public immutable verificationPolicy;

    constructor(address safe_,uint256 threshold_,uint256 delay_,address[] memory members_,Permission[] memory scope,
        address guard_,DualMlDsaPolicy policy_) SafeProtectedAuthority(safe_,threshold_,delay_,members_,scope,guard_)
    {
        require(address(policy_).code.length!=0);
        bytes32 pinnedHash=address(policy_).codehash;
        for(uint256 i;i<members_.length;++i){
            IVerifierBoundMember member=IVerifierBoundMember(members_[i]);
            require(member.verifier()==address(policy_)&&member.verifierRuntimeHash()==pinnedHash);
        }
        verificationPolicy=policy_;
    }

    function operation(Action[] calldata actions,uint256 notBefore,uint256 deadline,uint256 safeNonce)
        public view override returns(bytes32)
    {
        return keccak256(abi.encode(super.operation(actions,notBefore,deadline,safeNonce),
            address(verificationPolicy).codehash,address(verificationPolicy.primary()).codehash,
            address(verificationPolicy.independent()).codehash));
    }
}
