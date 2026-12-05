// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCSmartAccount as Account} from "./LQCSmartAccount.sol";

interface IGaslessServiceRoute {
    function adapter() external view returns(address);
    function version() external view returns(uint256);
    function validate(Account.Call[] calldata calls,address account,uint256 version_)
        external view returns(address token,address target,uint256 amount,uint256 usd,bytes memory context);
}

interface ICreatorApprovalRoot {
    function governance() external view returns(address);
    function configurationHash() external view returns(bytes32);
    function evidence() external view returns(bytes32);
    function asset() external view returns(address);
    function quote() external view returns(address);
    function assertApproved(address candidate,address token) external view;
}

interface IApprovedCreatorRoute {
    function creatorApprovalVersion() external pure returns(uint256);
    function validateApproved(Account.Call[] calldata calls,address account,ICreatorApprovalRoot approval)
        external view returns(address,address,uint256,uint256,bytes memory);
}

contract LQCGaslessServiceRegistry {
    struct Binding {IGaslessServiceRoute route; bytes32 routeHash; address adapter; bytes32 adapterHash; bytes32 targetHash; uint256 policy;}
    struct Order {address adapter;address token;address target;uint256 amount;uint256 usd;bytes context;}
    address public immutable governance;
    uint256 public version=1;
    mapping(address=>mapping(bytes4=>Binding)) public bindings;
    struct CreatorBinding {
        address target;
        bytes32 targetHash;
        ICreatorApprovalRoot approval;
        bytes32 approvalHash;
        bytes32 configuration;
        bytes32 evidence;
        address asset;
    }
    CreatorBinding public creator;
    address public immutable creatorReviewer;
    uint256 public constant creatorPolicyVersion=1;
    bytes32 public reviewedCreatorBinding;
    bytes32 private activeCreatorBinding;
    bytes4 private constant CREATOR_CLAIM = bytes4(keccak256("claim((bytes32,address,address,uint256,uint256,uint64),bytes)"));
    bytes4 private constant CREATOR_BATCH = bytes4(keccak256("pay((bytes32,address,address,uint256,uint256,uint64)[],bytes[])"));
    event CreatorBound(address indexed target,address indexed approval,uint256 version);
    error InvalidServiceBinding();

    constructor(address owner,address reviewer) {
        if(owner==address(0)||reviewer==address(0)||reviewer==owner)revert InvalidServiceBinding();
        governance=owner;
        creatorReviewer=reviewer;
    }

    function bind(address target,bytes4 selector,IGaslessServiceRoute route,bytes32 routeHash,bytes32 adapterHash) external {
        if(msg.sender!=governance||target.code.length==0||selector==0||target==creator.target||
            selector==CREATOR_CLAIM||selector==CREATOR_BATCH||
            address(route).code.length==0||address(route).codehash!=routeHash)revert InvalidServiceBinding();
        address adapter=route.adapter();
        if(adapter.code.length==0||adapter.codehash!=adapterHash)revert InvalidServiceBinding();
        bindings[target][selector]=Binding(route,routeHash,adapter,adapterHash,target.codehash,route.version());
        ++version;
    }

    function reviewCreator(bytes32 bindingHash) external {
        if(msg.sender!=creatorReviewer)revert InvalidServiceBinding();
        reviewedCreatorBinding=bindingHash;
        ++version;
    }

    function creatorBindingHash(CreatorBinding calldata binding) public view returns(bytes32){
        return keccak256(abi.encode(block.chainid,address(this),binding));
    }

    /// @dev The independent review manifest supplies these exact addresses and hashes.
    function bindCreator(CreatorBinding calldata next) external {
        bytes32 reviewed=creatorBindingHash(next);
        if(msg.sender!=governance||reviewed!=reviewedCreatorBinding||next.target.code.length==0||next.target.codehash!=next.targetHash||
            (creator.target!=address(0)&&next.target!=creator.target)||
            address(next.approval).code.length==0||address(next.approval).codehash!=next.approvalHash||
            next.configuration==bytes32(0)||next.evidence==bytes32(0)||
            next.approval.governance()!=governance||next.approval.configurationHash()!=next.configuration||
            next.approval.evidence()!=next.evidence||next.approval.asset()!=next.asset)
            revert InvalidServiceBinding();
        if(IApprovedCreatorRoute(next.target).creatorApprovalVersion()!=1)revert InvalidServiceBinding();
        next.approval.assertApproved(next.approval.quote(),next.asset);
        creator=next;
        activeCreatorBinding=reviewed;
        emit CreatorBound(next.target,address(next.approval),++version);
    }

    function inspect(Account.Call[] calldata calls,address account,uint256 expected) external view returns(Order memory order) {
        if(version!=expected)revert InvalidServiceBinding();
        if(calls.length!=1&&calls.length!=3)return order;
        Account.Call calldata call_=calls[calls.length==3?1:0];
        if(call_.data.length<4)return order;
        bytes4 selector=bytes4(call_.data[:4]);
        if(selector==CREATOR_CLAIM||selector==CREATOR_BATCH||call_.to==creator.target){
            CreatorBinding storage current=creator;
            if(activeCreatorBinding!=reviewedCreatorBinding||calls.length!=1||selector!=CREATOR_CLAIM||call_.to!=current.target||call_.value!=0||
                call_.to.codehash!=current.targetHash||address(current.approval).codehash!=current.approvalHash)
                revert InvalidServiceBinding();
            order.adapter=current.target;
            (order.token,order.target,order.amount,order.usd,order.context)=
                IApprovedCreatorRoute(current.target).validateApproved(calls,account,current.approval);
            if(order.token!=current.asset||order.target!=current.target||order.amount==0)
                revert InvalidServiceBinding();
            return order;
        }
        Binding storage b=bindings[call_.to][selector];
        if(address(b.route)==address(0))return order;
        if(address(b.route).codehash!=b.routeHash||b.adapter.codehash!=b.adapterHash||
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
