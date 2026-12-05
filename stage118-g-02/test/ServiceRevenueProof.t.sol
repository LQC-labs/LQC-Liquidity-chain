// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LQCServiceRevenueProof as RevenueVerifier} from "../src/LQCServiceRevenueProof.sol";
interface VmRevenueProof {function expectRevert(bytes4) external;function expectRevert() external;function roll(uint256) external;function setBlockhash(uint256,bytes32) external;}
contract RevenueEmitterFixture {
    event ServiceRevenueReceived(uint256 indexed project,address indexed asset,uint256 amount);
    /// @dev Local inclusion fixture only; does not collect a real fee.
    function emitRevenue(uint256 project,address asset,uint256 amount) external {
        emit ServiceRevenueReceived(project,asset,amount);
    }
}
contract RevenueProofHarness is RevenueVerifier {
    constructor(address source_,bytes32 hash) RevenueVerifier(source_,hash,block.chainid,bytes32(uint256(1)),2) {}
    function decode(bytes calldata raw,uint256 index) external view returns(uint256,address,uint256){return decodeRevenue(raw,index);}
}
contract ServiceRevenueProofTest {
    VmRevenueProof constant vm=VmRevenueProof(address(uint160(uint256(keccak256("hevm cheat code")))));
    RevenueProofHarness verifier;
    address emitter;
    address constant ASSET=address(123);
    function setUp() public {
        emitter=address(new RevenueEmitterFixture());verifier=new RevenueProofHarness(emitter,emitter.codehash);
        vm.roll(100);
    }
    // Canonical RLP: one log, three topics, one 32-byte data word.
    function receipt(address source,uint8 status,bytes32 sig,uint256 project,uint256 token,uint256 gross) internal pure returns(bytes memory) {
        bytes memory log=abi.encodePacked(hex"f89b94",source,hex"f863a0",sig,hex"a0",bytes32(project),
            hex"a0",bytes32(token),hex"a0",bytes32(gross));
        return abi.encodePacked(hex"f8a2",status,hex"0180f89d",log);
    }
    function testRevenueProofDecodeValid() public view {
        (uint256 p,address a,uint256 g)=verifier.decode(receipt(emitter,1,verifier.EVENT(),7,uint160(ASSET),100),0);
        require(p==7&&a==ASSET&&g==100);
    }
    function testRevenueProofWrongEmitter() public {
        bytes memory raw=receipt(address(this),1,verifier.EVENT(),7,uint160(ASSET),100);
        vm.expectRevert(RevenueVerifier.InvalidRevenueProof.selector);verifier.decode(raw,0);
    }
    function testRevenueProofWrongEvent() public {
        bytes memory raw=receipt(emitter,1,bytes32(uint256(1)),7,uint160(ASSET),100);
        vm.expectRevert(RevenueVerifier.InvalidRevenueProof.selector);verifier.decode(raw,0);
    }
    function testRevenueProofFailedReceipt() public {
        bytes memory raw=receipt(emitter,0x80,verifier.EVENT(),7,uint160(ASSET),100);
        vm.expectRevert(RevenueVerifier.InvalidRevenueProof.selector);verifier.decode(raw,0);
    }
    function testRevenueProofInvalidAssetPadding() public {
        bytes memory raw=receipt(emitter,1,verifier.EVENT(),7,type(uint256).max,100);
        vm.expectRevert(RevenueVerifier.InvalidRevenueProof.selector);verifier.decode(raw,0);
    }
    function testRevenueProofZeroAmount() public {
        bytes memory raw=receipt(emitter,1,verifier.EVENT(),7,uint160(ASSET),0);
        vm.expectRevert(RevenueVerifier.InvalidRevenueProof.selector);verifier.decode(raw,0);
    }
    function testRevenueProofWrongLogIndex() public {
        bytes memory raw=receipt(emitter,1,verifier.EVENT(),7,uint160(ASSET),100);
        vm.expectRevert();verifier.decode(raw,1);
    }
    function testRevenueProofUnconfirmedBlock() public {
        RevenueVerifier.Proof memory p;p.height=99;p.receipt=hex"01";p.transaction=hex"01";
        vm.expectRevert(RevenueVerifier.InvalidRevenueProof.selector);verifier.verify(p);
    }
    function testRevenueProofMissingCanonicalHash() public {
        RevenueVerifier.Proof memory p;p.height=90;p.receipt=hex"01";p.transaction=hex"01";
        vm.setBlockhash(90,bytes32(0));
        vm.expectRevert(RevenueVerifier.InvalidRevenueProof.selector);verifier.verify(p);
    }
}
