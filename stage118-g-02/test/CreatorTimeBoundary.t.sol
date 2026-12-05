// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {CreatorIntegrationTest} from "./CreatorIntegration.t.sol";
import {CreatorSpaceVault as Vault} from "../src/CreatorSpaceVault.sol";
import {LQCGaslessSpaceCreatorAdapter as Adapter} from "../src/LQCGaslessSpaceCreatorAdapter.sol";
import {LQCSmartAccount as Account} from "gasless/src/LQCSmartAccount.sol";

interface VmTimeMock {
    function mockCall(address, bytes calldata, bytes calldata) external;
}
contract CreatorTimeBoundaryTest is CreatorIntegrationTest {
    VmTimeMock constant timeMock = VmTimeMock(address(uint160(uint256(keccak256("hevm cheat code")))));

    function checkQuote(uint256 at, bool accepted) internal {
        Vault.Payout memory r = approve(address(account), keccak256("time quote"));
        permit(r);
        bytes32 digest = vault.payoutDigest(r);
        bytes memory proof = signature(OWNER_KEY, account.signatureDigest(digest));
        Account.Call[] memory calls = new Account.Call[](1);
        calls[0] = Account.Call(address(adapter), 0, abi.encodeCall(adapter.claim, (r, proof)));
        timeMock.mockCall(address(quote), abi.encodeWithSignature("quoteUsdE18(address,uint256)", r.asset, r.amount), abi.encode(20 ether, at));
        if (accepted) {
            (,,,uint256 usd,) = adapter.validate(calls, address(account), 2);
            require(usd == 20 ether);
        } else {
            vm.expectRevert(Adapter.CreatorClaimUnavailable.selector);
            adapter.validate(calls, address(account), 2);
        }
        require(vault.payoutApproval(r.id) == digest && gate.isPermitted(digest));
        require(vault.payoutNonce(address(account)) == 0 && vault.accounted(address(token)) == 100 ether);
        require(token.balanceOf(address(vault)) == 100 ether && token.balanceOf(address(account)) == 0);
    }
    function testTimeQuoteFuture() public { checkQuote(block.timestamp + 1, false); }
    function testTimeQuoteZeroTimestamp() public { checkQuote(0, false); }
    function testTimeQuoteAgeZero() public { checkQuote(block.timestamp, true); }
    function testTimeQuoteAge119() public { checkQuote(block.timestamp - 119, true); }
    function testTimeQuoteAge120() public { checkQuote(block.timestamp - 120, true); }
    function testTimeQuoteAge121() public { checkQuote(block.timestamp - 121, false); }

    function checkPayout(uint256 delta, bool accepted) internal {
        address recipient = vm.addr(EOA_KEY);
        Vault.Payout memory r = approve(recipient, keccak256("time payout"));
        bytes32 digest = vault.payoutDigest(r);
        // Gate permit remains valid beyond payout deadline to isolate the Vault check.
        uint256 policy = gate.policyVersion(); uint256 epoch = gate.epoch();
        vm.prank(RISK);
        gate.permitWithEvidence(digest, policy, epoch, bytes32(uint256(1)), uint64(uint256(r.deadline) + 10));
        Vault.Payout[] memory requests = new Vault.Payout[](1);
        bytes[] memory proofs = new bytes[](1);
        requests[0] = r; proofs[0] = signature(EOA_KEY, digest);
        vm.warp(uint256(r.deadline) - 1 + delta);
        if (!accepted) vm.expectRevert(Vault.InvalidReward.selector);
        vm.prank(BATCH); adapter.pay(requests, proofs);
        if (accepted) {
            require(token.balanceOf(recipient) == r.amount && vault.payoutNonce(recipient) == 1);
            require(vault.accounted(address(token)) == 100 ether - r.amount && gate.used(digest));
        } else {
            require(vault.payoutApproval(r.id) == digest && gate.isPermitted(digest) && !gate.used(digest));
            require(vault.payoutNonce(recipient) == 0 && vault.outstandingRewards() == 1);
            require(token.balanceOf(recipient) == 0 && token.balanceOf(address(vault)) == 100 ether);
            require(vault.accounted(address(token)) == 100 ether);
            (uint256 funded,uint256 confirmed,uint256 paid) = vault.assetTotals(address(token));
            require(funded == 100 ether && confirmed == r.amount && paid == 0);
            (,,,,,,bool done) = vault.rewards(r.id); require(!done);
        }
    }
    function testTimePayoutBefore() public { checkPayout(0, true); }
    function testTimePayoutEqual() public { checkPayout(1, false); }
    function testTimePayoutAfter() public { checkPayout(2, false); }
}
