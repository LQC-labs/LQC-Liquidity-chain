// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {CreatorIntegrationTest} from "./CreatorIntegration.t.sol";
import {CreatorSpaceVault as Vault} from "../src/CreatorSpaceVault.sol";

contract ReturnFormatWallet {
    uint256 immutable mode;
    constructor(uint256 m) { mode = m; }
    fallback() external {
        uint256 m = mode;
        assembly ("memory-safe") {
            let magic := shl(224, 0x1626ba7e)
            switch m
            case 0 { mstore(0, magic) return(0, 32) }
            case 1 { mstore(0, shl(224, 0xffffffff)) return(0, 32) }
            case 2 { return(0, 0) }
            case 3 { mstore(0, magic) return(0, 4) }
            case 4 { mstore(0, or(magic, 1)) return(0, 32) }
            case 5 { revert(0, 0) }
            case 6 { mstore(0, magic) return(0, 31) }
            default { mstore(0, magic) mstore(32, 0) return(0, 64) }
        }
    }
}

contract ERC1271ReturnTest is CreatorIntegrationTest {
    function submit(Vault.Payout memory request, bytes memory proof) internal {
        Vault.Payout[] memory requests = new Vault.Payout[](1);
        bytes[] memory signatures = new bytes[](1);
        requests[0] = request; signatures[0] = proof;
        vm.prank(BATCH); adapter.pay(requests, signatures);
    }

    function exercise(uint256 mode, bool accepted) internal {
        address recipient = address(new ReturnFormatWallet(mode));
        Vault.Payout memory request = approve(recipient, keccak256(abi.encode("format", mode)));
        permit(request);
        bytes32 digest = vault.payoutDigest(request);
        uint256 cash = token.balanceOf(address(vault));
        uint256 assigned = vault.accounted(address(token));
        uint256 outstanding = vault.outstandingRewards();
        uint256 gateEpoch = gate.epoch();
        (uint256 funded, uint256 confirmed, uint256 paid) = vault.assetTotals(address(token));
        if (!accepted) {
            vm.expectRevert(Vault.Unauthorized.selector);
            submit(request, hex"01");
            require(vault.payoutApproval(request.id) == digest && gate.isPermitted(digest));
            require(!gate.used(digest) && gate.epoch() == gateEpoch);
            require(vault.payoutNonce(recipient) == 0 && vault.outstandingRewards() == outstanding);
            require(token.balanceOf(recipient) == 0 && token.balanceOf(address(vault)) == cash);
            require(vault.accounted(address(token)) == assigned && vault.claimable(request.id) == request.amount);
            (uint256 f, uint256 c, uint256 p) = vault.assetTotals(address(token));
            require(f == funded && c == confirmed && p == paid);
            (,,,,,,bool done) = vault.rewards(request.id);
            require(!done);
        } else {
            submit(request, hex"01");
            require(token.balanceOf(recipient) == request.amount);
            require(vault.payoutNonce(recipient) == 1 && gate.used(digest));
            require(vault.accounted(address(token)) == assigned - request.amount);
            require(vault.outstandingRewards() == outstanding - 1);
            require(vault.payoutApproval(request.id) == bytes32(0));
        }
    }

    function testFormatCanonical() public { exercise(0, true); }
    function testFormatWrongMagic() public { exercise(1, false); }
    function testFormatEmpty() public { exercise(2, false); }
    function testFormatFourBytes() public { exercise(3, false); }
    function testFormatDirtyPadding() public { exercise(4, false); }
    function testFormatRevert() public { exercise(5, false); }
    function testFormatThirtyOneBytes() public { exercise(6, false); }
    function testFormatTrailingData() public { exercise(7, true); }
    function testFormatEOA() public {
        address recipient = vm.addr(EOA_KEY);
        Vault.Payout memory request = approve(recipient, keccak256("format EOA"));
        permit(request);
        submit(request, signature(EOA_KEY, vault.payoutDigest(request)));
        require(token.balanceOf(recipient) == request.amount && vault.payoutNonce(recipient) == 1);
    }
}
