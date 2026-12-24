// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LQCServiceEmergencyRelay as Relay} from "../src/LQCServiceEmergencyRelay.sol";
import {ServiceFixture} from "./ServiceFixture.sol";

interface VmRelayTime {
    function warp(uint256) external;
    function prank(address) external;
    function expectRevert(bytes4) external;
    function getCode(string calldata) external returns(bytes memory);
}

contract RelayTimeBoundaryTest {
    VmRelayTime constant vm = VmRelayTime(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant GUARDIAN = address(101);
    bytes32 constant EVIDENCE = keccak256("local relay deadline");
    Relay relay;
    ServiceFixture gate;
    ServiceFixture launch;

    function setUp() public {
        vm.warp(1780000000);
        ServiceFixture dex = new ServiceFixture();
        ServiceFixture futures = new ServiceFixture();
        ServiceFixture lending = new ServiceFixture();
        gate = new ServiceFixture(); launch = new ServiceFixture();
        ServiceFixture hub = new ServiceFixture();
        ServiceFixture router = new ServiceFixture();
        ServiceFixture child = new ServiceFixture();
        hub.configureGraph(address(router),address(child),address(child),address(0),address(0));
        child.configureGraph(address(0),address(0),address(0),address(hub),address(0));
        router.configureGraph(address(0),address(0),address(0),address(0),address(dex));
        address[6] memory targets = [address(dex),address(futures),address(lending),address(gate),address(launch),address(hub)];
        bytes memory init = abi.encodePacked(vm.getCode("LQCServiceEmergencyRelay.sol:LQCServiceEmergencyRelay"),abi.encode(address(this),GUARDIAN,targets,uint256(1),EVIDENCE));
        address deployed;
        assembly ("memory-safe") { deployed := create(0,add(init,32),mload(init)) }
        require(deployed != address(0));
        relay = Relay(deployed);
        dex.configure(deployed); futures.configure(deployed); lending.configure(deployed);
        gate.configure(deployed); launch.configure(deployed); hub.configure(deployed);
    }

    function creator(uint256 delta, bool allowed) internal {
        Relay.CreatorRecovery memory r = Relay.CreatorRecovery(relay.creatorRecoveryCommitment(),relay.authorityEpoch(),relay.incidentNonce(),gate.policyVersion(),gate.epoch(),gate.recoveryNonce(),EVIDENCE,block.timestamp+60);
        vm.warp(r.deadline-1+delta);
        if (!allowed) vm.expectRevert(Relay.StaleIncident.selector);
        relay.recoverCreator(r);
        if (allowed) {
            require(!gate.held() && gate.epoch()==r.serviceEpoch+1 && gate.recoveryNonce()==r.recoveryNonce+1);
            require(relay.incidentNonce()==r.incidentNonce+1);
            vm.expectRevert(Relay.StaleIncident.selector); relay.recoverCreator(r);
        } else {
            require(gate.held() && gate.epoch()==r.serviceEpoch && gate.recoveryNonce()==r.recoveryNonce);
            require(relay.incidentNonce()==r.incidentNonce && relay.creatorRecoveryCommitment()==r.commitment);
        }
    }

    function launchBoundary(uint256 delta, bool allowed) internal {
        vm.prank(GUARDIAN);
        relay.restrict(Relay.Scope.LAUNCHPAD,relay.authorityEpoch(),relay.incidentNonce(),EVIDENCE,block.timestamp+60);
        Relay.LaunchRecovery memory r = Relay.LaunchRecovery(relay.launchRecoveryCommitment(),relay.authorityEpoch(),relay.incidentNonce(),launch.emergencyEpoch(),EVIDENCE,block.timestamp+60);
        vm.warp(r.deadline-1+delta);
        if (!allowed) vm.expectRevert(Relay.StaleIncident.selector);
        relay.recoverLaunch(r);
        if (allowed) {
            require(!launch.paused() && launch.emergencyEpoch()==r.serviceEpoch+1 && relay.incidentNonce()==r.incidentNonce+1);
            vm.expectRevert(Relay.StaleIncident.selector); relay.recoverLaunch(r);
        } else {
            require(launch.paused() && launch.emergencyEpoch()==r.serviceEpoch && relay.incidentNonce()==r.incidentNonce);
            require(relay.launchRecoveryCommitment()==r.commitment);
        }
    }
    function testRelayCreatorBefore() public { creator(0,true); }
    function testRelayCreatorEqual() public { creator(1,true); }
    function testRelayCreatorAfter() public { creator(2,false); }
    function testRelayLaunchBefore() public { launchBoundary(0,true); }
    function testRelayLaunchEqual() public { launchBoundary(1,true); }
    function testRelayLaunchAfter() public { launchBoundary(2,false); }
}
