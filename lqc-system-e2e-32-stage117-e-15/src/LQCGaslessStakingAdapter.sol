// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCSmartAccount as Account} from "./LQCSmartAccount.sol";
import {IGaslessAccountingAdapter} from "./IGaslessAccountingAdapter.sol";

interface IStakingRouteVault {
    function asset() external view returns(address);
    function rewardAccounting() external view returns(address);
    function stakedBalance(address) external view returns(uint256);
    function isFullyBacked() external view returns(bool);
    function stake(uint256,address) external;
    function requestUnstake(uint256) external;
    function completeUnstake(address) external returns(uint256);
    function pendingUnstakeOf(address) external view returns(uint256,uint64);
    function lockUntil(address) external view returns(uint64);
    function emergencyExitEnabled() external view returns(bool);
}
interface IStakingRouteToken {
    function approve(address,uint256) external returns(bool);
    function balanceOf(address) external view returns(uint256);
    function allowance(address,address) external view returns(uint256);
}
interface IStakingRouteQuote {
    function quoteUsdE18(address,uint256) external view returns(uint256,uint256);
}

interface IStakingRouteRewards {
    function stakingVault() external view returns(address);
    function rewardToken() external view returns(address);
    function rewardReserve() external view returns(uint256);
    function earned(address) external view returns(uint256);
    function isFullyBacked() external view returns(bool);
    function claim() external returns(uint256);
}

contract LQCGaslessStakingAdapter is IGaslessAccountingAdapter {
    enum Action { Deposit, Request, Recover, Claim }
    struct Order { Action action; uint256 amount; }
    struct State {uint256 user; uint256 held; uint256 principal; uint256 pending; uint256 reserve; uint256 rewardCash;}
    IStakingRouteVault public immutable vault;
    address public immutable rewards;
    IStakingRouteQuote public immutable quote;
    IStakingRouteToken public immutable asset;
    bytes32 private immutable vaultHash;
    bytes32 private immutable assetHash;
    bytes32 private immutable rewardHash;
    bytes32 private immutable quoteHash;
    error InvalidStakeRoute();
    error StakeAccountingMismatch();

    constructor(IStakingRouteVault vault_,address rewards_,IStakingRouteQuote quote_) {
        if(address(vault_).code.length==0||rewards_.code.length==0||address(quote_).code.length==0)
            revert InvalidStakeRoute();
        address token=vault_.asset();
        if(token.code.length==0||IStakingRouteRewards(rewards_).stakingVault()!=address(vault_)||
            IStakingRouteRewards(rewards_).rewardToken()!=token||address(vault_)==rewards_)revert InvalidStakeRoute();
        vault=vault_;rewards=rewards_;quote=quote_;asset=IStakingRouteToken(token);
        vaultHash=address(vault_).codehash;assetHash=token.codehash;
        rewardHash=rewards_.codehash;quoteHash=address(quote_).codehash;
    }
    function validate(Account.Call[] calldata calls,address account)
        external view returns(Order memory order,uint256 usd,address target)
    {
        if(address(vault).codehash!=vaultHash||address(asset).codehash!=assetHash||
            rewards.codehash!=rewardHash||address(quote).codehash!=quoteHash||vault.rewardAccounting()!=rewards||
            (calls.length!=1&&calls.length!=3))revert InvalidStakeRoute();
        Account.Call calldata operation=calls[calls.length==3?1:0];
        target=operation.to;
        if(operation.value!=0||operation.data.length<4)revert InvalidStakeRoute();
        bytes4 selector=bytes4(operation.data[:4]);
        if(calls.length==3){
            if(target!=address(vault)||selector!=IStakingRouteVault.stake.selector||operation.data.length!=68)
                revert InvalidStakeRoute();
            address beneficiary;
            (order.amount,beneficiary)=abi.decode(operation.data[4:],(uint256,address));
            if(beneficiary!=account||!_approval(calls[0],order.amount)||!_approval(calls[2],0))
                revert InvalidStakeRoute();
        } else if(target==rewards&&selector==IStakingRouteRewards.claim.selector&&operation.data.length==4){
            order.action=Action.Claim;
            IStakingRouteRewards module=IStakingRouteRewards(rewards);
            order.amount=module.earned(account);
            if(order.amount>module.rewardReserve()||!module.isFullyBacked())revert InvalidStakeRoute();
        } else {
            if(target!=address(vault)||operation.data.length!=36)revert InvalidStakeRoute();
            (uint256 pending,uint64 at)=vault.pendingUnstakeOf(account);
            if(selector==IStakingRouteVault.requestUnstake.selector){
                order.action=Action.Request;
                order.amount=abi.decode(operation.data[4:],(uint256));
                if(pending!=0||order.amount>vault.stakedBalance(account)||
                    (!vault.emergencyExitEnabled()&&block.timestamp<vault.lockUntil(account)))revert InvalidStakeRoute();
            } else if(selector==IStakingRouteVault.completeUnstake.selector){
                order.action=Action.Recover;
                order.amount=pending;
                if(abi.decode(operation.data[4:],(address))!=account||block.timestamp<at)revert InvalidStakeRoute();
            } else revert InvalidStakeRoute();
        }
        if(order.amount==0)revert InvalidStakeRoute();
        uint256 observed;
        (usd,observed)=quote.quoteUsdE18(address(asset),order.amount);
        if(usd==0||observed==0||observed>block.timestamp||block.timestamp-observed>120)revert InvalidStakeRoute();
    }

    function capture(bytes calldata,address account) external view returns(bytes memory) {
        if(!vault.isFullyBacked()||asset.allowance(account,address(vault))!=0)revert StakeAccountingMismatch();
        (uint256 pending,)=vault.pendingUnstakeOf(account);
        return abi.encode(State(asset.balanceOf(account),asset.balanceOf(address(vault)),vault.stakedBalance(account),
            pending,IStakingRouteRewards(rewards).rewardReserve(),asset.balanceOf(rewards)));
    }

    function reconcile(bytes calldata context,bytes calldata before_,bytes calldata after_) external pure {
        Order memory order=abi.decode(context,(Order));
        State memory a=abi.decode(before_,(State));
        State memory b=abi.decode(after_,(State));
        uint256 n=order.amount;
        if(order.action==Action.Claim){
            if(a.reserve!=b.reserve+n||a.rewardCash!=b.rewardCash+n||b.user!=a.user+n||
                a.principal!=b.principal||a.held!=b.held||a.pending!=b.pending)revert StakeAccountingMismatch();
            return;
        }
        if(a.reserve!=b.reserve||a.rewardCash!=b.rewardCash)revert StakeAccountingMismatch();
        if(order.action==Action.Deposit){
            if(a.user!=b.user+n||b.held!=a.held+n||b.principal!=a.principal+n||a.pending!=b.pending)
                revert StakeAccountingMismatch();
        } else if(order.action==Action.Request){
            if(a.user!=b.user||a.held!=b.held||a.principal!=b.principal+n||a.pending!=0||b.pending!=n)
                revert StakeAccountingMismatch();
        } else if(b.user!=a.user+n||a.held!=b.held+n||a.principal!=b.principal||a.pending!=n||b.pending!=0){
            revert StakeAccountingMismatch();
        }
    }
    function _approval(Account.Call calldata call_,uint256 amount) private view returns(bool) {
        return call_.to==address(asset)&&call_.value==0&&
            keccak256(call_.data)==keccak256(abi.encodeCall(IStakingRouteToken.approve,(address(vault),amount)));
    }
}
