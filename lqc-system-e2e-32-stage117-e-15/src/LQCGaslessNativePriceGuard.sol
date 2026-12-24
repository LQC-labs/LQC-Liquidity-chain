// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {INativeBudgetQuote} from "./LQCGaslessBudgetManager.sol";

/// @notice Bounds native USD quotes from two reviewed, independently governed E18 sources.
contract LQCGaslessNativePriceGuard is INativeBudgetQuote {
    INativeBudgetQuote public immutable primary;
    INativeBudgetQuote public immutable witness;
    bytes32 private immutable primaryHash;
    bytes32 private immutable witnessHash;
    uint256 public immutable maxDeviationBps;
    error InvalidNativeQuote();

    constructor(INativeBudgetQuote a,INativeBudgetQuote b,uint256 deviation) {
        if(address(a)==address(b)||address(a).code.length==0||address(b).code.length==0||
            deviation==0||deviation>500)revert InvalidNativeQuote();
        primary=a;witness=b;maxDeviationBps=deviation;
        primaryHash=address(a).codehash;witnessHash=address(b).codehash;
    }

    function nativeUsdE18() external view returns(uint256 price,uint256 observedAt){
        if(address(primary).codehash!=primaryHash||address(witness).codehash!=witnessHash)revert InvalidNativeQuote();
        (uint256 a,uint256 t1)=primary.nativeUsdE18();
        (uint256 b,uint256 t2)=witness.nativeUsdE18();
        observedAt=t1<t2?t1:t2;
        uint256 latest=t1<t2?t2:t1;
        if(observedAt==0||latest>block.timestamp||block.timestamp-observedAt>120||latest-observedAt>30||
            a==0||b==0||a>type(uint128).max||b>type(uint128).max)revert InvalidNativeQuote();
        price=a>b?a:b;
        uint256 low=a<b?a:b;
        if((price-low)*10_000>low*maxDeviationBps)revert InvalidNativeQuote();
    }
}
