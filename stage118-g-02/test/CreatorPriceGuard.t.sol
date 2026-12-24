// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LQCCreatorPriceGuard as Guard, ICreatorAuthenticatedQuote} from "../src/LQCCreatorPriceGuard.sol";
interface VmPriceGuard { function warp(uint256) external; function expectRevert(bytes4) external; }
contract PriceGuardToken {}
contract PriceGuardSource is ICreatorAuthenticatedQuote {
    bytes32 public configurationHash = keccak256("fixture config");
    bytes32 public feed;
    uint8 public decimals = 6;
    uint8 public priceDecimals = 18;
    uint256 public price = 1 ether;
    uint256 public observedAt;
    constructor(bytes32 f, uint256 at) { feed=f; observedAt=at; }
    function observation(address) external view returns(bytes32,uint8,uint8,uint256,uint256) {
        return(feed,decimals,priceDecimals,price,observedAt);
    }
    function set(bytes32 f,uint8 d,uint8 pd,uint256 p,uint256 at) external {
        feed=f;decimals=d;priceDecimals=pd;price=p;observedAt=at;
    }
    function changeConfig() external { configurationHash=keccak256("changed"); }
}
contract CreatorPriceGuardTest {
    VmPriceGuard constant vm = VmPriceGuard(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 constant T=1780000000;
    bytes32 constant A=keccak256("primary USD");
    bytes32 constant B=keccak256("witness USD");
    PriceGuardSource a; PriceGuardSource b; Guard guard; address token;
    function setUp() public {
        vm.warp(T); token=address(new PriceGuardToken());
        a=new PriceGuardSource(A,T); b=new PriceGuardSource(B,T);
        guard=new Guard(token,6,Guard.Binding(address(a),A,address(a).codehash,a.configurationHash()),
            Guard.Binding(address(b),B,address(b).codehash,b.configurationHash()),120,30,500);
    }
    function reject() internal {
        vm.expectRevert(Guard.InvalidObservation.selector); guard.quoteUsdE18(token,10_000_000);
    }
    function testPriceCanonicalUnits() public {
        (uint256 usd,uint256 at)=guard.quoteUsdE18(token,10_000_000);
        require(usd==10 ether && at==T);
    }
    function testPriceConservativeAndOldest() public {
        a.set(A,6,18,105e16,T-1); b.set(B,6,18,1 ether,T-30);
        (uint256 usd,uint256 at)=guard.quoteUsdE18(token,10_000_000);
        require(usd==10 ether && at==T-30);
    }
    function testPriceWrongFeed() public { a.set(B,6,18,1 ether,T); reject(); }
    function testPriceWrongAssetDecimals() public { a.set(A,18,18,1 ether,T); reject(); }
    function testPriceWrongPriceDecimals() public { a.set(A,6,8,1 ether,T); reject(); }
    function testPriceWrongAsset() public {
        vm.expectRevert(Guard.InvalidObservation.selector); guard.quoteUsdE18(address(this),10_000_000);
    }
    function testPriceConfigChange() public { a.changeConfig(); reject(); }
    function testPriceFuture() public { a.set(A,6,18,1 ether,T+1); reject(); }
    function testPriceStale() public { a.set(A,6,18,1 ether,T-121); reject(); }
    function testPriceSkew() public { a.set(A,6,18,1 ether,T-31); reject(); }
    function testPriceDeviation() public { a.set(A,6,18,106e16,T); reject(); }
    function testPriceZero() public { a.set(A,6,18,0,T); reject(); }
    function testPriceAgeBoundary() public {
        a.set(A,6,18,1 ether,T-120); b.set(B,6,18,1 ether,T-120);
        (,uint256 at)=guard.quoteUsdE18(token,10_000_000); require(at==T-120);
    }
}
