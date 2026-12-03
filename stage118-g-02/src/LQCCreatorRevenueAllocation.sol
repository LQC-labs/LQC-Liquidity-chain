// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LQCServiceRevenueLedger as Ledger} from "./LQCServiceRevenueLedger.sol";

/// @notice Non-custodial allocation candidate. Policy is immutable per project.
/// @dev Does not establish historical entitlement, receipt authenticity, or funding.
contract LQCCreatorRevenueAllocation {
    error InvalidAllocation();
    error Unauthorized();
    struct Policy {
        address creator;
        address spaceOperator;
        address treasury;
        bytes32 spaceCampaign;
        uint16 creatorBps;
        uint16 spaceBps;
        bytes32 evidence;
    }
    struct Allocation {uint256 creator;uint256 space;uint256 treasury;bytes32 policyHash;}
    Ledger public immutable ledger;
    bytes32 public immutable ledgerHash;
    address public immutable governance;
    address public immutable reviewer;
    mapping(uint256=>Policy) public policies;
    mapping(uint256=>bytes32) public proposed;
    mapping(bytes32=>Allocation) public allocations;
    mapping(bytes32=>bool) public consumed;
    mapping(uint256=>mapping(address=>mapping(address=>uint256))) public accrued;
    event PolicyActivated(uint256 indexed project,bytes32 indexed hash);
    event Allocated(bytes32 indexed id,uint256 indexed project,uint256 creator,uint256 space,uint256 treasury);
    constructor(Ledger l,address g,address r,bytes32 expectedHash) {
        if(address(l).code.length==0||address(l).codehash!=expectedHash||
            g==address(0)||r==address(0)||g==r||g==l.reporter()||g==l.finance()||
            r==l.reporter()||r==l.finance())revert InvalidAllocation();
        ledger=l;ledgerHash=expectedHash;governance=g;reviewer=r;
    }
    function policyHash(uint256 project,Policy calldata p) public view returns(bytes32) {
        return keccak256(abi.encode(block.chainid,address(this),address(ledger),project,p));
    }
    function propose(uint256 project,Policy calldata p) external {
        if(msg.sender!=reviewer)revert Unauthorized();
        if(project==0||policies[project].evidence!=0||p.evidence==0||p.spaceCampaign==0||
            p.creator==address(0)||p.spaceOperator==address(0)||p.treasury==address(0)||
            p.creator==p.spaceOperator||p.creator==p.treasury||p.spaceOperator==p.treasury||
            p.creatorBps==0||p.spaceBps==0||uint256(p.creatorBps)+p.spaceBps>10000)
            revert InvalidAllocation();
        proposed[project]=policyHash(project,p);
    }
    function activate(uint256 project,Policy calldata p) external {
        if(msg.sender!=governance)revert Unauthorized();
        bytes32 h=policyHash(project,p);
        if(policies[project].evidence!=0||proposed[project]!=h||h==0)revert InvalidAllocation();
        policies[project]=p;delete proposed[project];emit PolicyActivated(project,h);
    }
    /// @dev Exact floor(n*bps/10000) for bps <= 10000 without overflow.
    /// The remainder restores the fractional quotient; splitting does not lose precision.
    function share(uint256 n,uint256 bps) private pure returns(uint256) {
        uint256 quotient=n/10000;
        uint256 remainder=n%10000;
        return quotient*bps+(remainder*bps)/10000;
    }
    /// @notice Read the immutable policy and exact allocated amounts for Vault integration.
    function payoutAllocation(bytes32 id) external view returns(
        bytes32 campaign,address asset,address creator,address spaceOperator,address treasury,
        uint256 creatorAmount,uint256 spaceAmount
    ) {
        if(!consumed[id]||address(ledger).codehash!=ledgerHash||
           ledger.allocator()!=address(this)||ledger.allocatorHash()!=address(this).codehash||
           !ledger.allocated(id))revert InvalidAllocation();
        Ledger.Record memory r=ledger.record(id);
        Policy memory p=policies[r.evidence.projectId];
        Allocation memory q=allocations[id];
        if(r.status!=Ledger.Status.Confirmed||q.policyHash!=keccak256(abi.encode(
            block.chainid,address(this),address(ledger),r.evidence.projectId,p)))revert InvalidAllocation();
        return(p.spaceCampaign,r.evidence.asset,p.creator,p.spaceOperator,p.treasury,q.creator,q.space);
    }
    function allocate(bytes32 id) external {
        if(address(ledger).codehash!=ledgerHash||consumed[id])revert InvalidAllocation();
        Ledger.Record memory r=ledger.record(id);
        Policy memory p=policies[r.evidence.projectId];
        if(r.status!=Ledger.Status.Confirmed||p.evidence==0)revert InvalidAllocation();
        uint256 n=ledger.consumeAllocation(id);
        uint256 c=share(n,p.creatorBps);uint256 s=share(n,p.spaceBps);uint256 t=n-c-s;
        bytes32 h=keccak256(abi.encode(block.chainid,address(this),address(ledger),r.evidence.projectId,p));
        consumed[id]=true;allocations[id]=Allocation(c,s,t,h);
        accrued[r.evidence.projectId][r.evidence.asset][p.creator]+=c;
        accrued[r.evidence.projectId][r.evidence.asset][p.spaceOperator]+=s;
        accrued[r.evidence.projectId][r.evidence.asset][p.treasury]+=t;
        emit Allocated(id,r.evidence.projectId,c,s,t);
    }
}
