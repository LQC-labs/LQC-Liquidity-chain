// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface IScopedRevenueLedger {
    function economicReceipts() external view returns(address);
    function revenueVerifier() external view returns(address);
    function revenueVerifierHash() external view returns(bytes32);
}

/// @notice Single admission namespace for explicitly admitted audited Ledger instances.
/// @dev Deliberately accepts only one fee claim per canonical transaction regardless of log format.
contract EconomicReceiptRegistry {
    address public immutable authority;
    address public immutable scopedVerifier;
    bytes32 public immutable scopedVerifierHash;
    mapping(address => bytes32) public ledgerCodeHash;
    mapping(bytes32 => address) public consumedBy;
    error Rejected();
    constructor(address authority_,address verifier_,bytes32 expectedVerifierHash){
        if(authority_==address(0)||verifier_.code.length==0||verifier_.codehash!=expectedVerifierHash)revert Rejected();
        authority=authority_;
        scopedVerifier=verifier_;
        scopedVerifierHash=expectedVerifierHash;
    }

    function admit(address ledger,bytes32 expectedCodeHash) external {
        if(msg.sender!=authority||ledgerCodeHash[ledger]!=0||ledger.code.length==0||
          ledger.codehash!=expectedCodeHash||!_bound(ledger))revert Rejected();
        ledgerCodeHash[ledger]=expectedCodeHash;
    }

    function _bound(address ledger) private view returns(bool) {
        IScopedRevenueLedger candidate=IScopedRevenueLedger(ledger);
        return scopedVerifier.codehash==scopedVerifierHash&&candidate.economicReceipts()==address(this)&&
            candidate.revenueVerifier()==scopedVerifier&&candidate.revenueVerifierHash()==scopedVerifierHash;
    }

    function consume(uint256 chainId,bytes32 txHash) external {
        bytes32 admitted=ledgerCodeHash[msg.sender];
        if(chainId!=block.chainid||txHash==0||admitted==0||admitted!=msg.sender.codehash||!_bound(msg.sender))revert Rejected();
        bytes32 key=keccak256(abi.encode(chainId,txHash));
        if(consumedBy[key]!=address(0))revert Rejected();
        consumedBy[key]=msg.sender;
    }
}
