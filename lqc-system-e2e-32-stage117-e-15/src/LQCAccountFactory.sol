// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCSmartAccount} from "./LQCSmartAccount.sol";

contract LQCAccountFactory {
    event AccountCreated(address indexed account, address indexed initialOwner, bytes32 indexed salt);
    mapping(address => bool) public isAccount;

    function predict(address owner, address guardian, address recoveryOwner, bytes32 salt) public view returns(address) {
        bytes32 initHash=keccak256(abi.encodePacked(type(LQCSmartAccount).creationCode,abi.encode(owner,guardian,recoveryOwner)));
        return address(uint160(uint256(keccak256(abi.encodePacked(hex"ff",address(this),salt,initHash)))));
    }

    /// @notice Permissionless deployment cannot change the owner or recovery settings bound into the address.
    function create(address owner, address guardian, address recoveryOwner, bytes32 salt) external returns(address account) {
        account=predict(owner,guardian,recoveryOwner,salt);
        if (isAccount[account]) return account;
        account=address(new LQCSmartAccount{salt:salt}(owner,guardian,recoveryOwner));
        isAccount[account]=true;
        emit AccountCreated(account,owner,salt);
    }
}
