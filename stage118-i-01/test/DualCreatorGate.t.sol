// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LQCServiceEmergencyRelayDual as Parent} from "../src/LQCServiceEmergencyRelayDual.sol";
import {LQCCreatorSpaceRecoveryRelay as Space} from "../src/LQCCreatorSpaceRecoveryRelay.sol";
import {LQCPayoutGate as Gate} from "./LQCPayoutGate.sol";
import {ServiceFixture} from "./ServiceFixture.sol";

interface VmDual {
    function prank(address) external;
    function expectRevert() external;
    function warp(uint256) external;
    function mockCallRevert(address, bytes calldata, bytes calldata) external;
    function clearMockedCalls() external;
    function getCode(string calldata artifactPath) external returns (bytes memory);
}

contract GateVaultFixture {
    address public immutable activationAuthority;
    Gate public payoutGate;
    constructor(address gov) { activationAuthority = gov; }
    function create(address risk, address guardian) external returns (Gate) {
        require(msg.sender == activationAuthority && address(payoutGate) == address(0));
        payoutGate = new Gate(address(this), risk, guardian);
        return payoutGate;
    }
    function consume(bytes32 digest) external { payoutGate.consume(digest); }
}

contract DualCreatorGateTest {
    VmDual constant vm = VmDual(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant GUARDIAN = address(101);
    address constant LEGACY_RISK = address(102);
    address constant SPACE_RISK = address(103);
    bytes32 constant EVIDENCE = keccak256("118-I-01 local only");
    Parent parent;
    Space space;
    Gate oldGate;
    Gate newGate;
    GateVaultFixture oldVault;
    GateVaultFixture newVault;
    ServiceFixture dex;
    ServiceFixture futures;
    ServiceFixture lending;
    ServiceFixture launch;
    ServiceFixture hub;

    function deployArtifact(string memory name, bytes memory args) internal returns (address deployed) {
        bytes memory init = abi.encodePacked(vm.getCode(name), args);
        assembly ("memory-safe") { deployed := create(0, add(init, 0x20), mload(init)) }
        require(deployed != address(0));
    }
    function setUp() public {
        vm.warp(1780000000);
        dex = new ServiceFixture(); futures = new ServiceFixture(); lending = new ServiceFixture();
        launch = new ServiceFixture(); hub = new ServiceFixture();
        ServiceFixture router = new ServiceFixture(); ServiceFixture child = new ServiceFixture();
        hub.configureGraph(address(router), address(child), address(child), address(0), address(0));
        child.configureGraph(address(0), address(0), address(0), address(hub), address(0));
        router.configureGraph(address(0), address(0), address(0), address(0), address(dex));
        address[6] memory targets = [address(dex), address(futures), address(lending), address(0), address(launch), address(hub)];
        parent = Parent(deployArtifact("LQCServiceEmergencyRelayDual.sol:LQCServiceEmergencyRelayDual", abi.encode(address(this), GUARDIAN, targets, uint256(1), EVIDENCE)));
        dex.configure(address(parent)); futures.configure(address(parent)); lending.configure(address(parent));
        launch.configure(address(parent)); hub.configure(address(parent));
        oldVault = new GateVaultFixture(address(this)); oldGate = oldVault.create(LEGACY_RISK,address(parent));
        parent.bindPayout(address(oldGate), address(oldGate).codehash, parent.authorityEpoch());
        space = Space(deployArtifact("LQCCreatorSpaceRecoveryRelay.sol:LQCCreatorSpaceRecoveryRelay", abi.encode(address(this), address(parent))));
        newVault = new GateVaultFixture(address(this)); newGate = newVault.create(SPACE_RISK,address(space));
    }
    function bindBoth() internal {
        space.bindGate(address(newGate),address(newVault),SPACE_RISK,address(newGate).codehash,address(newVault).codehash);
        parent.bindSpaceRelay(address(space),address(space).codehash,parent.authorityEpoch());
    }
    function oldRequest() internal view returns (Parent.CreatorRecovery memory) {
        return Parent.CreatorRecovery(parent.creatorRecoveryCommitment(), parent.authorityEpoch(), parent.incidentNonce(),
            oldGate.policyVersion(), oldGate.epoch(), oldGate.recoveryNonce(), EVIDENCE, block.timestamp+60);
    }
    function newRequest() internal view returns (Space.Recovery memory) {
        return Space.Recovery(space.stateCommitment(),space.incidentNonce(),newGate.policyVersion(),newGate.epoch(),
            newGate.recoveryNonce(),EVIDENCE,block.timestamp+60);
    }
    function stop(Parent.Scope scope) internal {
        uint256 e=parent.authorityEpoch(); uint256 n=parent.incidentNonce(); uint256 d=block.timestamp+60;
        if (scope == Parent.Scope.SPACE_CREATOR) {
            bytes32 commitment=parent.spaceRestrictionCommitment();
            vm.prank(GUARDIAN); parent.restrictSpace(commitment,e,n,EVIDENCE,d);
        } else {
            vm.prank(GUARDIAN); parent.restrict(scope,e,n,EVIDENCE,d);
        }
    }
    function testRealGateRecoversOnlyItsBoundGuardian() public {
        bindBoth();
        parent.recoverCreator(oldRequest());
        require(!oldGate.held() && newGate.held());
        Space.Recovery memory r=newRequest();
        vm.expectRevert(); vm.prank(address(parent)); space.recover(r);
        space.recover(r);
        require(!oldGate.held() && !newGate.held());
        require(oldGate.recoveryNonce()==1 && newGate.recoveryNonce()==1);
        vm.expectRevert(); space.recover(r);
    }
    function testIndependentStopsAndOldScopePreserved() public {
        bindBoth(); parent.recoverCreator(oldRequest()); space.recover(newRequest());
        stop(Parent.Scope.SPACE_CREATOR);
        require(newGate.held() && !oldGate.held());
        space.recover(newRequest()); stop(Parent.Scope.CREATOR);
        require(oldGate.held() && !newGate.held());
        require(uint256(Parent.Scope.LAUNCHPAD)==5 && uint256(Parent.Scope.INTENT_EXECUTION)==6 && uint256(Parent.Scope.SPACE_CREATOR)==7);
    }
    function testSpaceRecoveryFailsBeforeParentBindingAndUnauthorizedBind() public {
        bytes32 gh=address(newGate).codehash; bytes32 vh=address(newVault).codehash;
        vm.expectRevert(); vm.prank(GUARDIAN); space.bindGate(address(newGate),address(newVault),SPACE_RISK,gh,vh);
        vm.expectRevert(); space.bindGate(address(newGate),address(newVault),SPACE_RISK,EVIDENCE,vh);
        space.bindGate(address(newGate),address(newVault),SPACE_RISK,gh,vh);
        Space.Recovery memory r=newRequest(); vm.expectRevert(); space.recover(r);
        vm.expectRevert(); space.bindGate(address(newGate),address(newVault),SPACE_RISK,gh,vh);
        require(newGate.held());
    }
    function testWrongGateAndStaleAuthorityRejected() public {
        vm.expectRevert(); space.bindGate(address(oldGate),address(oldVault),LEGACY_RISK,address(oldGate).codehash,address(oldVault).codehash);
        space.bindGate(address(newGate),address(newVault),SPACE_RISK,address(newGate).codehash,address(newVault).codehash);
        uint256 e=parent.authorityEpoch(); bytes32 hash=address(space).codehash;
        vm.expectRevert(); parent.bindSpaceRelay(address(space),hash,e-1);
        parent.bindSpaceRelay(address(space),hash,e);
        e=parent.authorityEpoch();
        vm.expectRevert(); parent.bindSpaceRelay(address(space),hash,e);
    }
    function testBundleRequiresBothButIndependentStopSurvives() public {
        vm.expectRevert(); parent.bundleCommitment();
        stop(Parent.Scope.DEX); require(dex.paused());
        parent.recoverCreator(oldRequest()); require(!oldGate.held());
        bindBoth(); space.recover(newRequest());
        bytes32 c=parent.bundleCommitment();
        parent.restrictBundle(c,parent.authorityEpoch(),parent.incidentNonce(),EVIDENCE,block.timestamp+60);
        require(oldGate.held() && newGate.held() && launch.paused() && hub.paused());
    }
    function testAtomicBundleRollbackOnDownstreamRevert() public {
        bindBoth(); parent.recoverCreator(oldRequest()); space.recover(newRequest());
        uint256 oldEpoch=oldGate.epoch(); uint256 newEpoch=newGate.epoch();
        uint256 parentNonce=parent.incidentNonce(); uint256 childNonce=space.incidentNonce();
        bytes32 c=parent.bundleCommitment(); uint256 authority=parent.authorityEpoch(); uint256 d=block.timestamp+60;
        vm.mockCallRevert(address(launch),abi.encodeWithSelector(launch.pauseLaunch.selector),abi.encodeWithSignature("Error(string)","fixture failure"));
        vm.expectRevert(); parent.restrictBundle(c,authority,parentNonce,EVIDENCE,d);
        vm.clearMockedCalls();
        require(!oldGate.held() && !newGate.held() && !dex.paused());
        require(oldGate.epoch()==oldEpoch && newGate.epoch()==newEpoch);
        require(parent.incidentNonce()==parentNonce && space.incidentNonce()==childNonce);
    }
    function testRiskPolicyAdvanceInvalidatesRecoveryAndOldPermit() public {
        bindBoth(); space.recover(newRequest());
        bytes32 digest=keccak256("new-space payout"); uint256 policy=newGate.policyVersion(); uint256 epoch=newGate.epoch(); uint64 until=uint64(block.timestamp+60);
        vm.prank(SPACE_RISK); newGate.permitWithEvidence(digest,policy,epoch,EVIDENCE,until);
        require(newGate.isPermitted(digest)); stop(Parent.Scope.SPACE_CREATOR);
        Space.Recovery memory stale=newRequest();
        vm.prank(SPACE_RISK); newGate.advancePolicy(policy+1);
        vm.expectRevert(); space.recover(stale);
        space.recover(newRequest()); require(!newGate.isPermitted(digest));
        vm.expectRevert(); newVault.consume(digest);
    }
    function testStaleSpaceRestrictionCannotConsumeNewChildState() public {
        bindBoth();
        bytes32 c=parent.spaceRestrictionCommitment();
        uint256 e=parent.authorityEpoch(); uint256 n=parent.incidentNonce(); uint256 d=block.timestamp+60;
        space.recover(newRequest());
        vm.expectRevert(); vm.prank(GUARDIAN); parent.restrictSpace(c,e,n,EVIDENCE,d);
        vm.expectRevert(); vm.prank(GUARDIAN); parent.restrict(Parent.Scope.SPACE_CREATOR,e,n,EVIDENCE,d);
        require(parent.incidentNonce()==n && !newGate.held());
        stop(Parent.Scope.SPACE_CREATOR); require(newGate.held());
    }
    function testExpiredRecoveryAndGuardianCannotRecover() public {
        bindBoth(); Space.Recovery memory r=newRequest();
        vm.expectRevert(); vm.prank(GUARDIAN); space.recover(r);
        vm.warp(r.deadline+1); vm.expectRevert(); space.recover(r);
        require(newGate.held() && newGate.recoveryNonce()==0);
    }
}
