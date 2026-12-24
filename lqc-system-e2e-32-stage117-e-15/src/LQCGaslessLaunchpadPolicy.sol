// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCSmartAccount as Account} from "./LQCSmartAccount.sol";
import {LQCGaslessLaunchpadAdapter as Launch} from "./LQCGaslessLaunchpadAdapter.sol";

/// @notice Participation uses the approved USD 20 floor. Exits retain the shared policy minimum.
contract LQCGaslessLaunchpadPolicy {
    Launch public immutable adapter;
    uint256 public constant version=1;
    error BelowLaunchpadMinimum();

    constructor(Launch adapter_) {
        if(address(adapter_).code.length==0)revert BelowLaunchpadMinimum();
        adapter=adapter_;
    }

    function validate(Account.Call[] calldata calls,address account,uint256 expected)
        external view returns(address token,address target,uint256 amount,uint256 usd,bytes memory context)
    {
        if(expected!=version)revert BelowLaunchpadMinimum();
        Launch.Order memory o;
        (o,usd)=adapter.validate(calls,account);
        if(o.action==Launch.Action.Participate&&usd<20 ether)revert BelowLaunchpadMinimum();
        return (o.token,address(adapter.sale()),o.amount,usd,abi.encode(o));
    }
}
