// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {DualCreatorGateTest} from "./DualCreatorGate.t.sol";
import {LQCServiceEmergencyRelayDual as Parent} from "../src/LQCServiceEmergencyRelayDual.sol";
import {LQCCreatorSpaceRecoveryRelay as Space} from "../src/LQCCreatorSpaceRecoveryRelay.sol";

/// @notice Explicit deadline semantics: relay inclusive, payout permit exclusive.
contract DeadlineBoundaryTest is DualCreatorGateTest {
    function testDeadlineLegacyBefore() public {
        bindBoth(); Parent.CreatorRecovery memory r = oldRequest();
        vm.warp(r.deadline - 1); parent.recoverCreator(r);
        require(!oldGate.held() && newGate.held());
        require(parent.incidentNonce() == r.incidentNonce + 1);
    }
    function testDeadlineLegacyEqual() public {
        bindBoth(); Parent.CreatorRecovery memory r = oldRequest();
        vm.warp(r.deadline); parent.recoverCreator(r);
        require(!oldGate.held() && newGate.held());
        vm.expectRevert(); parent.recoverCreator(r);
    }
    function testDeadlineLegacyAfter() public {
        bindBoth(); Parent.CreatorRecovery memory r = oldRequest();
        vm.warp(r.deadline + 1);
        vm.expectRevert(); parent.recoverCreator(r);
        require(oldGate.held() && oldGate.epoch() == r.serviceEpoch);
        require(oldGate.recoveryNonce() == r.recoveryNonce && parent.incidentNonce() == r.incidentNonce);
        require(parent.creatorRecoveryCommitment() == r.commitment);
    }
    function testDeadlineSpaceBefore() public {
        bindBoth(); Space.Recovery memory r = newRequest();
        vm.warp(r.deadline - 1); space.recover(r);
        require(!newGate.held() && oldGate.held());
        require(space.incidentNonce() == r.incidentNonce + 1);
    }
    function testDeadlineSpaceEqual() public {
        bindBoth(); Space.Recovery memory r = newRequest();
        vm.warp(r.deadline); space.recover(r);
        require(!newGate.held() && oldGate.held());
        vm.expectRevert(); space.recover(r);
    }
    function testDeadlineSpaceAfter() public {
        bindBoth(); Space.Recovery memory r = newRequest();
        vm.warp(r.deadline + 1);
        vm.expectRevert(); space.recover(r);
        require(newGate.held() && newGate.epoch() == r.gateEpoch);
        require(newGate.recoveryNonce() == r.recoveryNonce && space.incidentNonce() == r.incidentNonce);
        require(space.stateCommitment() == r.commitment);
    }
    function testDeadlinePermitMaximumAndExclusiveExpiry() public {
        bindBoth(); space.recover(newRequest());
        bytes32 digest = keccak256("deadline permit");
        uint64 until = uint64(block.timestamp + 120);
        uint256 policy = newGate.policyVersion(); uint256 epoch = newGate.epoch();
        vm.prank(SPACE_RISK); newGate.permitWithEvidence(digest, policy, epoch, EVIDENCE, until);
        vm.warp(until - 1); require(newGate.isPermitted(digest));
        vm.warp(until); require(!newGate.isPermitted(digest));
        vm.expectRevert(); newVault.consume(digest);
        require(!newGate.used(digest) && newGate.epoch() == epoch);
        vm.warp(uint256(until) + 1); require(!newGate.isPermitted(digest));
    }
    function testDeadlinePermitRejects121AndZeroLifetime() public {
        bindBoth(); space.recover(newRequest());
        bytes32 digest = keccak256("rejected permit");
        uint256 policy = newGate.policyVersion(); uint256 epoch = newGate.epoch();
        uint64 nowTime = uint64(block.timestamp);
        vm.expectRevert(); vm.prank(SPACE_RISK);
        newGate.permitWithEvidence(digest, policy, epoch, EVIDENCE, nowTime + 121);
        vm.expectRevert(); vm.prank(SPACE_RISK);
        newGate.permitWithEvidence(digest, policy, epoch, EVIDENCE, nowTime);
        require(!newGate.isPermitted(digest) && !newGate.used(digest));
        require(newGate.permitEvidence(digest) == bytes32(0));
    }
    function testDeadlineGuardianCannotRecoverAtEquality() public {
        bindBoth(); Parent.CreatorRecovery memory a = oldRequest(); Space.Recovery memory b = newRequest();
        vm.warp(a.deadline);
        vm.expectRevert(); vm.prank(GUARDIAN); parent.recoverCreator(a);
        vm.expectRevert(); vm.prank(GUARDIAN); space.recover(b);
        require(parent.creatorRecoveryCommitment() == a.commitment && space.stateCommitment() == b.commitment);
    }
    function testDeadlineExpiredBundlePreservesBothGates() public {
        bindBoth(); parent.recoverCreator(oldRequest()); space.recover(newRequest());
        bytes32 c = parent.bundleCommitment();
        uint256 e = parent.authorityEpoch(); uint256 n = parent.incidentNonce();
        uint256 d = block.timestamp + 60; vm.warp(d + 1);
        vm.expectRevert(); parent.restrictBundle(c,e,n,EVIDENCE,d);
        require(parent.bundleCommitment() == c && !oldGate.held() && !newGate.held());
    }
}
