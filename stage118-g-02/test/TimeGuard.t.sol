// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LQCTimeGuard as Time} from "../src/LQCTimeGuard.sol";

contract TimeGuardTest {
    uint256 constant T = 1780000000;
    function testTimeGuardFreshBoundaries() public pure {
        require(Time.fresh(T,T,120));
        require(Time.fresh(T-119,T,120));
        require(Time.fresh(T-120,T,120));
        require(!Time.fresh(T-121,T,120));
    }
    function testTimeGuardZeroFutureAndUnderflow() public pure {
        require(!Time.fresh(0,T,120));
        require(!Time.fresh(T+1,T,120));
        require(!Time.fresh(type(uint256).max,0,120));
        require(!Time.fresh(0,0,0));
    }
    function testTimeGuardExclusiveExpiry() public pure {
        require(Time.beforeExpiry(T-1,T));
        require(!Time.beforeExpiry(T,T));
        require(!Time.beforeExpiry(T+1,T));
    }
    function testTimeGuardInclusiveDeadline() public pure {
        require(Time.withinDeadline(T-1,T));
        require(Time.withinDeadline(T,T));
        require(!Time.withinDeadline(T+1,T));
    }
    function testTimeGuardPermitLifetime() public pure {
        require(!Time.permitLifetime(T,T,120));
        require(!Time.permitLifetime(T,T-1,120));
        require(Time.permitLifetime(T,T+1,120));
        require(Time.permitLifetime(T,T+120,120));
        require(!Time.permitLifetime(T,T+121,120));
    }
    function testTimeGuardMaxInteger() public pure {
        uint256 m=type(uint256).max;
        require(Time.fresh(m,m,0));
        require(Time.permitLifetime(m-1,m,120));
        require(!Time.permitLifetime(m,m,120));
        require(Time.withinSkew(0,m,m));
        require(!Time.withinSkew(m,0,m-1));
    }
    function testTimeGuardSkewSymmetric() public pure {
        require(Time.withinSkew(T,T-30,30));
        require(Time.withinSkew(T-30,T,30));
        require(!Time.withinSkew(T,T-31,30));
        require(!Time.withinSkew(T-31,T,30));
    }
    function testTimeGuardBothStaleDespiteAgreement() public pure {
        require(!Time.freshPair(T-121,T-121,T,120,30));
        require(!Time.freshPair(T-121,T-120,T,120,30));
        require(!Time.freshPair(T+1,T+1,T,120,30));
        require(Time.freshPair(T-120,T-90,T,120,30));
        require(!Time.freshPair(T-120,T-89,T,120,30));
    }
    function testTimeGuardSameSecondNotReplayProtection() public pure {
        require(Time.beforeExpiry(T,T+1));
        require(Time.beforeExpiry(T,T+1));
        require(Time.freshPair(T,T,T,120,30));
        // Identical timestamps cannot distinguish distinct transactions.
        // Nonce, epoch, signature and state commitment must remain external checks.
    }
    function testFuzzTimeGuardEquivalentPredicates(uint256 observed,uint256 now_,uint256 age,uint256 expiry,uint256 skew) public pure {
        bool expected=observed!=0 && observed<=now_ && now_-observed<=age;
        require(Time.fresh(observed,now_,age)==expected);
        require(Time.beforeExpiry(now_,expiry)==(expiry>now_));
        require(Time.withinDeadline(now_,expiry)==(expiry>=now_));
        bool permit=expiry>now_ && expiry-now_<=age;
        require(Time.permitLifetime(now_,expiry,age)==permit);
        require(Time.withinSkew(observed,expiry,skew)==Time.withinSkew(expiry,observed,skew));
    }
}
