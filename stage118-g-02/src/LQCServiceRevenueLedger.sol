// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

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
    address public immutable reporter;
    address public immutable finance;
    mapping(bytes32=>Record) private records;
    mapping(uint256=>mapping(address=>uint256)) public confirmedNet;
    event Reported(bytes32 indexed id,uint256 indexed projectId,address indexed asset,uint256 net);
    event Reviewed(bytes32 indexed id,Status status,bytes32 financeEvidence);
    constructor(address reporter_,address finance_) {
        if(reporter_==address(0)||finance_==address(0)||reporter_==finance_)revert Unauthorized();
        reporter=reporter_;finance=finance_;
    }
    /// @dev Source chain + transaction + canonical event index identify the economic event.
    /// Deliberately excludes mutable attribution, amount and documentation.
    function eventId(uint256 chain,bytes32 txHash,uint256 index) public pure returns(bytes32) {
        return keccak256(abi.encode(chain,txHash,index));
    }
    function report(Evidence calldata e) external returns(bytes32 id) {
        if(msg.sender!=reporter)revert Unauthorized();
        if(e.sourceChain==0||e.transactionHash==bytes32(0)||e.source==address(0)||
           e.projectId==0||e.asset==address(0)||e.gross<=e.costs||
           e.supportingEvidence==bytes32(0))revert InvalidRevenue();
        id=eventId(e.sourceChain,e.transactionHash,e.eventIndex);
        if(records[id].status!=Status.Missing)revert InvalidRevenue();
        records[id]=Record(e,Status.Pending,bytes32(0));
        emit Reported(id,e.projectId,e.asset,e.gross-e.costs);
    }
    /// @notice Finance must independently establish finality, source, receipt and costs.
    /// Rejected evidence is permanently retired; no automatic reclassification.
    function review(bytes32 id,bool accept,bytes32 financeEvidence) external {
        if(msg.sender!=finance)revert Unauthorized();
        Record storage r=records[id];
        if(r.status!=Status.Pending||financeEvidence==bytes32(0))revert InvalidRevenue();
        r.financeEvidence=financeEvidence;
        r.status=accept?Status.Confirmed:Status.Rejected;
        if(accept)confirmedNet[r.evidence.projectId][r.evidence.asset]+=r.evidence.gross-r.evidence.costs;
        emit Reviewed(id,r.status,financeEvidence);
    }
    function record(bytes32 id) external view returns(Record memory){return records[id];}
}
