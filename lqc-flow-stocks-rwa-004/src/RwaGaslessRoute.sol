// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {RwaExecution,ITestToken} from "./RwaExecution.sol";
contract RwaGaslessRoute {
    struct Call {address to;uint256 value;bytes data;}
    RwaExecution public immutable venue;
    bytes32 public immutable venueHash;
    uint256 public constant version=1;
    error InvalidRoute();
    constructor(RwaExecution v){venue=v;venueHash=address(v).codehash;}
    function adapter() external view returns(address){return address(this);}
    function validate(Call[] calldata calls,address account,uint256 expected) external view
        returns(address token,address target,uint256 amount,uint256 usd,bytes memory context){
        if(expected!=version||address(venue).codehash!=venueHash||calls.length!=1||calls[0].to!=address(venue)||
            calls[0].value!=0||bytes4(calls[0].data)!=RwaExecution.fill.selector)revert InvalidRoute();
        RwaExecution.Order memory o=abi.decode(calls[0].data[4:],(RwaExecution.Order));
        if(account!=o.account)revert InvalidRoute();
        venue.preview(o);
        // The sole onchain test payment token represents 18-decimal mock LQUSD.
        // Its USD assessment is authorized by the exact RWA003 quote commitment.
        return(o.side==0?o.payment:o.stock,address(venue),o.side==0?o.paymentAmount:o.quantity,o.paymentAmount,abi.encode(o));
    }
    function capture(bytes calldata context,address account) external view returns(bytes memory){
        RwaExecution.Order memory o=abi.decode(context,(RwaExecution.Order));
        if(account!=o.account||address(venue).codehash!=venueHash)revert InvalidRoute();
        return abi.encode(ITestToken(o.stock).balanceOf(account),ITestToken(o.payment).balanceOf(account),
            ITestToken(o.stock).balanceOf(address(venue)),ITestToken(o.payment).balanceOf(address(venue)));
    }
    function reconcile(bytes calldata context,bytes calldata before_,bytes calldata after_) external pure {
        RwaExecution.Order memory o=abi.decode(context,(RwaExecution.Order));
        (uint256 s,uint256 p,uint256 vs,uint256 vp)=abi.decode(before_,(uint256,uint256,uint256,uint256));
        (uint256 a,uint256 b,uint256 c,uint256 d)=abi.decode(after_,(uint256,uint256,uint256,uint256));
        if(o.side==0){if(a!=s+o.quantity||b+o.paymentAmount!=p||c+o.quantity!=vs||d!=vp+o.paymentAmount)revert InvalidRoute();}
        else{if(a+o.quantity!=s||b!=p+o.paymentAmount||c!=vs+o.quantity||d+o.paymentAmount!=vp)revert InvalidRoute();}
    }
}
