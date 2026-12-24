// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCSmartAccount as Account} from "./LQCSmartAccount.sol";
import {IGaslessAccountingAdapter} from "./IGaslessAccountingAdapter.sol";
import {LQCFixedPriceSale as Sale} from "./launch/LQCFixedPriceSale.sol";

interface ILaunchFactory {
    function sales(uint256) external view returns(address);
}
interface ILaunchAsset {
    function approve(address,uint256) external returns(bool);
    function allowance(address,address) external view returns(uint256);
    function balanceOf(address) external view returns(uint256);
}
interface ILaunchQuote {
    function quoteUsdE18(address,uint256) external view returns(uint256,uint256);
}

contract LQCGaslessLaunchpadAdapter is IGaslessAccountingAdapter {
    enum Action { Participate, Claim, Refund }
    struct Order { Action action; address token; uint256 amount; }
    struct State {uint256 user; uint256 held; uint256 contributed; uint256 allocated; uint256 paid; bool refunded;}
    Sale public immutable sale;
    ILaunchFactory public immutable factory;
    ILaunchQuote public immutable quote;
    uint256 public immutable project;
    bytes32 private immutable saleHash;
    bytes32 private immutable factoryHash;
    bytes32 private immutable quoteHash;
    address public immutable paymentToken;
    address public immutable saleToken;
    error InvalidSaleRoute();
    error SaleAccountingMismatch();

    constructor(Sale sale_,ILaunchFactory factory_,ILaunchQuote quote_){
        if(address(sale_).code.length==0||address(factory_).code.length==0||address(quote_).code.length==0)
            revert InvalidSaleRoute();
        uint256 id=sale_.projectId();
        if(factory_.sales(id)!=address(sale_)||address(sale_.policy())!=address(factory_))revert InvalidSaleRoute();
        sale=sale_;factory=factory_;quote=quote_;project=id;
        saleHash=address(sale_).codehash;factoryHash=address(factory_).codehash;quoteHash=address(quote_).codehash;
        (address distributed,address payment,,,,,,,)=sale_.terms();
        saleToken=distributed;paymentToken=payment;
    }

    function validate(Account.Call[] calldata calls,address account) external view returns(Order memory o,uint256 usd) {
        if(address(sale).codehash!=saleHash||address(factory).codehash!=factoryHash||address(quote).codehash!=quoteHash||
            factory.sales(project)!=address(sale)||(calls.length!=1&&calls.length!=3))revert InvalidSaleRoute();
        Account.Call calldata call_=calls[calls.length==3?1:0];
        if(call_.to!=address(sale)||call_.value!=0||call_.data.length<4)revert InvalidSaleRoute();
        bytes4 selector=bytes4(call_.data[:4]);
        if(calls.length==3){
            if(selector!=Sale.contribute.selector||call_.data.length!=36||sale.policy().emergencyPaused())
                revert InvalidSaleRoute();
            o.token=paymentToken;o.amount=abi.decode(call_.data[4:],(uint128));
            if(!_approval(calls[0],o.amount)||!_approval(calls[2],0))revert InvalidSaleRoute();
        } else {
            if(call_.data.length!=4)revert InvalidSaleRoute();
            Sale.ClaimView memory v=sale.claimStatus(account);
            if(selector==Sale.claim.selector)o=Order(Action.Claim,saleToken,v.available);
            else if(selector==Sale.refund.selector)o=Order(Action.Refund,paymentToken,v.refundable);
            else revert InvalidSaleRoute();
        }
        if(o.amount==0)revert InvalidSaleRoute();
        uint256 at;
        (usd,at)=quote.quoteUsdE18(o.token,o.amount);
        if(usd==0||at==0||at>block.timestamp||block.timestamp-at>120)revert InvalidSaleRoute();
    }

    function capture(bytes calldata context,address account) external view returns(bytes memory){
        Order memory o=abi.decode(context,(Order));
        ILaunchAsset t=ILaunchAsset(o.token);
        if(o.action==Action.Participate&&t.allowance(account,address(sale))!=0)revert SaleAccountingMismatch();
        Sale.ClaimView memory v=sale.claimStatus(account);
        uint256 held=t.balanceOf(address(sale));
        if(held<(o.token==paymentToken?sale.paymentBalanceRequired():sale.saleBalanceRequired()))
            revert SaleAccountingMismatch();
        return abi.encode(State(t.balanceOf(account),held,v.contributed,v.allocated,v.paid,v.refunded));
    }

    function reconcile(bytes calldata context,bytes calldata before_,bytes calldata after_) external pure {
        Order memory o=abi.decode(context,(Order));
        State memory a=abi.decode(before_,(State));State memory b=abi.decode(after_,(State));
        if(o.action==Action.Participate){
            if(a.user!=b.user+o.amount||b.held!=a.held+o.amount||b.contributed!=a.contributed+o.amount||
                b.allocated<=a.allocated||a.paid!=b.paid||a.refunded!=b.refunded)revert SaleAccountingMismatch();
        } else {
            if(b.user!=a.user+o.amount||a.held!=b.held+o.amount||a.contributed!=b.contributed||a.allocated!=b.allocated||
                (o.action==Action.Claim?(b.paid!=a.paid+o.amount||a.refunded!=b.refunded):
                    (a.refunded||!b.refunded||a.paid!=b.paid)))revert SaleAccountingMismatch();
        }
    }

    function _approval(Account.Call calldata c,uint256 amount) private view returns(bool){
        return c.to==paymentToken&&c.value==0&&
            keccak256(c.data)==keccak256(abi.encodeCall(ILaunchAsset.approve,(address(sale),amount)));
    }
}
