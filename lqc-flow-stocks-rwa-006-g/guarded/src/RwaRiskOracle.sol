// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface IRwaRiskGate {
    function riskScope() external view returns(bytes32);
    function riskSettlement() external view returns(address);
    function riskSettlementHash() external view returns(bytes32);
    function generation() external view returns(uint256);
    function localExposureLimit() external view returns(uint256);
}
interface IRwaRiskBook {
    function outstandingExposure() external view returns(uint256);
    function outstandingStockUnits() external view returns(uint256);
}
interface IRwaRiskAccount {
    function venue() external view returns(address);
    function relay() external view returns(address);
    function relayHash() external view returns(bytes32);
}
interface IRwaRiskVenue {
    function account() external view returns(address);
    function security() external view returns(address);
    function providerId() external view returns(bytes32);
    function productId() external view returns(bytes32);
}

contract RwaRiskOracle {
    struct Round {
        uint64 sequence;
        uint64 observedAt;
        uint64 policy;
        uint64 underlying;
        uint64 product;
        uint64 payment;
        uint64 indicativeQuote;
    }
    struct Route {
        address venue;
        address relay;
        bytes32 accountHash;
        bytes32 venueHash;
        bytes32 relayHash;
        bool active;
    }
    uint256 private constant PRICE_SCALE=1e8;
    uint256 private constant BPS=10000;
    uint256 public constant globalMaxAge=120;
    uint256 public constant priceDecimals=8;
    uint256 public constant unitDecimals=18;
    uint256 public constant trialPolicy=1;
    uint256 private constant HALF_ORDER=0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    bytes32 private constant ROUND_TYPE=keccak256("Round(uint64 sequence,uint64 observedAt,uint64 policy,uint64 underlying,uint64 product,uint64 payment,uint64 indicativeQuote)");
    bytes32 private constant DOMAIN_TYPE=keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract,bytes32 salt)");
    address public immutable installer;
    address public immutable guardian;
    IRwaRiskGate public immutable gate;
    bytes32 public immutable gateHash;
    address public immutable sourceA;
    address public immutable sourceB;
    address public immutable sourceC;
    bytes32 public immutable providerId;
    bytes32 public immutable productId;
    bytes32 public immutable feedScope;
    uint256 public immutable maxAge;
    Round public latest;
    uint256 public routeGeneration=1;
    mapping(address=>Route) public routes;

    error PriceHold();
    error RiskLimitExceeded();
    error RouteHold();
    event PriceAccepted(uint64 indexed sequence,bytes32 indexed roundId,uint64 observedAt);
    event RouteSet(address indexed account,address indexed relay,bytes32 relayHash,address indexed riskLedger,uint256 generation,bool active);

    constructor(IRwaRiskGate gate_,address guardian_,address[3] memory sources,bytes32 provider,bytes32 product,
        bytes32 underlyingId,bytes32 paymentId,uint256 maxAge_){
        if(address(gate_).code.length==0||guardian_==address(0)||sources[0]==address(0)||
            sources[0]>=sources[1]||sources[1]>=sources[2]||provider==0||product==0||underlyingId==0||paymentId==0||
            underlyingId==product||paymentId==product||paymentId==underlyingId||maxAge_==0||maxAge_>globalMaxAge)revert PriceHold();
        gate=gate_;gateHash=address(gate_).codehash;installer=msg.sender;guardian=guardian_;
        sourceA=sources[0];sourceB=sources[1];sourceC=sources[2];
        providerId=provider;productId=product;maxAge=maxAge_;
        feedScope=keccak256(abi.encode(gate_.riskScope(),provider,product,underlyingId,paymentId,bytes3("USD"),priceDecimals,unitDecimals,maxAge_));
    }
    function roundId(Round memory r) public view returns(bytes32){
        return keccak256(abi.encode(feedScope,r));
    }
    function digest(Round calldata r) public view returns(bytes32){
        bytes32 domain=keccak256(abi.encode(DOMAIN_TYPE,keccak256("LQC RWA mock independent prices"),keccak256("1"),
            block.chainid,address(this),feedScope));
        return keccak256(abi.encodePacked(hex"1901",domain,keccak256(abi.encode(ROUND_TYPE,r))));
    }
    function _signer(bytes32 hash,bytes calldata sig) private view returns(address){
        if(sig.length!=65)revert PriceHold();
        bytes32 r;bytes32 s;uint8 v;
        assembly ("memory-safe"){r:=calldataload(sig.offset) s:=calldataload(add(sig.offset,32)) v:=byte(0,calldataload(add(sig.offset,64)))}
        if(uint256(s)>HALF_ORDER||(v!=27&&v!=28))revert PriceHold();
        address signer=ecrecover(hash,v,r,s);
        if(signer!=sourceA&&signer!=sourceB&&signer!=sourceC)revert PriceHold();
        return signer;
    }
    function publish(Round calldata r,bytes calldata left,bytes calldata right) external {
        if(r.policy!=trialPolicy||r.sequence<=latest.sequence||r.observedAt<latest.observedAt||r.observedAt>block.timestamp||
            block.timestamp-r.observedAt>=maxAge||r.underlying==0||r.product==0||r.payment==0||r.indicativeQuote==0)revert PriceHold();
        bytes32 hash=digest(r);
        if(_signer(hash,left)>=_signer(hash,right))revert PriceHold();
        latest=r;emit PriceAccepted(r.sequence,roundId(r),r.observedAt);
    }
    function currentRound() public view returns(bytes32){
        Round memory r=latest;
        if(address(gate).codehash!=gateHash||r.sequence==0||r.observedAt>block.timestamp||block.timestamp-r.observedAt>=maxAge||
            !_within(r.payment,PRICE_SCALE,200)||!_within(r.product,r.underlying,400)||
            !_within(r.indicativeQuote,r.product,200))revert PriceHold();
        return roundId(r);
    }
    function _within(uint256 a,uint256 b,uint256 tolerance) private pure returns(bool){
        uint256 diff=a>b?a-b:b-a;
        return diff*BPS<=b*tolerance;
    }
    function ledger() public view returns(address book){
        book=gate.riskSettlement();
        if(book==address(0)||book.codehash!=gate.riskSettlementHash())revert RouteHold();
    }
    function routeContext() public view returns(bytes32){
        return keccak256(abi.encode(block.chainid,address(this),feedScope,ledger(),routeGeneration,gate.generation()));
    }
    function setRoute(address account,bool active) external {
        if(msg.sender!=installer&&(msg.sender!=guardian||active))revert RouteHold();
        if(!active&&!routes[account].active)revert RouteHold();
        IRwaRiskAccount a=IRwaRiskAccount(account);
        address venue=a.venue();address relay=a.relay();
        IRwaRiskVenue v=IRwaRiskVenue(venue);
        if(v.account()!=account||v.security()!=address(gate)||v.providerId()!=providerId||v.productId()!=productId||
            relay.code.length==0||relay.codehash!=a.relayHash())revert RouteHold();
        Route memory previous=routes[account];
        if(previous.active==active)revert RouteHold();
        ++routeGeneration;
        routes[account]=Route(venue,relay,account.codehash,venue.codehash,relay.codehash,active);
        emit RouteSet(account,relay,relay.codehash,ledger(),routeGeneration,active);
    }
    function _ceil(uint256 amount,uint256 price) private pure returns(uint256){
        uint256 product=amount*price;
        return product/PRICE_SCALE+(product%PRICE_SCALE==0?0:1);
    }
    function valuation(uint256 paymentAtoms,uint256 stockAtoms) public view returns(uint256){
        Round memory r=latest;
        uint256 paymentPrice=r.payment>PRICE_SCALE?r.payment:PRICE_SCALE;
        uint256 stockPrice=r.underlying>r.product?r.underlying:r.product;
        return _ceil(paymentAtoms,paymentPrice)+_ceil(stockAtoms,stockPrice);
    }
    function _quote(uint256 paymentAtoms,uint256 stockAtoms) private view {
        Round memory r=latest;
        uint256 referenceUsd=_ceil(stockAtoms,r.indicativeQuote);
        uint256 paymentUsd=_ceil(paymentAtoms,r.payment);
        if(referenceUsd==0||!_within(paymentUsd,referenceUsd,200))revert PriceHold();
    }
    function checkReserve(uint256 paymentTotal,uint256 stockTotal,uint256 paymentAtoms,uint256 stockAtoms) external view {
        if(msg.sender!=ledger())revert RouteHold();
        currentRound();
        _quote(paymentAtoms,stockAtoms);
        if(valuation(paymentTotal,stockTotal)>gate.localExposureLimit())revert RiskLimitExceeded();
    }
    function checkExecution(address account,bytes32 round,bytes32 route,uint256 paymentAtoms,uint256 stockAtoms) external view {
        Route memory a=routes[account];
        if(!a.active||msg.sender!=a.venue||account.codehash!=a.accountHash||a.venue.codehash!=a.venueHash||
            a.relay.codehash!=a.relayHash||route!=routeContext())revert RouteHold();
        if(round!=currentRound())revert PriceHold();
        _quote(paymentAtoms,stockAtoms);
        IRwaRiskBook book=IRwaRiskBook(ledger());
        if(valuation(book.outstandingExposure(),book.outstandingStockUnits())>gate.localExposureLimit())revert RiskLimitExceeded();
    }
}
