// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {RwaPreparedAdmission} from "./RwaPreparedAdmission.sol";
import {RwaFinalityGate} from "./RwaFinalityGate.sol";
import {RwaIntentIdentity as I} from "./RwaIntentIdentity.sol";
import {RwaCapitalEscrow} from "./RwaCapitalEscrow.sol";
import {HybridReceiptProof} from "./HybridReceiptProof.sol";
import {SourceApprovalProof} from "./SourceApprovalProof.sol";

interface ITestToken {
    function balanceOf(address) external view returns(uint256);
    function transfer(address,uint256) external returns(bool);
    function transferFrom(address,address,uint256) external returns(bool);
}
interface IAccountState {
    function owner() external view returns(address);
    function epoch() external view returns(uint256);
    function nonce() external view returns(uint256);
}

interface IIntentHubBoundary {
    function solver() external view returns(address);
    function executionBinding() external view returns(address);
    function escrow() external view returns(address);
    function paused() external view returns(bool);
}
interface ILegacyIntentEscrow {
    function intentRecord(bytes32 id) external view returns(address sender,uint256 nonce,uint256 deadline,uint8 status);
}
interface IAdmissionFinality {function isFinalized(uint256,uint256,bytes32) external view returns(bool);}

/// The venue accepts only isolated test assets and exact mock quote commitments.
/// No provider operation, issuance, external settlement or production activation exists here.
contract RwaExecution {
    struct Order {
        address account;
        address wallet;
        uint256 chainId;
        address execution;
        bytes32 providerId;
        bytes32 productId;
        address stock;
        address payment;
        uint8 side;
        bytes32 intentId;
        uint256 totalQuantity;
        uint256 quantity;
        uint256 paymentAmount;
        uint256 maxCost;
        uint256 minReceive;
        bytes32 quoteId;
        bytes32 quoteDigest;
        bytes32 eligibility;
        bytes32 providerEvidence;
        bytes32 priceEvidence;
        bytes32 riskDigest;
        uint256 policyVersion;
        uint256 corporateVersion;
        uint256 epoch;
        uint256 nonce;
        uint256 deadline;
        uint256 observedAt;
    }
    struct Intent {bytes32 terms; uint256 filled; bool cancelled;}
    struct Progress {uint256 total;uint256 sequence;uint256 payment;bool completed;}
    struct Admission {bytes32 digest;uint256 height;bytes32 blockHash;}
    mapping(bytes32=>Progress) public progress;
    mapping(bytes32=>I.Registration) private registrations;
    mapping(uint256=>bytes32) public registeredNonce;
    event OrderRegistered(bytes32 indexed intent,address indexed account,bytes32 indexed provider,bytes32 registrationHash);
    event TerminalAccounting(bytes32 indexed intent,bytes32 registrationHash,bytes32 providerId,uint256 policyVersion,
        uint256 sequence,uint256 filled,uint256 spent,uint256 payment,bool completed);
    mapping(bytes32=>Admission) public admissions;
    HybridReceiptProof public admissionProof;
    bytes32 public admissionProofHash;
    IIntentHubBoundary public hub;
    bytes32 public hubHash;
    address public hubBinding;
    bytes32 public hubBindingHash;
    address public legacyEscrow;
    bytes32 public legacyEscrowHash;
    RwaCapitalEscrow public immutable escrow;
    HybridReceiptProof public cancellationProof;
    bytes32 public cancellationProofHash;
    mapping(bytes32=>bool) public refunded;
    uint256 private locked=1;
    modifier atomic() { if(locked!=1)revert InvalidOrder(); locked=2; _; locked=1; }
    address public immutable authority;
    ITestToken public immutable stock;
    ITestToken public immutable payment;
    bytes32 public immutable stockHash;
    bytes32 public immutable paymentHash;
    bytes32 public immutable providerId;
    bytes32 public immutable productId;
    address public account;
    bytes32 public accountHash;
    uint64 private policyCounter=1;
    RwaFinalityGate public immutable security;
    function policyVersion() public view returns(uint256){return policyCounter+((security.generation()-1)<<64);}
    uint256 public corporateVersion=0;
    bool public enabled=true;
    mapping(bytes32=>bytes32) public quotes;
    mapping(bytes32=>bool) public consumed;
    mapping(bytes32=>Intent) public intents;
    RwaPreparedAdmission public preparedAdmission;
    bytes32 public preparedAdmissionHash;
    error InvalidOrder();
    event PreparationConsumed(bytes32 indexed id,bytes32 indexed intent,bytes32 orderDigest);
    event Filled(bytes32 indexed intent,bytes32 indexed quote,uint256 quantity,uint256 paymentAmount,uint8 side);
    event Cancelled(bytes32 indexed intent,uint256 filled);
    event Refunded(bytes32 indexed intent,uint256 filled,uint256 amount);
    event CapitalReserved(bytes32 indexed intent,uint256 amount);
    event Completed(bytes32 indexed intent,uint256 filled);
    event FillAccounting(bytes32 indexed intent,bytes32 indexed quote,bytes32 orderDigest,uint256 sequence,uint256 cumulativeQuantity,uint256 cumulativeSpent,uint256 cumulativePayment);
    constructor(address authority_,ITestToken stock_,ITestToken payment_,bytes32 provider_,bytes32 product_,RwaFinalityGate gate_) {
        if(stock_.balanceOf(address(this))!=0||address(stock_)==address(payment_)||address(payment_).code.length==0||authority_==address(0)) revert InvalidOrder();
        security=gate_;authority=authority_;stock=stock_;payment=payment_;stockHash=address(stock_).codehash;paymentHash=address(payment_).codehash;
        providerId=provider_;productId=product_;escrow=new RwaCapitalEscrow();
    }
    function bindIntentBoundary(IIntentHubBoundary hub_,address binding,HybridReceiptProof candidate) external {
        if(msg.sender!=authority||address(hub)!=address(0)||address(hub_).code.length==0||
            binding.code.length==0||hub_.solver()!=binding||hub_.executionBinding()!=binding||
            hub_.escrow().code.length==0||address(candidate).code.length==0||
            candidate.remoteChain()==block.chainid||candidate.emitter()==address(0)||
            candidate.verifier()==address(0))revert InvalidOrder();
        hub=hub_;hubHash=address(hub_).codehash;hubBinding=binding;hubBindingHash=binding.codehash;
        legacyEscrow=hub_.escrow();legacyEscrowHash=legacyEscrow.codehash;
        admissionProof=candidate;admissionProofHash=address(candidate).codehash;
    }
    function _requireHub(bytes32 id) private view {
        security.requireLive();
        if(address(hub).codehash!=hubHash||hubBinding.codehash!=hubBindingHash||
            legacyEscrow.codehash!=legacyEscrowHash||hub.paused()||hub.solver()!=hubBinding||
            hub.executionBinding()!=hubBinding||hub.escrow()!=legacyEscrow)revert InvalidOrder();
        (,,,uint8 status)=ILegacyIntentEscrow(legacyEscrow).intentRecord(id);
        if(status!=0)revert InvalidOrder();
    }
    function registration(bytes32 id) external view returns(I.Registration memory){return registrations[id];}
    function registrationId(I.Registration calldata r) external pure returns(bytes32){return I.id(r);}
    function previewRegistration(I.Registration calldata r) external view {_validateRegistration(r,false);}
    function _validateRegistration(I.Registration calldata r,bool executing) private view {
        bytes32 id=I.id(r);
        _requireHub(id);
        if(!enabled||account==address(0)||account.codehash!=accountHash||r.account!=account||
            r.wallet!=IAccountState(account).owner()||r.chainId!=block.chainid||r.venue!=address(this)||
            r.providerId!=providerId||r.productId!=productId||r.stock!=address(stock)||r.payment!=address(payment)||
            r.stock.codehash!=stockHash||r.payment.codehash!=paymentHash||r.side>1||r.total==0||r.capitalCap==0||r.exposureCap==0||
            (r.side==0&&r.capitalCap!=r.exposureCap)||(r.side==1&&r.capitalCap!=r.total)||
            r.nonce+(executing?1:0)!=IAccountState(account).nonce()||r.epoch!=IAccountState(account).epoch()||
            r.policyVersion!=policyVersion()||r.corporateVersion!=corporateVersion||r.deadline<block.timestamp||
            r.deadline>block.timestamp+120||registrations[id].account!=address(0)||registeredNonce[r.nonce]!=0)
            revert InvalidOrder();
    }
    function registerIntent(I.Registration calldata r) external atomic {
        if(msg.sender!=account)revert InvalidOrder();
        _validateRegistration(r,true);
        bytes32 id=I.id(r);
        registrations[id]=r;registeredNonce[r.nonce]=id;
        emit OrderRegistered(id,account,providerId,keccak256(abi.encode(r)));
    }
    function terminal(bytes32 id) public view returns(I.Terminal memory t){
        I.Registration memory r=registrations[id];Intent memory i=intents[id];Progress memory p=progress[id];
        if(r.account==address(0)||(!i.cancelled&&!p.completed))revert InvalidOrder();
        (,,,uint256 spent,)=escrow.capital(id);
        t=I.Terminal(keccak256(abi.encode(r)),r.providerId,r.policyVersion,p.sequence,i.filled,spent,p.payment,p.completed);
    }
    function _emitTerminal(bytes32 id) private {
        I.Terminal memory t=terminal(id);
        emit TerminalAccounting(id,t.registrationHash,t.providerId,t.policyVersion,t.sequence,t.filled,t.spent,t.payment,t.completed);
    }
    function admitQuote(Order calldata,SourceApprovalProof.Evidence calldata) external pure {revert InvalidOrder();}
    function bindPreparedAdmission(RwaPreparedAdmission candidate) external {
        if(msg.sender!=authority||address(preparedAdmission)!=address(0)||address(candidate).code.length==0||
            address(candidate.venue())!=address(this))revert InvalidOrder();
        preparedAdmission=candidate;preparedAdmissionHash=address(candidate).codehash;
    }
    function _admitted(Order calldata o,bool executing) private view {
        if(address(preparedAdmission)==address(0)||address(preparedAdmission).codehash!=preparedAdmissionHash)revert InvalidOrder();
        preparedAdmission.check(o.eligibility,o.intentId,o.maxCost,o.quantity,o.paymentAmount,o.deadline,o.riskDigest,o.nonce,executing);
    }
    function bindCancellationProof(HybridReceiptProof candidate) external {
        if(msg.sender!=authority||address(cancellationProof)!=address(0)||address(candidate).code.length==0||
            candidate.remoteChain()!=block.chainid||candidate.emitter()!=address(this)||candidate.verifier()==address(0))
            revert InvalidOrder();
        cancellationProof=candidate;cancellationProofHash=address(candidate).codehash;
    }
    function funding(Order calldata o) public view returns(uint256) {
        return intents[o.intentId].terms==0?o.maxCost:0;
    }
    function bindAccount(address candidate,bytes32 hash) external {
        if(msg.sender!=authority||account!=address(0)||candidate.code.length==0||candidate.codehash!=hash)revert InvalidOrder();
        account=candidate;accountHash=hash;
    }
    function updatePolicy(bool open,uint256 corporate) external {
        if(msg.sender!=authority||corporate<corporateVersion)revert InvalidOrder();
        enabled=open;corporateVersion=corporate;++policyCounter;
    }
    function executionQuote(bytes32 intent,bytes32 priceDigest,uint256 nonce,uint256 deadline) public view returns(bytes32){
        return keccak256(abi.encode(security.executionContext(),intent,priceDigest,nonce,deadline));
    }
    function digest(Order calldata o) public pure returns(bytes32){return keccak256(abi.encode(o));}
    function publish(Order calldata o) external {
        if(msg.sender!=authority||quotes[o.quoteId]!=0)revert InvalidOrder();
        _validate(o,false);_admitted(o,false);
        quotes[o.quoteId]=digest(o);
    }
    function terms(Order calldata o) public pure returns(bytes32){
        return keccak256(abi.encode(o.account,o.wallet,o.chainId,o.execution,o.providerId,o.productId,o.stock,o.payment,o.side,o.intentId,o.totalQuantity,o.maxCost));
    }
    function _validate(Order calldata o,bool executing) private view {
        _requireHub(o.intentId);
        security.checkedRiskOracle().checkExecution(o.account,o.priceEvidence,o.riskDigest,o.paymentAmount,o.quantity);
        if(!enabled||account==address(0)||account.codehash!=accountHash||o.account!=account||o.wallet!=IAccountState(account).owner()||
            o.chainId!=block.chainid||o.execution!=address(this)||o.providerId!=providerId||o.productId!=productId||
            o.stock!=address(stock)||o.payment!=address(payment)||o.stock.codehash!=stockHash||o.payment.codehash!=paymentHash||
            o.policyVersion!=policyVersion()||o.corporateVersion!=corporateVersion||o.epoch!=IAccountState(account).epoch()||
            o.nonce+(executing?1:0)!=IAccountState(account).nonce()||o.deadline<block.timestamp||
            o.observedAt>block.timestamp||block.timestamp-o.observedAt>120||
            o.deadline>o.observedAt+security.fillSeconds()||o.side>1||o.quantity==0||o.paymentAmount==0||
            o.quoteId!=executionQuote(o.intentId,o.quoteDigest,o.nonce,o.deadline)||o.intentId==0||o.quoteDigest==0||o.eligibility==0||o.providerEvidence==0||o.priceEvidence==0||o.riskDigest==0||
            (o.side==0?(o.paymentAmount>o.maxCost||o.quantity<o.minReceive):(o.quantity>o.maxCost||o.paymentAmount<o.minReceive)))revert InvalidOrder();
        I.Registration memory r=registrations[o.intentId];
        if(r.account==address(0)||I.terms(r)!=terms(o)||r.policyVersion!=o.policyVersion||
           r.corporateVersion!=o.corporateVersion||r.epoch!=o.epoch)revert InvalidOrder();
        Intent memory i=intents[o.intentId];
        if(address(cancellationProof).codehash!=cancellationProofHash||address(cancellationProof)==address(0)||
            refunded[o.intentId]||progress[o.intentId].completed||(o.side==1&&o.maxCost!=o.totalQuantity)||
            (i.terms!=0&&escrow.remaining(o.intentId)<(o.side==0?o.paymentAmount:o.quantity))||
            i.cancelled||o.quantity+i.filled>o.totalQuantity||(i.terms!=0&&i.terms!=terms(o)))revert InvalidOrder();
    }
    function preview(Order calldata o) external view {
        _validate(o,false);
        if(quotes[o.quoteId]!=digest(o)||consumed[o.quoteId])revert InvalidOrder();
        _admitted(o,false);
    }
    function fill(Order calldata o) external atomic {
        if(msg.sender!=account||quotes[o.quoteId]!=digest(o)||consumed[o.quoteId])revert InvalidOrder();
        _validate(o,true);_admitted(o,true);
        preparedAdmission.consume(o.eligibility,digest(o));
        emit PreparationConsumed(o.eligibility,o.intentId,digest(o));
        consumed[o.quoteId]=true;
        Intent storage i=intents[o.intentId];
        ITestToken input=o.side==0?payment:stock;
        if(i.terms==0){
            uint256 beforeBalance=input.balanceOf(address(escrow));
            if(!input.transferFrom(account,address(escrow),o.maxCost))revert InvalidOrder();
            escrow.fund(o.intentId,account,address(input),o.maxCost,beforeBalance);
            emit CapitalReserved(o.intentId,o.maxCost);
        }
        i.terms=terms(o);i.filled+=o.quantity;
        escrow.spend(o.intentId,o.side==0?o.paymentAmount:o.quantity);
        if(o.side==0){
            if(!stock.transfer(account,o.quantity))revert InvalidOrder();
        }else{
            if(!payment.transfer(account,o.paymentAmount))revert InvalidOrder();
        }
        Progress storage p=progress[o.intentId];
        p.total=o.totalQuantity;p.sequence++;p.payment+=o.paymentAmount;
        emit Filled(o.intentId,o.quoteId,o.quantity,o.paymentAmount,o.side);
        (, , ,uint256 spent,)=escrow.capital(o.intentId);
        emit FillAccounting(o.intentId,o.quoteId,digest(o),p.sequence,i.filled,spent,p.payment);
        if(i.filled==o.totalQuantity){p.completed=true;emit Completed(o.intentId,i.filled);_emitTerminal(o.intentId);}
    }
    function cancel(bytes32 intentId) external atomic {
        security.requireLive();
        if(registrations[intentId].policyVersion>>64!=policyVersion()>>64)revert InvalidOrder();
        if(msg.sender!=account||account.codehash!=accountHash||intentId==0||intents[intentId].terms==0||intents[intentId].cancelled||progress[intentId].completed)revert InvalidOrder();
        intents[intentId].cancelled=true;
        emit Cancelled(intentId,intents[intentId].filled);_emitTerminal(intentId);
    }
    function refundAfterFinality(bytes32 id,SourceApprovalProof.Evidence calldata e) external atomic {
        uint256 time=security.localVerifier().stateAt(keccak256(e.header)).time;
        if(!security.clearingReady(time))revert InvalidOrder();
        Intent memory i=intents[id];
        if((!i.cancelled&&!progress[id].completed)||refunded[id]||address(cancellationProof).codehash!=cancellationProofHash)revert InvalidOrder();
        bytes32[] memory topics=new bytes32[](2);
        topics[0]=keccak256("TerminalAccounting(bytes32,bytes32,bytes32,uint256,uint256,uint256,uint256,uint256,bool)");topics[1]=id;
        cancellationProof.verify(topics,abi.encode(terminal(id)),e);
        refunded[id]=true;
        uint256 amount=escrow.refund(id);
        emit Refunded(id,i.filled,amount);
    }
}
