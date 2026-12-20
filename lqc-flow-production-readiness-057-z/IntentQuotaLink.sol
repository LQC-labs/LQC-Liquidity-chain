// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {QuotaTicket, RemoteQuotaTickets} from "./QuotaTickets.sol";
import {SourceApprovalProof} from "./SourceApprovalProof.sol";

/// @notice One permanently bound Intent sponsorship relay can consume a
/// canonical quota ticket through this link, inside its guarded sponsor call.
/// The existing relay ABI and historical fee proof envelope remain intact.
contract IntentQuotaLink {
    RemoteQuotaTickets public immutable gate;
    bytes32 public immutable gateHash;
    address public immutable relay;
    bytes32 public immutable relayHash;
    address public immutable policy;
    bytes32 public immutable policyHash;
    mapping(bytes32 => QuotaTicket.Terms) private termsByBudget;

    error QuotaHold();

    constructor(RemoteQuotaTickets gate_, address relay_, address policy_) {
        if (block.chainid != 31337 || address(gate_).code.length == 0 ||
            relay_.code.length == 0 || policy_.code.length == 0) revert QuotaHold();
        gate = gate_;
        gateHash = address(gate_).codehash;
        relay = relay_;
        relayHash = relay_.codehash;
        policy = policy_;
        policyHash = policy_.codehash;
    }

    function ready() public view returns (bool) {
        return block.chainid == 31337 && address(gate).codehash == gateHash &&
            relay.codehash == relayHash && policy.codehash == policyHash &&
            gate.consumer() == address(this) && gate.consumerHash() == address(this).codehash &&
            gate.remoteRelay() == relay && gate.relayHash() == relayHash &&
            gate.remotePolicy() == policy && gate.policyHash() == policyHash;
    }

    /// Anyone may deliver evidence. No caller can change a proven ticket's
    /// preimage or replace the authorization for an existing budget.
    /// Also accept the exact preimage of a ticket already imported directly
    /// into the original public gate, avoiding a front-running denial of service.
    function importTicket(QuotaTicket.Terms calldata t, SourceApprovalProof.Evidence calldata evidence) external {
        if (!ready() || t.remoteRelay != relay || t.remotePolicy != policy ||
            t.budgetDigest == bytes32(0) || termsByBudget[t.budgetDigest].wallet != address(0)) revert QuotaHold();
        bytes32 id = QuotaTicket.id(gate.scope(), t);
        bytes32 registered = gate.byBudget(t.budgetDigest);
        if (registered == bytes32(0)) gate.importTicket(t, evidence);
        else if (registered != id) revert QuotaHold();
        termsByBudget[t.budgetDigest] = t;
    }

    function consumeBudget(address wallet, address account, bytes32 budget,
        uint256 nonce, uint256 epoch, uint256 cost, uint256 deadline) external {
        if (msg.sender != relay || !ready()) revert QuotaHold();
        QuotaTicket.Terms memory t = termsByBudget[budget];
        if (t.wallet != wallet || wallet == address(0) || t.remoteAccount != account ||
            t.budgetDigest != budget || t.remoteNonce != nonce || t.remoteKeyEpoch != epoch ||
            t.maxCost != cost || deadline > t.expires || deadline <= block.timestamp) revert QuotaHold();
        // The existing gate rechecks the finality of the stored reservation,
        // UTC day, expiry, identity, hashes, nonce and one-time use.
        gate.consume(t, wallet, relay, policy, account, budget, nonce, epoch, cost);
    }
}
