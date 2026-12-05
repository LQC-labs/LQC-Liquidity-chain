// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

contract DeploymentFixture {
    address public immutable owner = msg.sender;
    address public riskRegistry;
    address public router;
    address public quoteBook;
    address public settlementVerifier;
    address public hub;

    function link(address risk, address route, address book, address verifier, address parent) external {
        require(msg.sender == owner);
        riskRegistry = risk;
        router = route;
        quoteBook = book;
        settlementVerifier = verifier;
        hub = parent;
    }
    function forward(address target, bytes calldata data) external returns (bytes memory result) {
        require(msg.sender == owner);
        (bool ok, bytes memory value) = target.call(data);
        if (!ok) assembly { revert(add(value, 32), mload(value)) }
        return value;
    }
}
