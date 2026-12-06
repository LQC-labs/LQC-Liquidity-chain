// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LQCServiceRevenueProof as Verifier} from "./LQCServiceRevenueProof.sol";

import {EconomicReceiptRegistry} from "./EconomicReceiptRegistry.sol";

/// @notice Non-custodial record of independently reviewed realized service revenue.
/// @dev A record is an attestation, not a proof of receipt or entitlement to payment.
/// No sale proceeds, token custody, payout authorization or distribution rates.
contract LQCServiceRevenueLedger {
    error InvalidRevenue();
    error Unauthorized();
    enum Status { Missing, Pending, Confirmed, Rejected }
    struct Evidence {
        uint256 sourceChain;
        bytes32 transactionHash;
        uint256 eventIndex;
        address source;
        uint256 projectId;
        address asset;
        uint256 gross;
        uint256 costs;
        bytes32 supportingEvidence;
    }
    struct Record { Evidence evidence; Status status; bytes32 financeEvidence; }
    EconomicReceiptRegistry public immutable economicReceipts;
    address public immutable reporter;
    address public immutable finance;
    mapping(bytes32=>Record) private records;
    mapping(uint256=>mapping(address=>uint256)) public confirmedNet;
    mapping(bytes32=>bool) public allocated;
    mapping(bytes32=>uint256) public refunded;
    mapping(bytes32=>bytes32) public pendingRefund;
    mapping(bytes32=>bool) public usedRefundEvidence;
    address public allocator;
    bytes32 public allocatorHash;
    address public proposedAllocator;
    bytes32 public proposedAllocatorHash;
    Verifier public revenueVerifier;
    bytes32 public revenueVerifierHash;
    bytes32 public proposedVerifierBinding;
    mapping(bytes32=>bytes32) public verifiedBlock;
    uint256 public recordCount;
    event RevenueVerifierBound(address indexed verifier,bytes32 hash);
    event AllocatorBound(address indexed allocator,bytes32 runtimeHash);
    event RefundConfirmed(bytes32 indexed id,bytes32 indexed evidence,uint256 amount);
    event Reported(bytes32 indexed id,uint256 indexed projectId,address indexed asset,uint256 net);
    event Reviewed(bytes32 indexed id,Status status,bytes32 financeEvidence);
    constructor(address reporter_,address finance_,EconomicReceiptRegistry registry_) {
        if(reporter_==address(0)||finance_==address(0)||reporter_==finance_)revert Unauthorized();
        if(address(registry_).code.length==0)revert Unauthorized();
        economicReceipts=registry_;reporter=reporter_;finance=finance_;
    }
    /// @dev Source chain + transaction + canonical event index identify the economic event.
    /// Deliberately excludes mutable attribution, amount and documentation.
    function eventId(uint256 chain,bytes32 txHash,uint256 index) public pure returns(bytes32) {
        return keccak256(abi.encode(chain,txHash,index));
    }
    /// @dev Both roles approve the exact deployment and runtime; only an empty ledger may switch.
    function proposeVerifier(Verifier v,bytes32 hash) external {
        if(msg.sender!=reporter)revert Unauthorized();
        if(recordCount!=0||address(revenueVerifier)!=address(0)||address(v).code.length==0||
           address(v).codehash!=hash||v.chainId()!=block.chainid||v.reviewEvidence()==0)
            revert InvalidRevenue();
        proposedVerifierBinding=keccak256(abi.encode(address(v),hash));
    }
    function bindVerifier(Verifier v,bytes32 hash) external {
        if(msg.sender!=finance)revert Unauthorized();
        if(recordCount!=0||address(revenueVerifier)!=address(0)||address(v).code.length==0||
           address(v).codehash!=hash||proposedVerifierBinding!=keccak256(abi.encode(address(v),hash))||
           v.chainId()!=block.chainid||v.reviewEvidence()==0)revert InvalidRevenue();
        revenueVerifier=v;revenueVerifierHash=hash;delete proposedVerifierBinding;
        emit RevenueVerifierBound(address(v),hash);
    }
    function reportVerified(Verifier.Proof calldata proof,uint256 costs,bytes32 supportingEvidence)
        external returns(bytes32 id)
    {
        if(msg.sender!=reporter)revert Unauthorized();
        Verifier v=revenueVerifier;
        if(address(v)==address(0)||address(v).codehash!=revenueVerifierHash)revert InvalidRevenue();
        Verifier.Revenue memory verified=v.verify(proof);
        Evidence memory e=Evidence(v.chainId(),verified.transactionHash,proof.logIndex,v.source(),
            verified.project,verified.asset,verified.gross,costs,supportingEvidence);
        economicReceipts.consume(e.sourceChain,verified.transactionHash);
        id=_report(e);
        if(id!=verified.id||verified.blockHash==0)revert InvalidRevenue();
        verifiedBlock[id]=verified.blockHash;
    }
    function report(Evidence calldata) external pure returns(bytes32) { revert Unauthorized(); }
    function _report(Evidence memory e) private returns(bytes32 id) {
        if(e.sourceChain==0||e.transactionHash==bytes32(0)||e.source==address(0)||
           e.projectId==0||e.asset==address(0)||e.gross<=e.costs||
           e.supportingEvidence==bytes32(0))revert InvalidRevenue();
        id=eventId(e.sourceChain,e.transactionHash,e.eventIndex);
        if(records[id].status!=Status.Missing)revert InvalidRevenue();
        records[id]=Record(e,Status.Pending,bytes32(0));
        ++recordCount;
        emit Reported(id,e.projectId,e.asset,e.gross-e.costs);
    }
    /// @notice Finance must independently establish finality, source, receipt and costs.
    /// Rejected evidence is permanently retired; no automatic reclassification.
    function review(bytes32 id,bool accept,bytes32 financeEvidence) external {
        if(msg.sender!=finance)revert Unauthorized();
        Record storage r=records[id];
        if(r.status!=Status.Pending||financeEvidence==bytes32(0))revert InvalidRevenue();
        if(accept&&address(revenueVerifier)!=address(0)&&
           (verifiedBlock[id]==0||address(revenueVerifier).codehash!=revenueVerifierHash))revert InvalidRevenue();
        r.financeEvidence=financeEvidence;
        r.status=accept?Status.Confirmed:Status.Rejected;
        if(accept)confirmedNet[r.evidence.projectId][r.evidence.asset]+=r.evidence.gross-r.evidence.costs;
        emit Reviewed(id,r.status,financeEvidence);
    }
    /// @dev Both independent ledger roles must authorize the exact allocator deployment.
    function proposeAllocator(address candidate,bytes32 hash) external {
        if(msg.sender!=reporter)revert Unauthorized();
        if(allocator!=address(0)||candidate.code.length==0||candidate.codehash!=hash)revert InvalidRevenue();
        proposedAllocator=candidate;proposedAllocatorHash=hash;
    }
    function bindAllocator(address candidate,bytes32 hash) external {
        if(msg.sender!=finance)revert Unauthorized();
        if(allocator!=address(0)||candidate!=proposedAllocator||hash!=proposedAllocatorHash||
           candidate.code.length==0||candidate.codehash!=hash)revert InvalidRevenue();
        allocator=candidate;allocatorHash=hash;
        delete proposedAllocator;delete proposedAllocatorHash;
        emit AllocatorBound(candidate,hash);
    }
    /// @notice Reserve an independently verified refund before allocating the affected receipt.
    function proposeRefund(bytes32 id,uint256 amount,bytes32 evidence) external {
        if(msg.sender!=reporter)revert Unauthorized();
        Record storage r=records[id];
        if(r.status!=Status.Confirmed||allocated[id]||pendingRefund[id]!=0||evidence==0||
           usedRefundEvidence[evidence]||amount==0||amount>r.evidence.gross-r.evidence.costs-refunded[id])
            revert InvalidRevenue();
        pendingRefund[id]=keccak256(abi.encode(id,amount,evidence));
    }
    function reviewRefund(bytes32 id,uint256 amount,bytes32 evidence,bool accept) external {
        if(msg.sender!=finance)revert Unauthorized();
        if(pendingRefund[id]==0||pendingRefund[id]!=keccak256(abi.encode(id,amount,evidence))||
           allocated[id]||usedRefundEvidence[evidence])revert InvalidRevenue();
        delete pendingRefund[id];
        usedRefundEvidence[evidence]=true;
        if(accept){
            Record storage r=records[id];
            refunded[id]+=amount;
            confirmedNet[r.evidence.projectId][r.evidence.asset]-=amount;
            emit RefundConfirmed(id,evidence,amount);
        }
    }
    function consumeAllocation(bytes32 id) external returns(uint256 net) {
        if(msg.sender!=allocator||msg.sender.codehash!=allocatorHash)revert Unauthorized();
        Record storage r=records[id];
        if(r.status!=Status.Confirmed||allocated[id]||pendingRefund[id]!=0)revert InvalidRevenue();
        if(address(revenueVerifier)!=address(0)&&
           (verifiedBlock[id]==0||address(revenueVerifier).codehash!=revenueVerifierHash))revert InvalidRevenue();
        net=r.evidence.gross-r.evidence.costs-refunded[id];
        if(net==0)revert InvalidRevenue();
        allocated[id]=true;
    }
    function record(bytes32 id) external view returns(Record memory){return records[id];}
}
