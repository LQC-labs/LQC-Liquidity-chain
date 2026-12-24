// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCSmartAccount as Account} from "./LQCSmartAccount.sol";

interface IGaslessServiceRoute {
    function adapter() external view returns(address);
    function version() external view returns(uint256);
    function validate(Account.Call[] calldata calls,address account,uint256 version_)
        external view returns(address token,address target,uint256 amount,uint256 usd,bytes memory context);
}

contract LQCGaslessServiceRegistry {
    struct Binding {IGaslessServiceRoute route; bytes32 routeHash; address adapter; bytes32 adapterHash; bytes32 targetHash; uint256 policy;}
    struct Order {address adapter;address token;address target;uint256 amount;uint256 usd;bytes context;}
    address public immutable governance;
    uint256 public version=1;
    mapping(address=>mapping(bytes4=>Binding)) public bindings;
    error InvalidServiceBinding();

    constructor(address owner) {
        if(owner==address(0))revert InvalidServiceBinding();
        governance=owner;
    }

    function bind(address target,bytes4 selector,IGaslessServiceRoute route,bytes32 routeHash,bytes32 adapterHash) external {
        if(msg.sender!=governance||target.code.length==0||selector==0||
            address(route).code.length==0||address(route).codehash!=routeHash)revert InvalidServiceBinding();
        address adapter=route.adapter();
        if(adapter.code.length==0||adapter.codehash!=adapterHash)revert InvalidServiceBinding();
        bindings[target][selector]=Binding(route,routeHash,adapter,adapterHash,target.codehash,route.version());
        ++version;
    }

    function inspect(Account.Call[] calldata calls,address account,uint256 expected) external view returns(Order memory order) {
        if(calls.length!=1&&calls.length!=3)return order;
        Account.Call calldata call_=calls[calls.length==3?1:0];
        if(call_.data.length<4)return order;
        Binding storage b=bindings[call_.to][bytes4(call_.data[:4])];
        if(address(b.route)==address(0))return order;
        if(version!=expected||address(b.route).codehash!=b.routeHash||b.adapter.codehash!=b.adapterHash||
            b.route.adapter()!=b.adapter||call_.to.codehash!=b.targetHash||b.route.version()!=b.policy||call_.value!=0)revert InvalidServiceBinding();
        order.adapter=b.adapter;
        (order.token,order.target,order.amount,order.usd,order.context)=b.route.validate(calls,account,b.policy);
        if(order.target!=call_.to||order.amount==0||order.token.code.length==0)revert InvalidServiceBinding();
        if(calls.length==3&&(!_approval(calls[0],order.token,order.target,order.amount)||
            !_approval(calls[2],order.token,order.target,0)))revert InvalidServiceBinding();
    }
    function _approval(Account.Call calldata c,address token,address spender,uint256 amount) private pure returns(bool){
        return c.to==token&&c.value==0&&
            keccak256(c.data)==keccak256(abi.encodeWithSelector(bytes4(0x095ea7b3),spender,amount));
    }
}
