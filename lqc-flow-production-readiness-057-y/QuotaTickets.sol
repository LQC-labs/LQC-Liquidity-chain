// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {CommonGaslessQuota} from "./CommonGaslessQuota.sol";
import {HybridReceiptProof} from "./HybridReceiptProof.sol";
import {SourceApprovalProof} from "./SourceApprovalProof.sol";
import {LQCReceiptInclusion as R} from "./LQCReceiptInclusion.sol";
import {IBscConsensusFinality} from "./BscFinalityBoundary.sol";

interface IQuotaIdentity {
    function owner() external view returns(address);
    function publicKeyHash() external view returns(bytes32);
    function epoch() external view returns(uint256);
    function nonce() external view returns(uint256);
    function verifier() external view returns(address);
    function verifierRuntimeHash() external view returns(bytes32);
}
interface IQuotaCheckpoint {function checkpoint() external view returns(bytes32);}
interface IQuotaVerifier {
    function verify(bytes calldata key,bytes calldata message,bytes calldata signature) external view returns(bool);
}

/// The 97-chain allocation authority uses the X walletUsage counter for
/// both local sponsorships and remote ticket allocations. Cost ledgers remain
/// chain specific. No reservation-count decrement exists.
contract CanonicalQuota is CommonGaslessQuota {
    address public ticketIssuer;
    bytes32 public ticketIssuerHash;
    mapping(bytes32=>bool) public allocated;
    constructor(address governance_,uint256 cap,uint256 budget)
        CommonGaslessQuota(governance_,97,cap,budget) {}
    function bindIssuer(address issuer,bytes32 hash) external {
        if(msg.sender!=governance||activated||ticketIssuer!=address(0)||issuer.code.length==0||issuer.codehash!=hash)
            revert Unauthorized();
        ticketIssuer=issuer;ticketIssuerHash=hash;
    }
    function allocateRemote(address user,bytes32 id,uint64 day) external {
        if(!activated||block.chainid!=97||msg.sender!=ticketIssuer||msg.sender.codehash!=ticketIssuerHash||
            day!=block.timestamp/1 days||allocated[id]||id==bytes32(0)||user==address(0))revert Unauthorized();
        Usage storage w=walletUsage[user];
        uint32 count=w.day==day?w.count:0;
        if(count>=WALLET_LIMIT)revert WalletDailyQuotaExceeded();
        if(w.day!=day)w.reserved=0;
        w.day=day;w.count=count+1;allocated[id]=true;
    }
}

library QuotaTicket {
    bytes32 internal constant DOMAIN=keccak256("LQC Gasless cross-chain quota ticket v1");
    bytes32 internal constant RESERVED=keccak256("TicketReserved(bytes32,bytes32,address,bytes)");
    bytes32 internal constant CONSUMED=keccak256("TicketConsumed(bytes32,bytes32,address,bytes32)");
    struct Terms {
        address wallet;
        address identity;
        uint256 identityEpoch;
        address remoteAccount;
        bytes32 remoteAccountHash;
        address remoteRelay;
        address remotePolicy;
        bytes32 budgetDigest;
        uint256 remoteNonce;
        uint256 remoteKeyEpoch;
        uint256 reserveNonce;
        uint64 day;
        uint64 expires;
        uint256 maxCost;
    }
    function routeScope(bytes32 canonical,bytes32 remote,address issuer,address gate) internal pure returns(bytes32){
        return keccak256(abi.encode(DOMAIN,uint256(97),canonical,uint256(31337),remote,issuer,gate));
    }
    function id(bytes32 scope,Terms calldata order) internal pure returns(bytes32){
        return keccak256(abi.encode(DOMAIN,scope,order));
    }
    function topic(address wallet) internal pure returns(bytes32){return bytes32(uint256(uint160(wallet)));}
    function topics(bytes32 eventSig,bytes32 ticket,bytes32 scope,address wallet) internal pure returns(bytes32[] memory out){
        out=new bytes32[](4);out[0]=eventSig;out[1]=ticket;out[2]=scope;out[3]=topic(wallet);
    }
}

/// Dedicated reservation authorization, separate from financial authorization.
/// The existing QShield account's current identity and dual verifier are required.
contract QuotaTicketIssuer {
    CanonicalQuota public immutable quota;
    bytes32 public immutable quotaHash;
    address public immutable governance;
    bytes32 public scope;
    address public remoteRelay;
    address public remotePolicy;
    HybridReceiptProof public consumptionProof;
    bytes32 public consumptionProofHash;
    mapping(address=>bytes32) public identityHash;
    mapping(address=>uint256) public nextNonce;
    mapping(bytes32=>bool) public issued;
    mapping(bytes32=>bool) public observedConsumed;
    error InvalidTicket();
    event TicketReserved(bytes32 indexed ticket,bytes32 indexed scope,address indexed wallet,bytes terms);
    event ConsumptionObserved(bytes32 indexed ticket);
    constructor(CanonicalQuota q,address admin){
        if(address(q).code.length==0||block.chainid!=97||admin==address(0))revert InvalidTicket();
        quota=q;quotaHash=address(q).codehash;governance=admin;
    }
    function bindIdentity(address identity,bytes32 hash) external {
        if(msg.sender!=governance||identityHash[identity]!=0||identity.code.length==0||
            identity.codehash!=hash||quota.activated())revert InvalidTicket();
        identityHash[identity]=hash;
    }
    function bindRemote(bytes32 canonicalCheckpoint,bytes32 remoteCheckpoint,address gate,address relay,address policy,HybridReceiptProof proof) external {
        if(msg.sender!=governance||scope!=0||quota.activated()||canonicalCheckpoint==0||remoteCheckpoint==0||gate==address(0)||relay==address(0)||policy==address(0)||
            address(proof).code.length==0||proof.remoteChain()!=31337||proof.emitter()!=gate||
            IQuotaCheckpoint(proof.verifier()).checkpoint()!=remoteCheckpoint)revert InvalidTicket();
        scope=QuotaTicket.routeScope(canonicalCheckpoint,remoteCheckpoint,address(this),gate);remoteRelay=relay;remotePolicy=policy;consumptionProof=proof;consumptionProofHash=address(proof).codehash;
    }
    function ticketId(QuotaTicket.Terms calldata t) public view returns(bytes32){return QuotaTicket.id(scope,t);}
    function digest(QuotaTicket.Terms calldata t) public view returns(bytes32){
        return keccak256(abi.encodePacked(hex"1901",
            keccak256(abi.encode(keccak256("LQC quota reservation domain"),block.chainid,address(this),address(quota),scope)),
            ticketId(t)));
    }
    function reserve(QuotaTicket.Terms calldata t,bytes calldata sig,bytes calldata pk,bytes calldata pq) external {
        if(scope==0||address(quota).codehash!=quotaHash||t.day!=block.timestamp/1 days||
            t.expires<=block.timestamp||uint256(t.expires)>=(uint256(t.day)+1)*1 days||
            t.remoteAccount==address(0)||t.remoteAccountHash==0||t.remoteRelay!=remoteRelay||t.remotePolicy!=remotePolicy||
            t.budgetDigest==0||t.remoteKeyEpoch==0||t.maxCost==0||t.maxCost>quota.maxCost()||
            t.reserveNonce!=nextNonce[t.wallet]||identityHash[t.identity]==0||t.identity.codehash!=identityHash[t.identity])
            revert InvalidTicket();
        IQuotaIdentity a=IQuotaIdentity(t.identity);
        if(a.owner()!=t.wallet||a.epoch()!=t.identityEpoch||a.publicKeyHash()!=keccak256(pk)||
            pk.length!=1952||pq.length!=3309||sig.length!=65||a.verifier().codehash!=a.verifierRuntimeHash())revert InvalidTicket();
        bytes32 r;bytes32 s;uint8 v;
        assembly ("memory-safe"){r:=calldataload(sig.offset) s:=calldataload(add(sig.offset,32)) v:=byte(0,calldataload(add(sig.offset,64)))}
        bytes32 d=digest(t);
        if(uint256(s)>0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0||(v!=27&&v!=28)||
            ecrecover(d,v,r,s)!=t.wallet||
            !IQuotaVerifier(a.verifier()).verify{gas:11_000_000}(pk,abi.encodePacked(d),pq))revert InvalidTicket();
        bytes32 id=ticketId(t);
        quota.allocateRemote(t.wallet,id,t.day);nextNonce[t.wallet]++;issued[id]=true;
        emit TicketReserved(id,scope,t.wallet,abi.encode(t));
    }
    function observeConsumption(QuotaTicket.Terms calldata t,SourceApprovalProof.Evidence calldata e) external {
        bytes32 id=ticketId(t);
        if(!issued[id]||observedConsumed[id]||address(consumptionProof).codehash!=consumptionProofHash||
            e.header.length>8192||e.receipt.length>16384||e.nodes.length>32)revert InvalidTicket();
        consumptionProof.verify(QuotaTicket.topics(QuotaTicket.CONSUMED,id,scope,t.wallet),abi.encode(t.budgetDigest),e);
        observedConsumed[id]=true;emit ConsumptionObserved(id);
    }
}

/// Receipt proof and one-use authorization gate on 31337. No financial assets
/// are held here; the eventual source relay must consume within its atomic
/// sponsored execution. Stored tickets are rechecked against current finality.
contract RemoteQuotaTickets {
    struct Ticket {bytes32 blockHash;uint256 height;bool consumed;}
    bytes32 public immutable scope;
    HybridReceiptProof public immutable proof;
    bytes32 public immutable proofHash;
    address public immutable governance;
    address public consumer;
    bytes32 public consumerHash;
    address public remoteRelay;
    bytes32 public relayHash;
    address public remotePolicy;
    bytes32 public policyHash;
    mapping(bytes32=>Ticket) public tickets;
    mapping(bytes32=>bytes32) public byBudget;
    mapping(address=>mapping(uint256=>bool)) public usedAccountNonce;
    error TicketHold();
    event TicketConsumed(bytes32 indexed ticket,bytes32 indexed scope,address indexed wallet,bytes32 budgetDigest);
    constructor(bytes32 canonicalCheckpoint,bytes32 remoteCheckpoint,HybridReceiptProof proof_,address admin){
        if(block.chainid!=31337||canonicalCheckpoint==0||remoteCheckpoint==0||address(proof_).code.length==0||
            proof_.remoteChain()!=97||admin==address(0)||IQuotaCheckpoint(proof_.verifier()).checkpoint()!=canonicalCheckpoint)revert TicketHold();
        scope=QuotaTicket.routeScope(canonicalCheckpoint,remoteCheckpoint,proof_.emitter(),address(this));
        proof=proof_;proofHash=address(proof_).codehash;governance=admin;
    }
    function bindConsumer(address account,bytes32 hash,address relay,bytes32 relayHash_,address policy,bytes32 policyHash_) external {
        if(msg.sender!=governance||consumer!=address(0)||account.code.length==0||account.codehash!=hash||
            relay.code.length==0||relay.codehash!=relayHash_||policy.code.length==0||policy.codehash!=policyHash_)revert TicketHold();
        consumer=account;consumerHash=hash;remoteRelay=relay;relayHash=relayHash_;remotePolicy=policy;policyHash=policyHash_;
    }
    function _clock(QuotaTicket.Terms calldata t) private view {
        if(block.chainid!=31337||t.day!=block.timestamp/1 days||t.expires<=block.timestamp||
            uint256(t.expires)>=(uint256(t.day)+1)*1 days||t.wallet==address(0)||t.remoteAccount==address(0)||
            t.remoteRelay!=remoteRelay||t.remotePolicy!=remotePolicy||remoteRelay.codehash!=relayHash||remotePolicy.codehash!=policyHash||
            t.remoteAccountHash==0||t.remoteAccount.codehash!=t.remoteAccountHash||t.budgetDigest==0||t.remoteKeyEpoch==0||
            t.maxCost==0||address(proof).codehash!=proofHash)revert TicketHold();
    }
    function importTicket(QuotaTicket.Terms calldata t,SourceApprovalProof.Evidence calldata e) external {
        _clock(t);
        bytes32 id=QuotaTicket.id(scope,t);
        if(tickets[id].blockHash!=0||byBudget[t.budgetDigest]!=0||e.header.length>8192||e.receipt.length>16384||
            e.nodes.length>32)revert TicketHold();
        bytes memory header=e.header;
        (R.Item memory time,,)=R._field(header,R._root(header,0),11);
        uint256 timestamp=uint256(R._word(header,time,time.end-time.start));
        if(timestamp/1 days!=t.day||timestamp>block.timestamp||timestamp>=t.expires)revert TicketHold();
        proof.verify(QuotaTicket.topics(QuotaTicket.RESERVED,id,scope,t.wallet),abi.encode(abi.encode(t)),e);
        tickets[id]=Ticket(keccak256(e.header),e.height,false);byBudget[t.budgetDigest]=id;
    }
    function consume(QuotaTicket.Terms calldata t,address wallet,address relay,address policy,address account,
        bytes32 budget,uint256 nonce,uint256 epoch,uint256 cost) external {
        _clock(t);
        bytes32 id=QuotaTicket.id(scope,t);
        Ticket storage ticket=tickets[id];
        address verifier=proof.verifier();
        if(msg.sender!=consumer||msg.sender.codehash!=consumerHash||ticket.blockHash==0||ticket.consumed||
            byBudget[budget]!=id||wallet!=t.wallet||relay!=t.remoteRelay||policy!=t.remotePolicy||
            account!=t.remoteAccount||budget!=t.budgetDigest||nonce!=t.remoteNonce||epoch!=t.remoteKeyEpoch||cost!=t.maxCost||
            usedAccountNonce[account][nonce]||IQuotaIdentity(account).owner()!=wallet||IQuotaIdentity(account).nonce()!=nonce||IQuotaIdentity(account).epoch()!=epoch||
            verifier.codehash!=proof.verifierHash()||
            !IBscConsensusFinality(verifier).isFinalized(97,ticket.height,ticket.blockHash))revert TicketHold();
        ticket.consumed=true;usedAccountNonce[account][nonce]=true;
        emit TicketConsumed(id,scope,t.wallet,t.budgetDigest);
    }
}
