// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LQCSmartAccount as Account} from "./LQCSmartAccount.sol";
import {LQCGaslessStakingAdapter as Staking} from "./LQCGaslessStakingAdapter.sol";

/// @notice A versioned service registration. Any reconfiguration requires Relay re-binding.
contract LQCGaslessStakingRegistry {
    address public immutable governance;
    Staking public immutable adapter;
    address public immutable vault;
    address public immutable rewards;
    bytes32 public immutable adapterHash;
    uint256 public version=1;
    uint256 public depositMinimum=20 ether;
    uint256 public recoveryMinimum=20 ether;
    uint256 public rewardMinimum=10 ether;
    error InvalidStakingBinding();

    constructor(address governance_,Staking adapter_,bytes32 approvedHash) {
        if(governance_==address(0)||address(adapter_).code.length==0||
            address(adapter_).codehash!=approvedHash)revert InvalidStakingBinding();
        governance=governance_;adapter=adapter_;adapterHash=approvedHash;
        vault=address(adapter_.vault());rewards=adapter_.rewards();
    }

    function setMinimums(uint256 deposit,uint256 recovery,uint256 reward) external {
        if(msg.sender!=governance)revert InvalidStakingBinding();
        depositMinimum=deposit;recoveryMinimum=recovery;rewardMinimum=reward;
        ++version;
    }

    function validate(Account.Call[] calldata calls,address account,uint256 expectedVersion)
        external view returns(address token,address target,uint256 amount,uint256 usd,bytes memory context)
    {
        if(address(adapter).codehash!=adapterHash||version!=expectedVersion)revert InvalidStakingBinding();
        Staking.Order memory order;
        (order,usd,target)=adapter.validate(calls,account);
        uint256 floor=order.action==Staking.Action.Deposit?depositMinimum:
            order.action==Staking.Action.Claim?rewardMinimum:recoveryMinimum;
        if(usd<floor||target!=vault&&target!=rewards)revert InvalidStakingBinding();
        return (address(adapter.asset()),target,order.amount,usd,abi.encode(order));
    }
}
