// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LQCFlowAdapter} from "./LQCFlowAdapter.sol";
import {ILQCFlowFactory} from "../../interfaces/ILQCFlowFactory.sol";

interface IFlowFactoryBinding {
    function factory() external view returns (address);
}

interface IFlowPairBinding is IFlowFactoryBinding {
    function token0() external view returns (address);
    function token1() external view returns (address);
}

/// @notice Bidirectional direct swaps through one immutable Flow pool.
contract LQCPinnedFlowPoolAdapter is LQCFlowAdapter {
    address public immutable factory;
    address public immutable pool;
    address public immutable token0;
    address public immutable token1;

    error PoolBindingMismatch();

    constructor(address router_, address factory_, address pool_, address token0_, address token1_)
        LQCFlowAdapter(router_)
    {
        if (factory_.code.length == 0 || pool_.code.length == 0 ||
            token0_.code.length == 0 || token1_.code.length == 0 || token0_ >= token1_) revert PoolBindingMismatch();
        factory = factory_;
        pool = pool_;
        token0 = token0_;
        token1 = token1_;
        _checkPool();
    }

    function _validatedPath(address tokenIn, address tokenOut, bytes calldata routeData)
        internal view override returns (address[] memory path)
    {
        path = abi.decode(routeData, (address[]));
        if (path.length != 2 || path[0] != tokenIn || path[1] != tokenOut ||
            !((tokenIn == token0 && tokenOut == token1) || (tokenIn == token1 && tokenOut == token0))) {
            revert InvalidRoute();
        }
        _checkPool();
    }

    function _checkPool() private view {
        IFlowPairBinding pair = IFlowPairBinding(pool);
        if (IFlowFactoryBinding(address(flowRouter)).factory() != factory ||
            ILQCFlowFactory(factory).getPair(token0, token1) != pool ||
            ILQCFlowFactory(factory).getPair(token1, token0) != pool ||
            pair.factory() != factory || pair.token0() != token0 || pair.token1() != token1) {
            revert PoolBindingMismatch();
        }
    }
}
