// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IGaslessAccountingAdapter} from "./IGaslessAccountingAdapter.sol";

import {LQCSmartAccount as Account} from "./LQCSmartAccount.sol";
import {LQCExecutionRouter as Router} from "./router-v2/LQCExecutionRouter.sol";
import {LQCPinnedFlowPoolAdapter as Pinned} from "./router-v2/adapters/LQCPinnedFlowPoolAdapter.sol";

interface IDexGaslessQuote {
    function quoteUsdE18(address token,uint256 amount) external view returns(uint256,uint256);
}
interface IDexGaslessAsset {
    function approve(address spender,uint256 amount) external returns(bool);
    function balanceOf(address holder) external view returns(uint256);
    function allowance(address holder,address spender) external view returns(uint256);
}

/// @notice Validates one exact-input Router swap and its two narrowly scoped allowance calls.
contract LQCGaslessDexAdapter is IGaslessAccountingAdapter {
    struct Swap {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint256 minOut;
        uint256 usd;
    }
    struct Request {
        bytes32 dexId;
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint256 minOut;
        address recipient;
        uint256 deadline;
        bytes path;
    }
    Router public immutable router;
    Pinned public immutable pinned;
    IDexGaslessQuote public immutable oracle;
    bytes32 public immutable dexId;
    uint256 public immutable maxSlippageBps;
    bytes32 private immutable routerHash;
    bytes32 private immutable pinnedHash;
    bytes32 private immutable oracleHash;

    error InvalidDexRoute();
    error InvalidDexQuote();
    error DexAccountingMismatch();

    constructor(Router router_,Pinned pinned_,IDexGaslessQuote oracle_,bytes32 id,uint256 slippage) {
        if(address(router_).code.length==0||address(pinned_).code.length==0||address(oracle_).code.length==0||
            address(router_.riskRegistry()).code.length==0||id==bytes32(0)||slippage>500)revert InvalidDexRoute();
        router=router_;
        pinned=pinned_;
        oracle=oracle_;
        dexId=id;
        maxSlippageBps=slippage;
        routerHash=address(router_).codehash;
        pinnedHash=address(pinned_).codehash;
        oracleHash=address(oracle_).codehash;
    }

    function validate(Account.Call[] calldata calls,address account,uint256 expires) external view returns(Swap memory swap) {
        if(address(router).codehash!=routerHash||address(pinned).codehash!=pinnedHash||
            calls.length!=3||calls[1].to!=address(router)||calls[1].value!=0||
            calls[1].data.length<4||bytes4(calls[1].data[:4])!=Router.swapExactInput.selector)revert InvalidDexRoute();
        Request memory request=abi.decode(bytes.concat(bytes32(uint256(32)),calls[1].data[4:]),(Request));
        (address adapter,bool enabled,)=router.registry().getDex(dexId);
        if(!enabled||adapter!=address(pinned)||request.dexId!=dexId||request.recipient!=account||
            request.deadline<block.timestamp||request.deadline>expires||request.amountIn==0||request.minOut==0||
            request.tokenIn==request.tokenOut||!_allowanceCall(calls[0],request.tokenIn,request.amountIn)||
            !_allowanceCall(calls[2],request.tokenIn,0))revert InvalidDexRoute();
        address[] memory path=new address[](2);
        path[0]=request.tokenIn;
        path[1]=request.tokenOut;
        if(keccak256(request.path)!=keccak256(abi.encode(path))||
            !((path[0]==pinned.token0()&&path[1]==pinned.token1())||
              (path[0]==pinned.token1()&&path[1]==pinned.token0())))revert InvalidDexRoute();
        uint256 usd=_quote(request.tokenIn,request.amountIn);
        uint256 outUsd=_quote(request.tokenOut,request.minOut);
        if(usd>type(uint128).max||outUsd<((usd*(10_000-maxSlippageBps)+9_999)/10_000))revert InvalidDexQuote();
        return Swap(request.tokenIn,request.tokenOut,request.amountIn,request.minOut,usd);
    }

    function snapshot(Swap calldata swap,address account) external view returns(uint256 input,uint256 output) {
        if(IDexGaslessAsset(swap.tokenIn).allowance(account,address(router))!=0)revert DexAccountingMismatch();
        return (IDexGaslessAsset(swap.tokenIn).balanceOf(account),IDexGaslessAsset(swap.tokenOut).balanceOf(account));
    }

    function _allowanceCall(Account.Call calldata call_,address token,uint256 amount) private view returns(bool) {
        return call_.to==token&&call_.value==0&&
            keccak256(call_.data)==keccak256(abi.encodeCall(IDexGaslessAsset.approve,(address(router),amount)));
    }

    function _quote(address token,uint256 amount) private view returns(uint256 usd) {
        if(address(oracle).codehash!=oracleHash)revert InvalidDexQuote();
        uint256 observed;
        (usd,observed)=oracle.quoteUsdE18(token,amount);
        if(usd==0||observed==0||observed>block.timestamp||block.timestamp-observed>120)revert InvalidDexQuote();
    }

    function capture(bytes calldata context,address account) external view returns(bytes memory) {
        (uint256 input,uint256 output)=this.snapshot(abi.decode(context,(Swap)),account);
        return abi.encode(input,output);
    }
    function reconcile(bytes calldata context,bytes calldata before_,bytes calldata after_) external pure {
        Swap memory order=abi.decode(context,(Swap));
        (uint256 input,uint256 output)=abi.decode(before_,(uint256,uint256));
        (uint256 nextInput,uint256 nextOutput)=abi.decode(after_,(uint256,uint256));
        if(input<order.amountIn||nextInput!=input-order.amountIn||nextOutput<output||nextOutput-output<order.minOut)
            revert DexAccountingMismatch();
    }
}
