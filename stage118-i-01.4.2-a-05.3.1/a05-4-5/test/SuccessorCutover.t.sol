// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCCreatorRewardVault as Vault} from "legacy/LQCCreatorRewardVault.sol";
import {LQCPayoutGate as Gate} from "legacy/LQCPayoutGate.sol";
import {MockERC20} from "gasless/test/MockERC20.sol";
import {VmCutover, RecoveryFixtureCutover} from "cutover/LegacyCutover.t.sol";

contract BacklinkOnly {
    Vault public immutable predecessor;
    constructor(Vault old) { predecessor = old; }
}

contract SuccessorCutoverTest {
    VmCutover private constant vm = VmCutover(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant TREASURY = address(101);
    address private constant FINANCE = address(102);
    address private constant RISK = address(103);
    address private constant EXECUTOR = address(104);
    bytes32 private constant BOOK = bytes32(uint256(1));
    bytes32 private constant SOURCE = bytes32(uint256(2));
    bytes32 private constant ALIAS = bytes32(uint256(3));
    uint256 private constant KEY = 123;

    Vault private old;
    Vault private next;
    Gate private oldGate;
    MockERC20 private token;
    address private recipient;
    bytes32 private id;
    bytes32 private digest;
    Vault.Payout private request;

    function setUp() public {
        vm.warp(1000);
        recipient = vm.addr(KEY);
        old = new Vault(TREASURY, FINANCE, address(this));
        next = new Vault(TREASURY, FINANCE, address(this));
        oldGate = configure(old);
        token = new MockERC20("Local", "LOC");
        old.setAsset(address(token), true);
        old.setPaymentsEnabled(true);
        token.mint(TREASURY, 100);
        vm.prank(TREASURY);
        token.approve(address(old), 100);
        vm.prank(TREASURY);
        old.fund(BOOK, Vault.Category.NetRevenue, address(token), 100);
        vm.prank(FINANCE);
        id = old.confirm(SOURCE, BOOK, Vault.Category.NetRevenue, address(token), recipient, 35);
        token.mint(address(old), 7);
        request = Vault.Payout(id, address(token), recipient, 35, 0, 1060);
        vm.prank(FINANCE);
        old.approvePayout(request);
        digest = old.payoutDigest(request);
        old.setPaymentsEnabled(false);
    }

    function configure(Vault vault) private returns (Gate gate) {
        RecoveryFixtureCutover recovery = new RecoveryFixtureCutover();
        gate = vault.configurePayoutGate(RISK, address(recovery));
        recovery.recover(gate);
        vault.bindPayoutExecutor(EXECUTOR);
    }

    function assertUnmoved(address destination) private view {
        require(old.accounted(address(token)) == 100 && old.outstandingRewards() == 1);
        require(!old.migrated(id) && old.payoutApproval(id) == digest && old.payoutNonce(recipient) == 0);
        require(token.balanceOf(address(old)) == 107 && token.balanceOf(destination) == 0);
        require(token.allowance(address(old), destination) == 0);
    }

    function testRejectedSealPreservesAssetsLiabilityAndApproval() public {
        vm.expectRevert(Vault.Unauthorized.selector);
        old.sealForMigration(next);
        require(!old.migrationSealed() && address(old.successor()) == address(0));
        assertUnmoved(address(next));
    }

    function testBacklinkAloneAllowsSealButDoesNotPreservePayoutLiveness() public {
        BacklinkOnly bad = new BacklinkOnly(old);
        old.sealForMigration(Vault(address(bad)));
        vm.expectRevert();
        old.migrateUnpaid(id);
        require(old.migrationSealed() && address(old.successor()) == address(bad));
        assertUnmoved(address(bad));
        vm.expectRevert(Vault.Unauthorized.selector);
        old.setPaymentsEnabled(true);
    }

    function testRejectedMigrationRollsBackAndPermitsExactRetry() public {
        next.bindPredecessor(old);
        old.sealForMigration(next);
        vm.expectRevert(Vault.InvalidReward.selector);
        old.migrateUnpaid(id);
        assertUnmoved(address(next));
        require(next.accounted(address(token)) == 0 && next.outstandingRewards() == 0);
        next.setAsset(address(token), true);
        old.migrateUnpaid(id);
        require(token.balanceOf(address(next)) == 35 && token.allowance(address(old), address(next)) == 0);
    }

    function testSealedVaultRejectsRegistrationAndSuccessorPaysOnlyWithFreshSignature() public {
        Gate nextGate = configure(next);
        next.bindPredecessor(old);
        next.setAsset(address(token), true);
        vm.prank(RISK);
        oldGate.setHold(true);
        vm.prank(FINANCE);
        old.revokePayout(id);
        old.sealForMigration(next);
        vm.expectRevert(Vault.Unauthorized.selector);
        vm.prank(FINANCE);
        old.confirm(ALIAS, BOOK, Vault.Category.NetRevenue, address(token), recipient, 35);
        vm.expectRevert(Vault.Unauthorized.selector);
        old.finalizeMigration();
        old.migrateUnpaid(id);
        vm.expectRevert(Vault.InvalidReward.selector);
        old.migrateUnpaid(id);
        old.finalizeMigration();
        require(old.migrationComplete() && next.migrationComplete() && old.retiredPayoutDigest(digest));

        next.setPaymentsEnabled(true);
        vm.prank(FINANCE);
        next.approvePayout(request);
        bytes32 nextDigest = next.payoutDigest(request);
        require(nextDigest != digest);
        uint256 policy = nextGate.policyVersion();
        uint256 epoch = nextGate.epoch();
        vm.prank(RISK);
        nextGate.permitWithEvidence(nextDigest, policy, epoch, SOURCE, 1060);
        bytes memory stale = sign(digest);
        vm.expectRevert(Vault.Unauthorized.selector);
        vm.prank(EXECUTOR);
        next.executeApprovedPayout(request, stale);
        bytes memory fresh = sign(nextDigest);
        vm.prank(EXECUTOR);
        next.executeApprovedPayout(request, fresh);
        vm.expectRevert(Vault.InvalidReward.selector);
        vm.prank(EXECUTOR);
        next.executeApprovedPayout(request, fresh);
        require(token.balanceOf(recipient) == 35 && next.payoutNonce(recipient) == 1);
        require(next.outstandingRewards() == 0 && token.balanceOf(address(next)) == 0);
        (uint256 cash, uint256 assigned, uint256 budget, uint256 unpaid, uint256 paid, uint256 surplus) =
            old.assetReconciliation(address(token));
        require(cash == 72 && assigned == 65 && budget == 65 && unpaid == 0 && paid == 0 && surplus == 7);
    }

    function sign(bytes32 message) private returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(KEY, message);
        return abi.encodePacked(r, s, v);
    }
}
