// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCDualOracleBoundaryN07 as Boundary} from "../../../src/LQCDualOracleBoundaryN07.sol";

interface Vm {
    function chainId(uint256) external;
    function warp(uint256) external;
    function roll(uint256) external;
    function setBlockhash(uint256, bytes32) external;
    function addr(uint256) external returns (address);
    function sign(uint256, bytes32) external returns (uint8, bytes32, bytes32);
    function expectRevert(bytes4) external;
    function prank(address) external;
    function etch(address, bytes calldata) external;
}

contract VerifierImplementationFixture {
    address private immutable signer;
    uint256 public immutable fee;
    uint256 public immutable expiry;
    string private providerVersion;
    bool private immutable corruptPayload;

    constructor(address signer_, uint256 fee_, uint256 expiry_, string memory ver, bool corrupt) {
        signer = signer_;
        fee = fee_;
        expiry = expiry_;
        providerVersion = ver;
        corruptPayload = corrupt;
    }

    function version() external view returns (string memory) { return providerVersion; }

    // Response fixture only. The Boundary must enforce the signature independently.
    function response(bytes calldata update) external view returns (bytes memory, address) {
        if (corruptPayload) return (hex"00", signer);
        return (update[71:], signer);
    }
}

contract VerifierProxyFixture {
    VerifierImplementationFixture public implementation;
    address private immutable suggestedSigner;

    constructor(VerifierImplementationFixture implementation_, address signer) {
        implementation = implementation_;
        suggestedSigner = signer;
    }

    function upgrade(VerifierImplementationFixture next) external { implementation = next; }
    function verification_fee() external view returns (uint256) { return implementation.fee(); }
    function version() external view returns (string memory) { return implementation.version(); }
    function getTrustedSignerExpiry(address signer) external view returns (uint256) {
        return signer == suggestedSigner ? implementation.expiry() : 0;
    }
    function isValidSigner(address signer) external view returns (bool) {
        return signer == suggestedSigner && implementation.expiry() > block.timestamp;
    }
    function verifyUpdate(bytes calldata update) external payable returns (bytes memory, address) {
        return implementation.response(update);
    }
}

contract DecoderFixture {
    function decodeVerifiedBtcUsdUs(bytes calldata payload, uint32 feed) external pure returns (uint256, uint256) {
        require(feed == 1);
        return abi.decode(payload, (uint256, uint256));
    }
}

contract ConsumerFixture {
    uint256 private immutable timestampMs;
    uint256 private immutable price;

    constructor(uint256 timestampMs_, uint256 price_) {
        timestampMs = timestampMs_;
        price = price_;
    }

    function readAuthenticatedBtcUsdMs() external view returns (uint256, uint256) {
        return (price, timestampMs);
    }
}

contract OracleTimePrecisionTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant NOW = 1_800_000_000;
    uint256 private constant KEY = 101;
    uint256 private constant EXPIRY = NOW + 1000;
    bytes32 private constant HEADER = keccak256("local fixture block");
    address private signer;
    VerifierImplementationFixture private implementation;
    VerifierProxyFixture private proxy;

    function setUp() public {
        vm.chainId(97);
        vm.warp(NOW);
        vm.roll(101);
        vm.setBlockhash(100, HEADER);
        signer = vm.addr(KEY);
        implementation = new VerifierImplementationFixture(signer, 0, EXPIRY, "0.3.0", false);
        proxy = new VerifierProxyFixture(implementation, signer);
    }

    function _boundary(uint256 referenceMs, uint256 price) private returns (Boundary gate) {
        gate = new Boundary(97, 1, address(proxy), address(new DecoderFixture()),
            address(new ConsumerFixture(referenceMs, price)), 120, 30, 500,
            Boundary.PythPolicy(address(implementation), address(implementation).codehash,
                keccak256("0.3.0"), signer, EXPIRY, 0, address(this)));
        gate.observeImplementation(0, 100, HEADER, NOW, address(implementation),
            address(implementation).codehash, gate.implementationPolicyHash());
    }

    function _quote(Boundary gate, uint256 pythUs, uint256 price) private returns (uint256, uint256, uint256) {
        bytes memory payload = abi.encode(price, pythUs);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(KEY, keccak256(payload));
        return gate.verifyBtcUsd(abi.encodePacked(uint32(706910618), r, s, v-27, uint16(payload.length), payload), "");
    }

    function testExactAgeAndSkewBoundariesPreserveSecondsOutput() public {
        Boundary gate = _boundary((NOW - 90) * 1000, 100 ether);
        (uint256 price, uint256 pythAt, uint256 referenceAt) = _quote(gate, (NOW - 120) * 1e6, 105 ether);
        require(price == 105 ether && pythAt == NOW - 120 && referenceAt == NOW - 90);
    }

    function testSkewThirtySecondsPlusOneMicrosecondRejected() public {
        Boundary gate = _boundary((NOW - 40) * 1000, 100 ether);
        vm.expectRevert(Boundary.TimestampMismatch.selector);
        _quote(gate, (NOW - 10) * 1e6 + 1, 100 ether);
    }

    function testSkewReverseDirectionWithMillisecondRemainderRejected() public {
        Boundary gate = _boundary((NOW - 10) * 1000 + 1, 100 ether);
        vm.expectRevert(Boundary.TimestampMismatch.selector);
        _quote(gate, (NOW - 40) * 1e6, 100 ether);
    }

    function testPythAgeOneMicrosecondPastLimitRejected() public {
        Boundary gate = _boundary((NOW - 120) * 1000, 100 ether);
        vm.expectRevert(Boundary.StalePrice.selector);
        _quote(gate, (NOW - 120) * 1e6 - 1, 100 ether);
    }

    function testRedStoneAgeOneMillisecondPastLimitRejected() public {
        Boundary gate = _boundary((NOW - 120) * 1000 - 1, 100 ether);
        vm.expectRevert(Boundary.StalePrice.selector);
        _quote(gate, (NOW - 120) * 1e6, 100 ether);
    }

    function testPythFutureMicrosecondRejected() public {
        Boundary gate = _boundary(NOW * 1000, 100 ether);
        vm.expectRevert(Boundary.StalePrice.selector);
        _quote(gate, NOW * 1e6 + 1, 100 ether);
    }

    function testPythWrongUnitRejected() public {
        Boundary gate = _boundary(NOW * 1000, 100 ether);
        vm.expectRevert(Boundary.StalePrice.selector);
        _quote(gate, NOW * 1000, 100 ether);
    }

    function testRedStoneWrongUnitRejected() public {
        Boundary gate = _boundary(NOW * 1e6, 100 ether);
        vm.expectRevert(Boundary.StalePrice.selector);
        _quote(gate, NOW * 1e6, 100 ether);
    }

    function testPriceJustAboveFiveHundredBpsRejected() public {
        Boundary gate = _boundary(NOW * 1000, 100 ether);
        vm.expectRevert(Boundary.PriceDeviation.selector);
        _quote(gate, NOW * 1e6, 105 ether + 1);
    }
}
