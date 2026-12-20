// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SharedStateTrie as Trie} from "./SharedStateTrie.sol";
import {LQCReceiptInclusion as R} from "./LQCReceiptInclusion.sol";
import {BscFinalityBoundary} from "./BscFinalityBoundary.sol";
import {FencedRelayPolicy,IExistingSpotRisk} from "./FencedRelayPolicy.sol";

interface IRewardVault {
    struct Payout {bytes32 id;address asset;address recipient;uint256 amount;uint256 nonce;uint64 deadline;}
    function treasury() external view returns(address);
    function approver() external view returns(address);
    function payoutExecutor() external view returns(address);
    function available(bytes32) external view returns(uint256);
    function accounted(address) external view returns(uint256);
    function book(bytes32,uint8,address) external view returns(bytes32);
    function confirm(bytes32,bytes32,uint8,address,address,uint256) external returns(bytes32);
    function approvePayout(Payout calldata) external;
    function revokePayout(bytes32) external;
    function payoutDigest(Payout calldata) external view returns(bytes32);
    function executeApprovedPayout(Payout calldata,bytes calldata) external;
}
interface ISpacesLedger {
    function accounting() external view returns(address);
    function members(address) external view returns(uint8 space,uint8 status);
    function vault() external view returns(address);
    function campaign(uint8) external view returns(bytes32);
    function nextCutoff(uint256) external pure returns(uint256);
    function source(uint8,uint256,address,address) external view returns(bytes32);
    function credits(bytes32) external view returns(uint256,bool);
    function books(bytes32) external view returns(uint256,uint256);
    function recordRevenue(address,uint256,address,uint256,bytes32) external;
    function reconcilePayment(uint8,uint256,address,address,bytes32) external;
}
interface IFinanceVote {
    function approvals(address,bytes32) external view returns(address,bytes32,uint256,uint256);
    function owner() external view returns(address);
    function publicKeyHash() external view returns(bytes32);
    function epoch() external view returns(uint256);
}
interface ICreatorBalance {function balanceOf(address) external view returns(uint256);}
interface IPayoutTransport {
    function relay() external view returns(address);
    function relayHash() external view returns(bytes32);
}

/// @notice Reuse the existing net-revenue split and vault custody. Confirmation
/// requires an independently finalized state proof of the actual closed credit.
contract CreatorFinanceGate is BscFinalityBoundary {
    uint8 public constant SPACE=1;
    uint8 public constant NET_REVENUE=2;
    // Compile-time asserted against the original Space storage layout.
    uint256 private constant BOOK_SLOT=19;
    uint256 private constant CREDIT_SLOT=20;

    struct Evidence {uint256 height;bytes header;bytes dictionary;bytes paths;}
    struct Grant {bytes32 source;uint256 cutoff;address recipient;uint256 amount;bytes32 blockHash;}
    address public immutable governance;
    address public immutable accountant;
    address public immutable financeOwner;
    address public immutable treasury;
    IRewardVault public vault;
    ISpacesLedger public spaces;
    IFinanceVote public financeAccount;
    address public executor;
    address public asset;
    bytes32 public vaultHash;
    bytes32 public spacesHash;
    bytes32 public assetHash;
    bytes32 public financeHash;
    bytes32 public executorHash;
    uint256 public pending;
    mapping(bytes32=>Grant) public grants;
    mapping(bytes32=>bytes32) public financeApproval;
    uint256 private unlocked=1;

    error InvalidFinance();
    event RevenueBacked(bytes32 indexed evidence,uint256 indexed cutoff,uint256 net,uint256 pendingAmount);
    event FinalizedGrant(bytes32 indexed reward,bytes32 indexed credit,bytes32 indexed blockHash,uint256 amount);
    event FinanceBound(bytes32 indexed reward,bytes32 indexed approval);
    event FinanceRevoked(bytes32 indexed reward,bytes32 indexed approval);

    constructor(address accountant_,address finance_,address treasury_,address verifier_,bytes32 verifierHash)
        BscFinalityBoundary(verifier_,verifierHash,97)
    {
        if(accountant_==address(0)||finance_==address(0)||treasury_==address(0)||
            accountant_==finance_||accountant_==treasury_||finance_==treasury_||
            msg.sender==accountant_||msg.sender==finance_||msg.sender==treasury_)revert InvalidFinance();
        governance=msg.sender;accountant=accountant_;financeOwner=finance_;treasury=treasury_;
    }
    modifier guarded(){if(unlocked!=1)revert InvalidFinance();unlocked=2;_;unlocked=1;}

    function bind(IRewardVault vault_,ISpacesLedger spaces_,address asset_,IFinanceVote finance_,address executor_) external guarded {
        if(msg.sender!=governance||address(vault)!=address(0)||address(vault_).code.length==0||
            address(spaces_).code.length==0||asset_.code.length==0||address(finance_).code.length==0||
            executor_.code.length==0||vault_.approver()!=address(this)||vault_.treasury()!=treasury||
            vault_.payoutExecutor()!=executor_||spaces_.accounting()!=address(this)||spaces_.vault()!=address(vault_)||
            finance_.owner()!=financeOwner)revert InvalidFinance();
        vault=vault_;spaces=spaces_;asset=asset_;financeAccount=finance_;executor=executor_;
        vaultHash=address(vault_).codehash;spacesHash=address(spaces_).codehash;assetHash=asset_.codehash;
        financeHash=address(finance_).codehash;executorHash=executor_.codehash;
    }

    function _pins() private view {
        if(address(vault)==address(0)||address(vault).codehash!=vaultHash||address(spaces).codehash!=spacesHash||
            asset.codehash!=assetHash||address(financeAccount).codehash!=financeHash||executor.codehash!=executorHash)
            revert InvalidFinance();
    }
    function _backing() private view {
        if(ICreatorBalance(asset).balanceOf(address(vault))<vault.accounted(asset)||
            vault.available(vault.book(spaces.campaign(SPACE),NET_REVENUE,asset))<pending)revert InvalidFinance();
    }

    // Accounting attests net revenue; the exact funded token obligation must
    // already be present in the existing vault. Unfunded revenue cannot create a payable credit.
    function recordRevenue(address creator,uint256 round,uint256 amount,bytes32 evidence) external guarded {
        _pins();
        (uint8 space,uint8 status)=spaces.members(creator);
        if(msg.sender!=accountant||amount==0||evidence==bytes32(0)||space!=SPACE||status!=2)revert InvalidFinance();
        pending+=amount;
        _backing();
        uint256 cutoff=spaces.nextCutoff(block.timestamp);
        spaces.recordRevenue(creator,round,asset,amount,evidence);
        emit RevenueBacked(evidence,cutoff,amount,pending);
    }

    function confirm(uint256 cutoff,address recipient,Evidence calldata e) external guarded returns(bytes32 id){
        _pins();_backing();
        if(msg.sender!=financeOwner||cutoff>block.timestamp||recipient==address(0))revert InvalidFinance();
        bytes32 source=spaces.source(SPACE,cutoff,asset,recipient);
        (uint256 amount,bool paid)=spaces.credits(source);
        if(amount==0||paid||amount>pending)revert InvalidFinance();
        bytes32 bookKey=keccak256(abi.encode(SPACE,cutoff,asset));
        (uint256 revenue,uint256 managerShare)=spaces.books(bookKey);
        bytes32 blockHash=_verify(e,source,bookKey,amount,revenue,managerShare,cutoff);
        pending-=amount;
        id=vault.confirm(source,spaces.campaign(SPACE),NET_REVENUE,asset,recipient,amount);
        grants[id]=Grant(source,cutoff,recipient,amount,blockHash);
        _backing();
        emit FinalizedGrant(id,source,blockHash,amount);
    }

    function _verify(Evidence calldata e,bytes32 source,bytes32 bookKey,uint256 amount,uint256 revenue,uint256 share,uint256 cutoff)
        private view returns(bytes32 hash)
    {
        if(e.header.length>8192||e.dictionary.length>16384||e.paths.length>300||share>revenue||amount>revenue)revert InvalidFinance();
        hash=keccak256(e.header);
        _requireConsensusFinality(e.height,hash);
        bytes memory header=e.header;
        R.Item memory list=R._root(header,0);
        (R.Item memory h,,)=R._field(header,list,8);
        (R.Item memory t,,)=R._field(header,list,11);
        (R.Item memory root,,)=R._field(header,list,3);
        if(h.end-h.start>8||t.end-t.start>8||R._word(header,h,h.end-h.start)!=bytes32(e.height)||
            uint256(R._word(header,t,t.end-t.start))<cutoff)revert InvalidFinance();
        Trie.Table memory table=Trie.load(e.dictionary);
        (bytes32 storageRoot,bytes32 codeHash)=Trie.account(table,e.dictionary,e.paths,R._word(header,root,32),address(spaces));
        uint256 creditSlot=uint256(keccak256(abi.encode(source,CREDIT_SLOT)));
        uint256 bookSlot=uint256(keccak256(abi.encode(bookKey,BOOK_SLOT)));
        if(codeHash!=spacesHash||
            Trie.storageWord(table,e.dictionary,e.paths,storageRoot,creditSlot)!=amount||
            Trie.storageWord(table,e.dictionary,e.paths,storageRoot,bookSlot)!=revenue||
            Trie.storageWord(table,e.dictionary,e.paths,storageRoot,bookSlot+1)!=share)revert InvalidFinance();
        Trie.end(table,e.paths);
    }

    function operation(IRewardVault.Payout calldata p) public view returns(bytes32){
        Grant memory g=grants[p.id];
        if(g.blockHash==0||g.recipient!=p.recipient||g.amount!=p.amount||p.asset!=asset)revert InvalidFinance();
        FencedRelayPolicy transport=FencedRelayPolicy(IPayoutTransport(executor).relay());
        if(address(transport).code.length==0||address(transport).codehash!=IPayoutTransport(executor).relayHash()||
            transport.frozen()||transport.risk().swapsPaused()||p.deadline>transport.leaseEnd())revert InvalidFinance();
        return keccak256(abi.encode(block.chainid,address(this),vault.payoutDigest(p),g.blockHash,address(transport),
            transport.epoch(),transport.policyVersion(),transport.risk().recoveryEpoch()));
    }
    function _vote(bytes32 op,uint64 deadline) private view {
        (address owner,bytes32 key,uint256 epoch,uint256 validUntil)=financeAccount.approvals(address(this),op);
        if(owner!=financeOwner||owner!=financeAccount.owner()||key==0||key!=financeAccount.publicKeyHash()||
            epoch!=financeAccount.epoch()||validUntil<deadline||validUntil<block.timestamp)revert InvalidFinance();
    }
    function approve(IRewardVault.Payout calldata p) external guarded {
        _pins();
        if(msg.sender!=financeOwner)revert InvalidFinance();
        bytes32 op=operation(p);_vote(op,p.deadline);
        vault.approvePayout(p);financeApproval[p.id]=op;
        emit FinanceBound(p.id,op);
    }
    function revoke(bytes32 id) external guarded {
        _pins();
        bytes32 approved=financeApproval[id];
        if(msg.sender!=financeOwner||approved==0)revert InvalidFinance();
        vault.revokePayout(id);
        delete financeApproval[id];
        emit FinanceRevoked(id,approved);
    }
    function checkPayout(IRewardVault.Payout calldata p) external view returns(uint256 cutoff) {
        _pins();_backing();
        if(msg.sender!=executor)revert InvalidFinance();
        bytes32 op=operation(p);_vote(op,p.deadline);
        if(financeApproval[p.id]!=op)revert InvalidFinance();
        return grants[p.id].cutoff;
    }
}

/// @notice Separate role principal; only the pinned current fenced relay may
/// execute the original recipient-authorized vault payout.
contract FinalizedPayoutExecutor {
    address public immutable governance;
    address public immutable operator;
    address public immutable incident;
    CreatorFinanceGate public immutable gate;
    IRewardVault public immutable vault;
    IExistingSpotRisk public immutable risk;
    bytes32 public immutable riskHash;
    address public relay;
    bytes32 public relayHash;
    uint256 private unlocked=1;
    error InvalidExecution();

    constructor(CreatorFinanceGate gate_,IRewardVault vault_,IExistingSpotRisk risk_,address operator_,address incident_){
        if(address(gate_).code.length==0||address(vault_).code.length==0||address(risk_).code.length==0||
            operator_==address(0)||incident_==address(0)||operator_==incident_||operator_==msg.sender||incident_==msg.sender)
            revert InvalidExecution();
        governance=msg.sender;gate=gate_;vault=vault_;risk=risk_;riskHash=address(risk_).codehash;operator=operator_;incident=incident_;
    }
    function bindRelay(FencedRelayPolicy candidate,bytes32 hash) external {
        if(msg.sender!=governance||relay!=address(0)||address(candidate).code.length==0||address(candidate).codehash!=hash||
            candidate.target()!=address(this)||candidate.selector()!=this.executePayout.selector||candidate.policy()!=governance||
            candidate.relayer()!=operator||candidate.incidentAuthority()!=incident||address(candidate.risk())!=address(risk)||
            candidate.riskRuntimeHash()!=riskHash)revert InvalidExecution();
        relay=address(candidate);relayHash=hash;
    }
    function executePayout(IRewardVault.Payout calldata p,bytes calldata signature) external {
        if(msg.sender!=relay||msg.sender.codehash!=relayHash||unlocked!=1)revert InvalidExecution();
        unlocked=2;
        uint256 cutoff=gate.checkPayout(p);
        vault.executeApprovedPayout(p,signature);
        gate.spaces().reconcilePayment(gate.SPACE(),cutoff,p.asset,p.recipient,p.id);
        unlocked=1;
    }
}
