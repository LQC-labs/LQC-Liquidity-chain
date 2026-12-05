// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LQCGaslessBudgetManager as Budget,INativeBudgetQuote as Quote} from "../src/LQCGaslessBudgetManager.sol";
import {LQCGaslessNativePriceGuard as Guard} from "../src/LQCGaslessNativePriceGuard.sol";

interface VmSplit {function warp(uint256) external;function prank(address) external;function expectRevert(bytes4) external;}
contract MutableQuote is Quote {
    uint256 public value=1000 ether;
    uint256 public at;
    function set(uint256 p,uint256 t) external {value=p;at=t;}
    function nativeUsdE18() external view returns(uint256,uint256){return (value,at);}
}
contract GaslessBudgetSplitTest {
    VmSplit constant vm=VmSplit(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 constant END=2678400;
    Budget budget;
    MutableQuote a;
    MutableQuote b;
    Guard guard;

    function setUp() external {
        vm.warp(END-1);
        a=new MutableQuote();b=new MutableQuote();
        a.set(1000 ether,END-1);b.set(1000 ether,END-1);
        guard=new Guard(a,b,500);
        budget=new Budget();budget.configure(address(guard),1000 ether);
    }

    function testDedicatedEmergencyCapacityAndOneBudgetUnderCompetition() external {
        budget.reserveMonthly(bytes32(uint256(1)),0.9 ether,false);
        vm.expectRevert(Budget.MonthlyBudgetUnavailable.selector);
        budget.reserveMonthly(bytes32(uint256(2)),1,false);
        vm.prank(address(0xbad));
        vm.expectRevert(Budget.Unauthorized.selector);
        budget.reserveMonthly(bytes32(uint256(2)),0.1 ether,true);
        budget.reserveMonthly(bytes32(uint256(2)),0.1 ether,true);
        vm.expectRevert(Budget.MonthlyBudgetUnavailable.selector);
        budget.reserveMonthly(bytes32(uint256(3)),1,true);
        require(budget.pendingUsdE18()==1000 ether&&budget.pendingEmergencyUsdE18()==100 ether);
    }

    function testUnresolvedUrgentAndNormalCarryAcrossMonthAndFailedCostsSettleOnce() external {
        bytes32 aId=bytes32(uint256(1));bytes32 bId=bytes32(uint256(2));
        budget.reserveMonthly(aId,0.9 ether,false);budget.reserveMonthly(bId,0.1 ether,true);
        vm.warp(END);
        require(!budget.monthlyBudgetStatusFor(1,false)&&!budget.monthlyBudgetStatusFor(1,true));
        budget.recordMonthly(bId,bytes32(uint256(3)),END-1,1000 ether,false,0.01 ether);
        budget.recordMonthly(aId,bytes32(uint256(4)),END-1,1000 ether,false,0.02 ether);
        require(budget.pendingUsdE18()==0&&budget.pendingEmergencyUsdE18()==0);
        require(budget.emergencySpentUsdE18(budget.monthAt(END-1))==10 ether);
        require(budget.monthlySpentUsdE18(budget.monthAt(END-1))==30 ether);
        require(budget.monthlySpentUsdE18(budget.monthAt(END))==0);
        vm.expectRevert(Budget.InvalidRequest.selector);
        budget.recordMonthly(bId,bytes32(uint256(3)),END-1,1000 ether,true,0.01 ether);
        require(budget.monthlyBudgetStatusFor(0.1 ether,true));
    }

    function testPriceConservativeRoundingStalenessAndDisagreement() external {
        b.set(1000 ether+1,END-1);
        budget.reserveMonthly(bytes32(uint256(1)),1,false);
        require(budget.pendingUsdE18()==1001);
        b.set(1060 ether,END-1);
        require(!budget.monthlyBudgetStatusFor(1,false));
        b.set(1000 ether,END-32);
        require(!budget.monthlyBudgetStatusFor(1,false));
        b.set(1000 ether,END-1);
        vm.warp(END+120);
        require(!budget.monthlyBudgetStatusFor(1,true));
    }

    function testUnclassifiedOuterRevertCannotChargeEmergencyLane() external {
        budget.recordMonthly(bytes32(uint256(1)),bytes32(uint256(2)),END-1,1000 ether,true,0.01 ether);
        require(budget.emergencySpentUsdE18(budget.monthAt(END-1))==0);
        require(budget.monthlySpentUsdE18(budget.monthAt(END-1))==10 ether);
    }
}
