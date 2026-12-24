// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCGaslessFuturesAdapter as Futures,IFuturesGaslessEngine} from "./LQCGaslessFuturesAdapter.sol";

/// @notice Version-bound typed route. Future service modules require dedicated bindings.
contract LQCGaslessAdapterRegistry {
    address public immutable governance;
    bytes32 public immutable approvedFuturesRuntimeHash;
    Futures public futures;
    bytes32 public runtimeHash;
    uint256 public version;
    uint256 public addMarginMinimum;
    uint256 public removeMarginMinimum;
    error InvalidBinding();
    event FuturesBound(address indexed adapter,address indexed engine,uint256 version);

    constructor(address governance_,bytes32 approvedFuturesRuntimeHash_) {
        if(governance_==address(0)||approvedFuturesRuntimeHash_==0)revert InvalidBinding();
        governance=governance_;
        approvedFuturesRuntimeHash=approvedFuturesRuntimeHash_;
    }

    function bind(Futures adapter,address engine,bytes32 hash,uint256 addMinimum,uint256 removeMinimum) external {
        if(msg.sender!=governance||address(adapter).code.length==0||address(adapter).codehash!=hash||hash!=approvedFuturesRuntimeHash||
            address(adapter.engine())!=engine||engine.code.length==0)revert InvalidBinding();
        futures=adapter;
        runtimeHash=hash;
        addMarginMinimum=addMinimum;
        removeMarginMinimum=removeMinimum;
        emit FuturesBound(address(adapter),engine,++version);
    }

    function validate(address target,uint256 value,bytes calldata data,address account,uint256 deadline,uint256 expectedVersion)
        external view returns(address token,uint256 marginUsd,bool priority,uint256 amount)
    {
        if(expectedVersion!=version||address(futures).codehash!=runtimeHash||address(futures.engine())!=target||
            data.length<4||bytes4(data[:4])!=IFuturesGaslessEngine.executeAuthorizedPositionActionWithProof.selector)
            revert InvalidBinding();
        (token,marginUsd,priority)=futures.validate(target,value,data,account,deadline);
        (IFuturesGaslessEngine.Request memory req,,)=abi.decode(data[4:],(IFuturesGaslessEngine.Request,bytes,bytes));
        amount=req.margin;
        if((req.action==3&&marginUsd<addMarginMinimum)||(req.action==4&&marginUsd<removeMarginMinimum))
            revert InvalidBinding();
    }
}
