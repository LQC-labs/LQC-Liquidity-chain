// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LQCReceiptInclusion} from "./LQCReceiptInclusion.sol";

interface IReporterHub {
    function receipt() external view returns (address);
    function settlementVerifier() external view returns (address);
    function solverRegistry() external view returns (address);
    function internalSolver() external view returns (address);
    function settlements(bytes32 intent) external view returns (bytes32);
}

interface IReporterVerifier {
    struct Verification {
        bytes32 intentHash;
        bytes32 receiptHash;
        bytes32 quoteHash;
        address selectedSolver;
        uint256 amountOut;
    }
    function hub() external view returns (address);
    function settlementForIntent(bytes32 intent) external view returns (bytes32);
    function settlementForReceipt(bytes32 receiptHash) external view returns (bytes32);
    function verifications(bytes32 settlement) external view returns (Verification memory);
}

interface IReporterReceipt {
    function getReceiptHash(bytes32 intent) external view returns (bytes32);
    function receipts(bytes32 intent) external view returns (bytes32,address,bytes32,uint256,uint256);
}

interface IReporterReputation {
    function registry() external view returns (address);
    function recordResult(address solver, bool success, uint256 qualityBps) external;
}

/// @notice Records one successful reputation result per verified settlement.
/// @dev Inclusion is proven on-chain. The immutable operator separately verifies chain finality.
contract LQCSettlementReputationReporter {
    error Unauthorized();
    error InvalidBinding();
    error InvalidEvidence();
    error AlreadyRecorded();

    IReporterHub public immutable hub;
    IReporterReceipt public immutable receipt;
    IReporterVerifier public immutable verifier;
    IReporterReputation public immutable reputation;
    address public immutable finalityOperator;
    mapping(bytes32 => bool) public recorded;

    event SettlementReported(bytes32 indexed settlementId, bytes32 indexed intentHash, address indexed solver,
        uint256 amountOut, uint256 blockNumber, bytes32 blockHash);

    constructor(IReporterHub hub_, IReporterReputation reputation_, address operator_) {
        if (address(hub_).code.length == 0 || address(reputation_).code.length == 0 || operator_ == address(0)) {
            revert InvalidBinding();
        }
        address r = hub_.receipt();
        address v = hub_.settlementVerifier();
        if (r.code.length == 0 || v.code.length == 0 || IReporterVerifier(v).hub() != address(hub_) ||
            reputation_.registry() != hub_.solverRegistry()) revert InvalidBinding();
        hub = hub_;
        receipt = IReporterReceipt(r);
        verifier = IReporterVerifier(v);
        reputation = reputation_;
        finalityOperator = operator_;
    }

    struct Inclusion {
        bytes header;
        uint256 txIndex;
        bytes[] nodes;
        bytes rawReceipt;
        uint256 settlementLog;
        uint256 receiptLog;
    }

    function report(bytes32 settlementId, bytes32 intent, address solver, bytes32 receiptHash,
        uint256 amountOut, uint256 settledBlock, bytes32 settledHash, Inclusion calldata proof) external
    {
        if (msg.sender != finalityOperator) revert Unauthorized();
        if (recorded[settlementId]) revert AlreadyRecorded();
        if (settlementId == bytes32(0) || intent == bytes32(0) || solver == address(0) ||
            receiptHash == bytes32(0) || amountOut == 0 || settledHash == bytes32(0) ||
            settledBlock >= block.number || blockhash(settledBlock) != settledHash) revert InvalidEvidence();
        IReporterVerifier.Verification memory v = verifier.verifications(settlementId);
        if (v.intentHash != intent || v.selectedSolver != solver || v.receiptHash != receiptHash ||
            v.amountOut != amountOut || verifier.settlementForIntent(intent) != settlementId ||
            verifier.settlementForReceipt(receiptHash) != settlementId) revert InvalidEvidence();
        (bytes32 execution,address receiptSolver,bytes32 route,uint256 received,uint256 time) = receipt.receipts(intent);
        if (receiptSolver != hub.internalSolver() || received != amountOut || receipt.getReceiptHash(intent) != receiptHash ||
            hub.settlements(intent) != keccak256(abi.encode(intent,v.quoteHash,solver,receiptHash,amountOut))) {
            revert InvalidEvidence();
        }
        if (keccak256(proof.rawReceipt) != LQCReceiptInclusion.receiptHash(proof.header,settledHash,proof.txIndex,proof.nodes)) {
            revert InvalidEvidence();
        }
        bytes32[4] memory settlementTopics = [
            keccak256("SettlementVerified(bytes32,bytes32,bytes32,address,uint256)"),settlementId,intent,receiptHash
        ];
        bytes32[4] memory receiptTopics = [
            keccak256("ReceiptRecorded(bytes32,bytes32,address,bytes32,uint256,uint256)"),
            intent,execution,bytes32(uint256(uint160(receiptSolver)))
        ];
        LQCReceiptInclusion.verifyLogs(proof.rawReceipt,proof.settlementLog,proof.receiptLog,
            keccak256(abi.encode(address(verifier),settlementTopics,keccak256(abi.encode(solver,amountOut)))),
            keccak256(abi.encode(address(receipt),receiptTopics,keccak256(abi.encode(route,received,time)))));
        recorded[settlementId] = true;
        emit SettlementReported(settlementId,intent,solver,amountOut,settledBlock,settledHash);
        reputation.recordResult(solver,true,10_000);
    }
}
