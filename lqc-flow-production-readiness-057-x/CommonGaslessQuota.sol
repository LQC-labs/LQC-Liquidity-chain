// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface IQuotaBoundPolicy {
    function owner() external view returns(address);
    function pendingOwner() external view returns(address);
    function executor() external view returns(address);
    function expectedChainId() external view returns(uint256);
    function commonQuota() external view returns(address);
}
interface IQuotaRelay {
    function policy() external view returns(address);
}

/// One chain-local wallet quota shared by a sealed set of independently
/// budgeted relays. Policy-local quotas, sponsor budgets and settlement remain
/// in the original contracts. This contract never holds or transfers assets.
contract CommonGaslessQuota {
    struct Binding {bytes32 policyHash; address relay; bytes32 relayHash;}
    struct Usage {uint64 day; uint32 count; uint160 reserved;}
    struct Obligation {uint64 day; uint192 reserved;}
    address public immutable governance;
    uint256 public immutable expectedChainId;
    uint256 public immutable maxCost;
    uint256 public immutable dailyBudget;
    uint32 public constant WALLET_LIMIT=5;
    bool public activated;
    uint256 public memberCount;
    mapping(address=>Binding) public bindings;
    mapping(address=>Usage) public walletUsage;
    mapping(address=>mapping(address=>Obligation)) public obligations;
    uint64 public budgetDay;
    uint192 public protocolUsed;

    error Unauthorized();
    error WalletDailyQuotaExceeded();
    error ProtocolDailyBudgetExceeded();
    error InvalidCost();

    constructor(address governance_,uint256 chain,uint256 cap,uint256 budget){
        if(governance_==address(0)||chain!=block.chainid||cap==0||budget<cap||budget>type(uint160).max)
            revert InvalidCost();
        governance=governance_;expectedChainId=chain;maxCost=cap;dailyBudget=budget;
    }
    function enroll(address policy,address relay,bytes32 policyHash,bytes32 relayHash) external {
        if(msg.sender!=governance||activated||bindings[policy].policyHash!=0||
            policy.code.length==0||policy.codehash!=policyHash||relay.code.length==0||relay.codehash!=relayHash||
            IQuotaBoundPolicy(policy).commonQuota()!=address(this)||IQuotaBoundPolicy(policy).expectedChainId()!=expectedChainId||
            IQuotaRelay(relay).policy()!=policy||IQuotaBoundPolicy(policy).owner()!=relay||
            IQuotaBoundPolicy(policy).executor()!=relay||IQuotaBoundPolicy(policy).pendingOwner()!=address(0))
            revert Unauthorized();
        bindings[policy]=Binding(policyHash,relay,relayHash);
        ++memberCount;
    }
    function activate() external {
        if(msg.sender!=governance||activated||memberCount<2)revert Unauthorized();
        activated=true;
    }
    function _bound() private view {
        Binding memory b=bindings[msg.sender];
        IQuotaBoundPolicy p=IQuotaBoundPolicy(msg.sender);
        if(!activated||block.chainid!=expectedChainId||b.policyHash==0||msg.sender.codehash!=b.policyHash||
            b.relay.codehash!=b.relayHash||p.owner()!=b.relay||p.executor()!=b.relay||p.pendingOwner()!=address(0))
            revert Unauthorized();
    }
    function consume(address user,uint256 cost) external {
        _bound();
        if(user==address(0)||cost==0||cost>maxCost)revert InvalidCost();
        uint64 day=uint64(block.timestamp/1 days);
        Usage storage w=walletUsage[user];
        uint32 count=w.day==day?w.count:0;
        uint256 walletReserved=w.day==day?w.reserved:0;
        uint256 used=budgetDay==day?protocolUsed:0;
        if(count>=WALLET_LIMIT)revert WalletDailyQuotaExceeded();
        if(used+cost>dailyBudget)revert ProtocolDailyBudgetExceeded();
        Obligation storage o=obligations[msg.sender][user];
        o.reserved=uint192((o.day==day?o.reserved:0)+cost);o.day=day;
        w.day=day;w.count=count+1;w.reserved=uint160(walletReserved+cost);
        budgetDay=day;protocolUsed=uint192(used+cost);
    }
    function release(address user,uint256 day,uint256 amount) external {
        _bound();
        if(day!=block.timestamp/1 days||amount==0)return;
        Usage storage w=walletUsage[user];
        Obligation storage o=obligations[msg.sender][user];
        if(o.day!=day||w.day!=day||budgetDay!=day||amount>o.reserved||amount>w.reserved||amount>protocolUsed)
            revert InvalidCost();
        o.reserved-=uint192(amount);w.reserved-=uint160(amount);protocolUsed-=uint192(amount);
    }
    function recordUnreserved(uint256 day,uint256 amount) external {
        _bound();
        if(day!=block.timestamp/1 days||amount==0)return;
        uint256 used=budgetDay==day?protocolUsed:0;
        if(amount>type(uint192).max-used)revert InvalidCost();
        budgetDay=uint64(day);protocolUsed=uint192(used+amount);
    }
}
