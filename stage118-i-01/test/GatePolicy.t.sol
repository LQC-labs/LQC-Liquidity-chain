// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {DualCreatorGateTest} from "./DualCreatorGate.t.sol";
import {LQCPayoutGate as Gate} from "./LQCPayoutGate.sol";
import {LQCServiceEmergencyRelayDual as Parent} from "../src/LQCServiceEmergencyRelayDual.sol";

/// @notice Characterizes existing permit reissuance policy; does not extend its authority.
contract GatePolicyTest is DualCreatorGateTest {
    bytes32 constant D = keccak256("gate policy payout");
    bytes32 constant E2 = keccak256("fresh evidence");
    function openBoth() internal {
        bindBoth(); parent.recoverCreator(oldRequest()); space.recover(newRequest());
    }
    function issue(Gate g,address risk,bytes32 digest,bytes32 evidence,uint64 until) internal {
        uint256 p=g.policyVersion(); uint256 e=g.epoch();
        vm.prank(risk); g.permitWithEvidence(digest,p,e,evidence,until);
    }
    function assertPermit(Gate g,bytes32 digest,uint256 e,uint64 until,bytes32 evidence,bool consumed) internal view {
        (uint256 actualEpoch,uint64 actualUntil)=g.permits(digest);
        require(actualEpoch==e && actualUntil==until && g.permitEvidence(digest)==evidence && g.used(digest)==consumed);
    }
    function testGateConsumedCannotReissue() public {
        openBoth(); issue(newGate,SPACE_RISK,D,EVIDENCE,uint64(block.timestamp+60));
        newVault.consume(D);
        uint256 p=newGate.policyVersion(); uint256 e=newGate.epoch(); uint64 until=uint64(block.timestamp+60);
        vm.expectRevert(); vm.prank(SPACE_RISK); newGate.permitWithEvidence(D,p,e,E2,until);
        assertPermit(newGate,D,0,0,EVIDENCE,true); require(!newGate.isPermitted(D));
    }
    function testGateStaleEpochCannotReissue() public {
        openBoth(); uint256 oldEpoch=newGate.epoch(); uint256 p=newGate.policyVersion();
        issue(newGate,SPACE_RISK,D,EVIDENCE,uint64(block.timestamp+60));
        stop(Parent.Scope.SPACE_CREATOR); space.recover(newRequest());
        uint64 until=uint64(block.timestamp+60);
        vm.expectRevert(); vm.prank(SPACE_RISK); newGate.permitWithEvidence(D,p,oldEpoch,E2,until);
        assertPermit(newGate,D,oldEpoch,until,EVIDENCE,false); require(!newGate.isPermitted(D));
    }
    function testGateStalePolicyCannotReissue() public {
        openBoth(); uint256 p=newGate.policyVersion();
        uint64 until=uint64(block.timestamp+60); uint256 oldEpoch=newGate.epoch();
        issue(newGate,SPACE_RISK,D,EVIDENCE,until);
        vm.prank(SPACE_RISK); newGate.advancePolicy(p+1);
        uint256 e=newGate.epoch();
        vm.expectRevert(); vm.prank(SPACE_RISK); newGate.permitWithEvidence(D,p,e,E2,until);
        assertPermit(newGate,D,oldEpoch,until,EVIDENCE,false); require(!newGate.isPermitted(D));
    }
    function testGateUnauthorizedReissuePreservesPermit() public {
        openBoth(); uint64 until=uint64(block.timestamp+60);
        issue(newGate,SPACE_RISK,D,EVIDENCE,until);
        uint256 p=newGate.policyVersion(); uint256 e=newGate.epoch();
        vm.expectRevert(); vm.prank(LEGACY_RISK); newGate.permitWithEvidence(D,p,e,E2,until);
        assertPermit(newGate,D,e,until,EVIDENCE,false); require(newGate.isPermitted(D));
    }
    function testGateAuthorizedRenewalBoundedPerIssue() public {
        openBoth(); uint256 start=block.timestamp;
        issue(newGate,SPACE_RISK,D,EVIDENCE,uint64(start+120));
        vm.warp(start+119);
        uint64 renewed=uint64(start+239);
        issue(newGate,SPACE_RISK,D,E2,renewed);
        uint256 e=newGate.epoch(); uint256 p=newGate.policyVersion();
        assertPermit(newGate,D,e,renewed,E2,false);
        vm.expectRevert(); vm.prank(SPACE_RISK); newGate.permitWithEvidence(D,p,e,EVIDENCE,renewed+1);
        assertPermit(newGate,D,e,renewed,E2,false);
        vm.warp(start+120); require(newGate.isPermitted(D));
        vm.warp(renewed); require(!newGate.isPermitted(D));
    }
    function testGateRecoveryRequiresFreshPermit() public {
        openBoth(); issue(newGate,SPACE_RISK,D,EVIDENCE,uint64(block.timestamp+60));
        stop(Parent.Scope.SPACE_CREATOR); space.recover(newRequest());
        require(!newGate.isPermitted(D));
        vm.expectRevert(); newVault.consume(D);
        require(!newGate.used(D));
        issue(newGate,SPACE_RISK,D,E2,uint64(block.timestamp+60));
        require(newGate.isPermitted(D)); newVault.consume(D); require(newGate.used(D));
    }
    function testGateLegacySpaceIndependent() public {
        openBoth(); uint64 until=uint64(block.timestamp+60);
        issue(oldGate,LEGACY_RISK,D,EVIDENCE,until); issue(newGate,SPACE_RISK,D,E2,until);
        uint256 e=newGate.epoch(); oldVault.consume(D);
        require(oldGate.used(D)&&!oldGate.isPermitted(D));
        assertPermit(newGate,D,e,until,E2,false); require(newGate.isPermitted(D));
        newVault.consume(D); require(newGate.used(D));
    }
    function testGateFailedConsumePreservesPermitAndNonce() public {
        openBoth(); uint64 until=uint64(block.timestamp+60);
        issue(newGate,SPACE_RISK,D,EVIDENCE,until);
        uint256 e=newGate.epoch(); uint256 n=newGate.recoveryNonce();
        vm.expectRevert(); newGate.consume(D);
        assertPermit(newGate,D,e,until,EVIDENCE,false);
        require(newGate.recoveryNonce()==n&&newGate.epoch()==e&&newGate.isPermitted(D));
    }
}
