// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IGaslessAccountingAdapter} from "./IGaslessAccountingAdapter.sol";

import {LQCSmartAccount as Account} from "./LQCSmartAccount.sol";
import {LQCLendingCore as Core,ILQCLendingMarkets as Markets} from "./lending/LQCLendingCore.sol";
import {IDexGaslessQuote as Quote,IDexGaslessAsset as Token} from "./LQCGaslessDexAdapter.sol";

contract LQCGaslessLendingAdapter is IGaslessAccountingAdapter {
    enum Action { None, Supply, Collateral, Borrow, Repay }
    struct Order { Action action; bytes32 market; address token; uint256 amount; uint256 usd; }
    struct State { uint256 balance; uint256 shares; uint256 collateral; uint256 cash; }
    Core public immutable core;
    Quote public immutable oracle;
    bytes32 public immutable market;
    bytes32 private immutable coreHash;
    bytes32 private immutable oracleHash;
    error InvalidLendingOrder();
    error LendingAccountingMismatch();

    constructor(Core core_,Quote quote_,bytes32 market_) {
        if(address(core_).code.length==0||address(quote_).code.length==0||market_==0||
            address(core_.registry()).code.length==0||address(core_.interestIndex()).code.length==0)
            revert InvalidLendingOrder();
        core=core_;
        oracle=quote_;
        market=market_;
        coreHash=address(core_).codehash;
        oracleHash=address(quote_).codehash;
    }

    function validate(Account.Call[] calldata calls,address account) external view returns(Order memory order) {
        if(calls.length!=1&&calls.length!=3)revert InvalidLendingOrder();
        Account.Call calldata operation=calls[calls.length==1?0:1];
        if(operation.to!=address(core)||operation.value!=0||operation.data.length<4||
            address(core).codehash!=coreHash||address(oracle).codehash!=oracleHash)revert InvalidLendingOrder();
        bytes4 selector=bytes4(operation.data[:4]);
        Markets.MarketConfig memory config=core.registry().getMarket(market);
        order.token=config.debtAsset;
        if(selector==Core.supplyLiquidity.selector)order.action=Action.Supply;
        else if(selector==Core.depositCollateral.selector){
            order.action=Action.Collateral;
            order.token=config.collateralAsset;
        } else if(selector==Core.borrow.selector)order.action=Action.Borrow;
        else if(selector==Core.repay.selector)order.action=Action.Repay;
        else revert InvalidLendingOrder();

        if(order.action==Action.Borrow||order.action==Action.Repay){
            address recipient;
            if(operation.data.length!=100)revert InvalidLendingOrder();
            (order.market,order.amount,recipient)=abi.decode(operation.data[4:],(bytes32,uint256,address));
            if(recipient!=account)revert InvalidLendingOrder();
        } else {
            if(operation.data.length!=68)revert InvalidLendingOrder();
            (order.market,order.amount)=abi.decode(operation.data[4:],(bytes32,uint256));
        }
        if(order.market!=market||order.amount==0||order.token.code.length==0)revert InvalidLendingOrder();
        if(order.action==Action.Borrow){
            if(calls.length!=1||!config.enabled||core.availableLiquidity(market)<order.amount||
                !core.registry().accountRisk(market,core.collateralOf(market,account),
                    core.debtOf(market,account)+order.amount).borrowAllowed)revert InvalidLendingOrder();
        } else {
            if(calls.length!=3||!_approval(calls[0],order.token,order.amount)||
                !_approval(calls[2],order.token,0))revert InvalidLendingOrder();
            if(order.action==Action.Repay){
                if(core.debtSharesOf(market,account)==0)revert InvalidLendingOrder();
                return order;
            }
            if(!config.enabled)revert InvalidLendingOrder();
        }
        uint256 observed;
        (order.usd,observed)=oracle.quoteUsdE18(order.token,order.amount);
        if(order.usd==0||observed==0||observed>block.timestamp||block.timestamp-observed>120)
            revert InvalidLendingOrder();
    }

    function snapshot(Order calldata order,address account) external view returns(State memory state) {
        if(Token(order.token).allowance(account,address(core))!=0)revert LendingAccountingMismatch();
        state.balance=Token(order.token).balanceOf(account);
        state.shares=order.action==Action.Supply?core.liquiditySharesOf(market,account):core.debtSharesOf(market,account);
        state.collateral=core.collateralOf(market,account);
        state.cash=Token(order.token).balanceOf(address(core));
    }

    function verify(Order calldata order,State calldata before_,State calldata after_) external pure {
        if(order.action==Action.Borrow){
            if(after_.balance!=before_.balance+order.amount||after_.shares<=before_.shares||
                before_.cash!=after_.cash+order.amount||after_.collateral!=before_.collateral)
                revert LendingAccountingMismatch();
            return;
        }
        if(after_.balance>=before_.balance)revert LendingAccountingMismatch();
        uint256 paid=before_.balance-after_.balance;
        if(after_.cash!=before_.cash+paid)revert LendingAccountingMismatch();
        if(order.action==Action.Repay){
            if(paid>order.amount||after_.shares>=before_.shares||after_.collateral!=before_.collateral)
                revert LendingAccountingMismatch();
        } else if(paid!=order.amount||(order.action==Action.Supply
            ? after_.shares<=before_.shares||after_.collateral!=before_.collateral
            : after_.collateral!=before_.collateral+paid||after_.shares!=before_.shares))
            revert LendingAccountingMismatch();
    }

    function _approval(Account.Call calldata call_,address token,uint256 amount) private view returns(bool) {
        return call_.to==token&&call_.value==0&&
            keccak256(call_.data)==keccak256(abi.encodeCall(Token.approve,(address(core),amount)));
    }

    function capture(bytes calldata context,address account) external view returns(bytes memory) {
        return abi.encode(this.snapshot(abi.decode(context,(Order)),account));
    }
    function reconcile(bytes calldata context,bytes calldata before_,bytes calldata after_) external view {
        this.verify(abi.decode(context,(Order)),abi.decode(before_,(State)),abi.decode(after_,(State)));
    }
}
