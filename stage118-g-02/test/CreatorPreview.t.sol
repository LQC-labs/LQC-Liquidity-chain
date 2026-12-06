// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {CreatorIntegrationTest} from "./CreatorIntegration.t.sol";
import {CreatorSpaceVault as Vault} from "../src/CreatorSpaceVault.sol";
import {LQCGaslessSpaceCreatorAdapter as Adapter} from "../src/LQCGaslessSpaceCreatorAdapter.sol";
import {LQCPayoutGate as Gate} from "creator-core/LQCPayoutGate.sol";
import {LQCSmartAccount as Account} from "gasless/src/LQCSmartAccount.sol";

contract CreatorPreviewTest is CreatorIntegrationTest {
    function ready(address recipient,bytes32 source) internal returns(Vault.Payout memory r) {
        r=approve(recipient,source); permit(r);
    }
    function submit(Vault.Payout memory r,bytes memory proof) internal {
        Vault.Payout[] memory requests=new Vault.Payout[](1);
        bytes[] memory signatures=new bytes[](1);
        requests[0]=r; signatures[0]=proof;
        vm.prank(BATCH); adapter.pay(requests,signatures);
    }
    function unchanged(Vault.Payout memory r,uint256 nonce,uint256 cash,uint256 outstanding) internal view {
        require(vault.payoutNonce(r.recipient)==nonce);
        require(vault.accounted(address(token))==cash && token.balanceOf(address(vault))==cash);
        require(vault.outstandingRewards()==outstanding);
        (,,,,,,bool done)=vault.rewards(r.id); require(!done);
    }
    function testPreviewValidReadOnly() public {
        Vault.Payout memory r=ready(vm.addr(EOA_KEY),keccak256("preview valid"));
        (bytes32 digest,uint256 amount)=vault.previewPayout(r);
        require(digest==vault.payoutDigest(r)&&amount==r.amount&&gate.isPermitted(digest));
        unchanged(r,0,100 ether,1);
        submit(r,signature(EOA_KEY,digest));
        require(token.balanceOf(r.recipient)==r.amount&&vault.payoutNonce(r.recipient)==1&&gate.used(digest));
    }
    function testPreviewRevokedBeforeExecution() public {
        Vault.Payout memory r=ready(vm.addr(EOA_KEY),keccak256("preview revoked"));
        (bytes32 digest,)=vault.previewPayout(r);
        bytes memory proof=signature(EOA_KEY,digest);
        vm.prank(FINANCE); vault.revokePayout(r.id);
        vm.expectRevert(Vault.Unauthorized.selector); vault.previewPayout(r);
        vm.expectRevert(Vault.Unauthorized.selector); submit(r,proof);
        require(vault.payoutApproval(r.id)==bytes32(0)&&!gate.used(digest));
        unchanged(r,0,100 ether,1);
    }
    function testPreviewNonceAdvancedBeforeExecution() public {
        address recipient=vm.addr(EOA_KEY);
        Vault.Payout memory a=ready(recipient,keccak256("preview nonce a"));
        Vault.Payout memory b=ready(recipient,keccak256("preview nonce b"));
        (bytes32 digest,)=vault.previewPayout(b);
        bytes memory proof=signature(EOA_KEY,digest);
        submit(a,signature(EOA_KEY,vault.payoutDigest(a)));
        vm.expectRevert(Vault.InvalidReward.selector); vault.previewPayout(b);
        vm.expectRevert(Vault.InvalidReward.selector); submit(b,proof);
        require(vault.payoutApproval(b.id)==digest&&!gate.used(digest));
        unchanged(b,1,80 ether,1);
    }
    function testPreviewGateEpochChangedBeforeExecution() public {
        Vault.Payout memory r=ready(vm.addr(EOA_KEY),keccak256("preview gate"));
        (bytes32 digest,)=vault.previewPayout(r);
        bytes memory proof=signature(EOA_KEY,digest);
        vm.prank(RISK); gate.setHold(true);
        guardian.resume(gate);
        vm.expectRevert(Vault.Unauthorized.selector); vault.previewPayout(r);
        vm.expectRevert(Gate.HeldOrUnapproved.selector); submit(r,proof);
        require(vault.payoutApproval(r.id)==digest&&!gate.used(digest));
        unchanged(r,0,100 ether,1);
    }
    function testPreviewDeadlineElapsedBeforeExecution() public {
        Vault.Payout memory r=ready(vm.addr(EOA_KEY),keccak256("preview expiry"));
        (bytes32 digest,)=vault.previewPayout(r);
        bytes memory proof=signature(EOA_KEY,digest);
        vm.warp(r.deadline);
        vm.expectRevert(Vault.InvalidReward.selector); vault.previewPayout(r);
        vm.expectRevert(Vault.InvalidReward.selector); submit(r,proof);
        require(vault.payoutApproval(r.id)==digest&&!gate.used(digest));
        unchanged(r,0,100 ether,1);
    }
    function testPreviewAdapterMapsInvalidRequest() public {
        Vault.Payout memory r=ready(address(account),keccak256("preview adapter"));
        bytes32 digest=vault.payoutDigest(r);
        bytes memory proof=signature(OWNER_KEY,account.signatureDigest(digest));
        Account.Call[] memory calls=new Account.Call[](1);
        calls[0]=Account.Call(address(adapter),0,abi.encodeCall(adapter.claim,(r,proof)));
        adapter.validate(calls,address(account),2);
        vm.prank(FINANCE); vault.revokePayout(r.id);
        vm.expectRevert(Adapter.CreatorClaimUnavailable.selector);
        adapter.validate(calls,address(account),2);
        unchanged(r,0,100 ether,1);
    }
}
