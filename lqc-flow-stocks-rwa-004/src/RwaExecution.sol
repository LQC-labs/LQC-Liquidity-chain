// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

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
    address public immutable authority;
    ITestToken public immutable stock;
    ITestToken public immutable payment;
    bytes32 public immutable stockHash;
    bytes32 public immutable paymentHash;
    bytes32 public immutable providerId;
    bytes32 public immutable productId;
    address public account;
    bytes32 public accountHash;
    uint256 public policyVersion=1;
    uint256 public corporateVersion=0;
    bool public enabled=true;
    mapping(bytes32=>bytes32) public quotes;
    mapping(bytes32=>bool) public consumed;
    mapping(bytes32=>Intent) public intents;
    error InvalidOrder();
    event Filled(bytes32 indexed intent,bytes32 indexed quote,uint256 quantity,uint256 paymentAmount,uint8 side);
    event Cancelled(bytes32 indexed intent,uint256 filled);
    constructor(address authority_,ITestToken stock_,ITestToken payment_,bytes32 provider_,bytes32 product_) {
        if(stock_.balanceOf(address(this))!=0||address(stock_)==address(payment_)||address(payment_).code.length==0||authority_==address(0)) revert InvalidOrder();
        authority=authority_;stock=stock_;payment=payment_;stockHash=address(stock_).codehash;paymentHash=address(payment_).codehash;
        providerId=provider_;productId=product_;
    }
    function bindAccount(address candidate,bytes32 hash) external {
        if(msg.sender!=authority||account!=address(0)||candidate.code.length==0||candidate.codehash!=hash)revert InvalidOrder();
        account=candidate;accountHash=hash;
    }
    function updatePolicy(bool open,uint256 corporate) external {
        if(msg.sender!=authority||corporate<corporateVersion)revert InvalidOrder();
        enabled=open;corporateVersion=corporate;++policyVersion;
    }
    function digest(Order calldata o) public pure returns(bytes32){return keccak256(abi.encode(o));}
    function publish(Order calldata o) external {
        if(msg.sender!=authority||quotes[o.quoteId]!=0)revert InvalidOrder();
        _validate(o,false);
        quotes[o.quoteId]=digest(o);
    }
    function terms(Order calldata o) public pure returns(bytes32){
        return keccak256(abi.encode(o.account,o.wallet,o.chainId,o.execution,o.providerId,o.productId,o.stock,o.payment,o.side,o.intentId,o.totalQuantity));
    }
    function _validate(Order calldata o,bool executing) private view {
        if(!enabled||account==address(0)||account.codehash!=accountHash||o.account!=account||o.wallet!=IAccountState(account).owner()||
            o.chainId!=block.chainid||o.execution!=address(this)||o.providerId!=providerId||o.productId!=productId||
            o.stock!=address(stock)||o.payment!=address(payment)||o.stock.codehash!=stockHash||o.payment.codehash!=paymentHash||
            o.policyVersion!=policyVersion||o.corporateVersion!=corporateVersion||o.epoch!=IAccountState(account).epoch()||
            o.nonce+(executing?1:0)!=IAccountState(account).nonce()||o.deadline<block.timestamp||
            o.observedAt>block.timestamp||block.timestamp-o.observedAt>120||
            o.deadline>o.observedAt+120||o.side>1||o.quantity==0||o.paymentAmount==0||
            o.quoteId==0||o.intentId==0||o.quoteDigest==0||o.eligibility==0||o.providerEvidence==0||o.priceEvidence==0||o.riskDigest==0||
            (o.side==0?(o.paymentAmount>o.maxCost||o.quantity<o.minReceive):(o.quantity>o.maxCost||o.paymentAmount<o.minReceive)))revert InvalidOrder();
        Intent memory i=intents[o.intentId];
        if(i.cancelled||o.quantity+i.filled>o.totalQuantity||(i.terms!=0&&i.terms!=terms(o)))revert InvalidOrder();
    }
    function preview(Order calldata o) external view {
        _validate(o,false);
        if(quotes[o.quoteId]!=digest(o)||consumed[o.quoteId])revert InvalidOrder();
    }
    function fill(Order calldata o) external {
        if(msg.sender!=account||quotes[o.quoteId]!=digest(o)||consumed[o.quoteId])revert InvalidOrder();
        _validate(o,true);
        consumed[o.quoteId]=true;
        Intent storage i=intents[o.intentId];
        i.terms=terms(o);i.filled+=o.quantity;
        if(o.side==0){
            if(!payment.transferFrom(account,address(this),o.paymentAmount)||!stock.transfer(account,o.quantity))revert InvalidOrder();
        }else{
            if(!stock.transferFrom(account,address(this),o.quantity)||!payment.transfer(account,o.paymentAmount))revert InvalidOrder();
        }
        emit Filled(o.intentId,o.quoteId,o.quantity,o.paymentAmount,o.side);
    }
    function cancel(bytes32 intentId) external {
        if(msg.sender!=account||account.codehash!=accountHash||intentId==0||intents[intentId].cancelled)revert InvalidOrder();
        intents[intentId].cancelled=true;
        emit Cancelled(intentId,intents[intentId].filled);
    }
}
