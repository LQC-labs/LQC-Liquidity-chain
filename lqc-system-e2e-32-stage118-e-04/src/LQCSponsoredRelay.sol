// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCGaslessProofSettlement} from "./LQCGaslessProofSettlement.sol";
import {LQCSmartAccount as Account, IERC1271Owner} from "./LQCSmartAccount.sol";
import {LQCAccountFactory as Factory} from "./LQCAccountFactory.sol";
import {LQCGaslessPolicy as Policy} from "./LQCGaslessPolicy.sol";

import {LQCGaslessDexAdapter as DexGasless} from "./LQCGaslessDexAdapter.sol";

import {LQCGaslessLendingAdapter as Lending} from "./LQCGaslessLendingAdapter.sol";

import {LQCGaslessAdapterRegistry as Routes} from "./LQCGaslessAdapterRegistry.sol";
import {LQCGaslessFuturesAdapter as Futures} from "./LQCGaslessFuturesAdapter.sol";

import {LQCGaslessBudgetManager} from "./LQCGaslessBudgetManager.sol";

import {LQCGaslessCostSettlement as Costs} from "./LQCGaslessCostSettlement.sol";

import {IGaslessAccountingAdapter} from "./IGaslessAccountingAdapter.sol";

import {LQCGaslessServiceRegistry as Services} from "./LQCGaslessServiceRegistry.sol";

interface IRelayNotional {
    function quoteUsdE18(address token,uint256 amount) external view returns(uint256,uint256);
}

interface INativeUsdQuote {
    function nativeUsdE18() external view returns(uint256 price, uint256 observedAt);
}

interface IRelayToken {
    function balanceOf(address wallet) external view returns(uint256);
    function transfer(address recipient,uint256 amount) external returns(bool);
}

/// @notice Direct-payer sponsored relay. Reserves budget in wei and holds no sponsor or user funds.
contract LQCSponsoredRelay {
    struct Sponsorship {
        address account;
        address payer;
        address token;
        uint256 maxTokenAmount;
        bytes32 executionDigest;
        bytes32 executionSignatureHash;
        uint256 maxExecutionGas;
        uint256 maxGas;
        uint256 maxGasPrice;
        uint256 maxCost;
        uint256 policyVersion;
    }
    struct Budget { uint256 day; uint256 reserved; }
    enum Outcome { SUCCESS, EXECUTION_REVERT, OUTER_REVERT }
    struct DailyLedger { uint256 reserved; uint256 spentWei; uint256 unreservedWei; }
    struct Reservation { address payer; address user; uint256 day; uint256 maximum; Outcome outcome; bool settled; }
    struct ReceiptCost {
        bytes32 digest;
        bytes32 txHash;
        bytes32 blockHash;
        address payer;
        uint256 blockNumber;
        uint256 blockTimestamp;
        uint256 transactionNonce;
        uint256 gasUsed;
        uint256 effectiveGasPrice;
        uint256 signedMaximum;
        Outcome outcome;
        uint256 nativeUsdE18;
    }

    bytes32 private constant TYPE = keccak256("Sponsorship(address account,address payer,address token,uint256 maxTokenAmount,bytes32 executionDigest,bytes32 executionSignatureHash,uint256 maxExecutionGas,uint256 maxGas,uint256 maxGasPrice,uint256 maxCost,uint256 policyVersion)");
    bytes32 private constant DOMAIN = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    uint256 private constant HALF_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    uint256 public constant GAS_BUFFER = 300_000;

    error Unauthorized();
    error InvalidRequest();
    error BudgetUnavailable();
    error InvalidNotional();
    error TransferMismatch();
    error Reentered();
    error MonthlyBudgetUnavailable();
    error BelowSponsoredWithdrawalMinimum();

    LQCGaslessBudgetManager public immutable budgetManager;
    uint256 public dexMinimumUsdE18=100 ether;
    uint256 public withdrawalMinimumUsdE18=50 ether;
    event MonthlyPolicyChanged(address indexed quote,uint256 cap,uint256 dexMinimum,uint256 withdrawalMinimum);
    event MonthlyExpense(bytes32 indexed txHash,uint256 indexed month,uint256 actualUsd,uint256 releasedUsd);

    event SponsorshipReserved(bytes32 indexed digest,address indexed account,address indexed payer,uint256 maximumWei);
    event SponsoredResult(bytes32 indexed digest,bool success,uint256 measuredGas,uint256 gasPrice);
    event PolicyChanged(uint256 version);
    event SettlementAuthorityChanged(address indexed authority);
    event CostSettled(bytes32 indexed txHash,bytes32 indexed digest,address indexed payer,
        uint256 day,uint256 actualWei,uint256 reservedWei,uint256 releasedWei,Outcome outcome);
    event SettlementHalted(bytes32 indexed digest,bytes32 indexed txHash,uint256 actualWei,uint256 ceilingWei);

    address public immutable governance;
    address public immutable guardian;
    Factory public immutable factory;
    Policy public immutable policy;
    IRelayNotional public immutable oracle;
    bytes32 private immutable oracleCodeHash;
    uint256 public policyVersion = 1;
    bool public paused = true;
    uint256 private unlocked = 1;

    mapping(address=>bytes32) public tokenCodeHash;
    mapping(address=>uint256) public sponsorDailyCapWei;
    mapping(bytes32=>bool) public spent;
    DexGasless public dexGasless;
    bytes32 private dexGaslessHash;
    event DexGaslessConfigured(address indexed adapter);
    Lending public lendingGasless;
    bytes32 private lendingGaslessHash;
    uint256 public lendingSupplyMinimumUsdE18=20 ether;
    uint256 public lendingBorrowMinimumUsdE18=50 ether;
    event LendingGaslessConfigured(address indexed adapter,uint256 supplyMinimum,uint256 borrowMinimum);
    event PriorityFuturesReserved(bytes32 indexed digest,uint256 maximumWei);
    event PriorityRepaymentReserved(bytes32 indexed digest,uint256 maximumWei);
    Routes public serviceRoutes;
    bytes32 private serviceRoutesHash;
    uint256 public serviceRoutesVersion;
    address public futuresTarget;
    address public settlementAuthority;
    bool public settlementHalted;
    Services public extensions;
    bytes32 private immutable extensionsHash;
    uint256 private extensionsVersion;
    Costs public immutable costSettlement;
    LQCGaslessProofSettlement public immutable proofSettlement;

    constructor(address governance_,address guardian_,Factory factory_,Policy policy_,IRelayNotional oracle_,Services approvedRegistry,bytes32 approvedRegistryHash) {
        if(governance_==address(0)||guardian_==address(0)||governance_==guardian_||
            address(factory_).code.length==0||address(policy_).code.length==0||address(oracle_).code.length==0||
            policy_.expectedChainId()!=block.chainid)revert InvalidRequest();
        governance=governance_;
        if(address(approvedRegistry).code.length==0||address(approvedRegistry).codehash!=approvedRegistryHash||
            approvedRegistry.governance()!=governance_||approvedRegistry.creatorPolicyVersion()!=1)revert InvalidRequest();
        extensions=approvedRegistry;
        extensionsHash=approvedRegistryHash;
        extensionsVersion=approvedRegistry.version();
        guardian=guardian_;
        factory=factory_;
        policy=policy_;
        oracle=oracle_;
        oracleCodeHash=address(oracle_).codehash;
        budgetManager=new LQCGaslessBudgetManager();
        costSettlement=new Costs();
        proofSettlement=new LQCGaslessProofSettlement();
    }

    modifier onlyGovernance(){if(msg.sender!=governance)revert Unauthorized();_;}
    modifier guarded(){if(unlocked!=1)revert Reentered();unlocked=2;_;unlocked=1;}

    function _advance() private {emit PolicyChanged(++policyVersion);}

    function setMonthlyPolicy(INativeUsdQuote quote,uint256 cap,uint256 dexMinimum,uint256 withdrawalMinimum)
        external onlyGovernance guarded
    {
        if(address(quote).code.length==0||cap>type(uint128).max)revert InvalidRequest();
        budgetManager.configure(address(quote),cap);
        dexMinimumUsdE18=dexMinimum;
        withdrawalMinimumUsdE18=withdrawalMinimum;
        _advance();
        emit MonthlyPolicyChanged(address(quote),cap,dexMinimum,withdrawalMinimum);
    }

    function monthlyBudgetStatus(uint256 amount) external view returns(bool){return budgetManager.monthlyBudgetStatus(amount);}
    function pendingUsdE18() external view returns(uint256){return budgetManager.pendingUsdE18();}
    function nativeQuote() external view returns(INativeUsdQuote){return INativeUsdQuote(address(budgetManager.nativeQuote()));}

    function acceptPolicy() external onlyGovernance guarded {
        policy.acceptOwnership();
        policy.setExecutor(address(this));
        _advance();
    }

    function setLimits(uint256 minimum,uint256 perTx,uint256 daily,uint32 walletQuota) external onlyGovernance guarded {
        policy.setLimits(minimum,perTx,daily,walletQuota);
        _advance();
    }

    function setDexGasless(DexGasless adapter) external onlyGovernance guarded {
        if(address(adapter)!=address(0)&&
            (address(adapter).code.length==0||address(adapter.oracle())!=address(oracle)))revert InvalidRequest();
        address previous=address(dexGasless);
        if(previous!=address(0))policy.setEligibility(address(dexGasless.router()),true,false);
        dexGasless=adapter;
        dexGaslessHash=address(adapter).codehash;
        if(address(adapter)!=address(0))policy.setEligibility(address(adapter.router()),true,true);
        _advance();
        emit DexGaslessConfigured(address(adapter));
    }

    function setLendingGasless(Lending adapter,uint256 supplyMinimum,uint256 borrowMinimum)
        external onlyGovernance guarded
    {
        if(address(adapter)!=address(0)&&
            (address(adapter).code.length==0||address(adapter.oracle())!=address(oracle)))revert InvalidRequest();
        if(address(lendingGasless)!=address(0))policy.setEligibility(address(lendingGasless.core()),true,false);
        lendingGasless=adapter;
        lendingGaslessHash=address(adapter).codehash;
        if(address(adapter)!=address(0))policy.setEligibility(address(adapter.core()),true,true);
        lendingSupplyMinimumUsdE18=supplyMinimum;
        lendingBorrowMinimumUsdE18=borrowMinimum;
        _advance();
        emit LendingGaslessConfigured(address(adapter),supplyMinimum,borrowMinimum);
    }

    function bindFuturesRoutes(Routes routes,bytes32 approvedRegistryHash,bytes32 approvedAdapterHash)
        external onlyGovernance guarded
    {
        if(address(routes).code.length==0||address(routes).codehash!=approvedRegistryHash||
            routes.runtimeHash()!=approvedAdapterHash||routes.governance()!=governance||
            address(routes.futures()).codehash!=approvedAdapterHash)revert InvalidRequest();
        if(futuresTarget!=address(0))policy.setEligibility(futuresTarget,true,false);
        serviceRoutes=routes;
        serviceRoutesHash=approvedRegistryHash;
        serviceRoutesVersion=routes.version();
        futuresTarget=address(routes.futures().engine());
        policy.setEligibility(futuresTarget,true,true);
        _advance();
    }

    function bindExtensions(Services registry_,bytes32 approvedHash) external onlyGovernance guarded {
        if(address(registry_)!=address(extensions)||approvedHash!=extensionsHash||
            address(registry_).codehash!=extensionsHash)revert InvalidRequest();
        extensionsVersion=registry_.version();
        _advance();
    }

    function setExtensionTarget(address target,bool allowed) external onlyGovernance guarded {
        if(target.code.length==0)revert InvalidRequest();
        policy.setEligibility(target,true,allowed);
        _advance();
    }

    function setToken(address token,bool allowed) external onlyGovernance guarded {
        if(token.code.length==0)revert InvalidRequest();
        tokenCodeHash[token]=allowed?token.codehash:bytes32(0);
        policy.setEligibility(token,true,allowed);
        policy.setEligibility(token,false,allowed);
        _advance();
    }

    function setSponsor(address payer,uint256 dailyWei) external onlyGovernance guarded {
        if(payer==address(0)||payer==governance||payer==guardian||payer==settlementAuthority)revert InvalidRequest();
        sponsorDailyCapWei[payer]=dailyWei;
        _advance();
    }

    function pause() external guarded {
        if(msg.sender!=governance&&msg.sender!=guardian)revert Unauthorized();
        paused=true;
        _advance();
    }

    function resume() external onlyGovernance guarded {
        if(settlementHalted||settlementAuthority==address(0)||policy.owner()!=address(this)||policy.executor()!=address(this))revert Unauthorized();
        if(policy.paused())policy.resume();
        paused=false;
        _advance();
    }

    function sponsorshipDigest(Sponsorship calldata s) public view returns(bytes32) {
        bytes32 domain=keccak256(abi.encode(DOMAIN,keccak256("LQC Sponsored Relay"),keccak256("1"),block.chainid,address(this)));
        return keccak256(abi.encodePacked(hex"1901",domain,keccak256(abi.encode(TYPE,s))));
    }

    function setSettlementAuthority(address authority) external onlyGovernance guarded {
        if(authority!=address(proofSettlement)||settlementAuthority!=address(0)||sponsorDailyCapWei[authority]!=0)
            revert InvalidRequest();
        settlementAuthority=authority;
        emit SettlementAuthorityChanged(authority);
        _advance();
    }

    function dailyLedger(address payer,uint256 day) external view returns(uint256,uint256,uint256){return costSettlement.dailyLedger(payer,day);}
    function settledReceipt(bytes32 txHash) external view returns(bool){return costSettlement.settledReceipt(txHash);}

    /// @dev Legacy read-only selectors forward only to the two immutable accounting modules.
    fallback(bytes calldata input) external returns(bytes memory) {
        bytes4 selector=msg.sig;
        address target;
        if(selector==bytes4(keccak256("monthAt(uint256)"))||selector==bytes4(keccak256("monthlyCapUsdE18()"))||selector==bytes4(keccak256("monthlySpentUsdE18(uint256)"))||selector==bytes4(keccak256("monthlyReservations(bytes32)")))target=address(budgetManager);
        else if(selector==bytes4(keccak256("sponsorBudget(address)"))||selector==bytes4(keccak256("reservations(bytes32)"))||selector==bytes4(keccak256("outerRevertRecorded(bytes32)")))target=address(costSettlement);
        else revert InvalidRequest();
        (bool ok,bytes memory output)=target.staticcall(input);
        if(!ok)revert InvalidRequest();
        return output;
    }

    function sponsorRemaining(address payer) public view returns(uint256) {
        (uint256 reserved,uint256 spentWei,)=costSettlement.dailyLedger(payer,block.timestamp/1 days);
        uint256 cap=sponsorDailyCapWei[payer];
        uint256 used=reserved+spentWei;
        return used>=cap?0:cap-used;
    }

    /// @dev Only the designated attestor may submit independently checked receipt facts.
    function settleCost(ReceiptCost calldata proof) external guarded {
        if(msg.sender!=settlementAuthority||proof.payer==msg.sender||
            (settlementHalted&&(proof.outcome!=Outcome.OUTER_REVERT||proof.nativeUsdE18!=0))||policy.owner()!=address(this)||
            policy.executor()!=address(this))revert Unauthorized();
        Costs.Result memory result=costSettlement.settle(abi.decode(abi.encode(proof),(Costs.ReceiptCost)),
            sponsorDailyCapWei[proof.payer]);
        if(result.payerOnly)return;
        bool outer=proof.outcome==Outcome.OUTER_REVERT;
        if(outer){
            spent[proof.digest]=true;
            if(proof.nativeUsdE18==0){
                policy.recordUnreservedCost(result.day,result.unreserved);
                emit CostSettled(proof.txHash,proof.digest,proof.payer,result.day,result.actual,0,0,proof.outcome);
                return;
            }
        }
        if(result.release!=0)policy.releaseReservedCost(result.user,result.day,result.release);
        if(result.unreserved!=0)policy.recordUnreservedCost(result.day,result.unreserved);
        emit CostSettled(proof.txHash,proof.digest,proof.payer,result.day,result.actual,result.reserved,result.release,proof.outcome);
        bool monthlyOverrun=budgetManager.recordMonthly(proof.digest,proof.txHash,proof.blockTimestamp,
            proof.nativeUsdE18,outer,result.actual);
        if(monthlyOverrun||result.halt){
            settlementHalted=true;
            paused=true;
            _advance();
            emit SettlementHalted(proof.digest,proof.txHash,result.actual,proof.signedMaximum);
        }
    }

    function _transferDetails(Account.Call[] calldata calls,Sponsorship calldata s)
        private view returns(address recipient,uint256 amount)
    {
        if(calls.length!=1||calls[0].to!=s.token||calls[0].value!=0||calls[0].data.length!=68||
            bytes4(calls[0].data[:4])!=IRelayToken.transfer.selector||
            tokenCodeHash[s.token]==bytes32(0)||s.token.codehash!=tokenCodeHash[s.token])revert InvalidRequest();
        (recipient,amount)=abi.decode(calls[0].data[4:],(address,uint256));
        if(recipient==address(0)||recipient==s.account||recipient==address(this)||amount==0||amount>s.maxTokenAmount)
            revert InvalidRequest();
    }

    function _validOwner(address owner,bytes32 digest,bytes calldata signature) private view returns(bool) {
        if(owner.code.length!=0) return IERC1271Owner(owner).isValidSignature(digest,signature)==0x1626ba7e;
        if(signature.length!=65)return false;
        uint8 v=uint8(signature[64]);
        bytes32 s=bytes32(signature[32:64]);
        return uint256(s)<=HALF_ORDER&&(v==27||v==28)&&ecrecover(digest,v,bytes32(signature[:32]),s)==owner;
    }

    /// @dev Simulation and execution share this path; reserve the signed ceiling until receipt settlement.
    function sponsor(Account.Call[] calldata calls,Account.Authorization calldata auth,bytes calldata executionSignature,
        Sponsorship calldata s,bytes calldata sponsorshipSignature) external guarded returns(bool success)
    {
        uint256 startGas=gasleft();
        if(paused||settlementHalted||costSettlement.unpricedOuterWei()!=0||policy.owner()!=address(this)||policy.pendingOwner()!=address(0)||policy.executor()!=address(this)||
            s.payer!=msg.sender||s.payer!=tx.origin||!factory.isAccount(s.account)||s.policyVersion!=policyVersion)
            revert Unauthorized();
        Account account=Account(payable(s.account));
        address owner=account.owner();
        bytes32 digest=sponsorshipDigest(s);
        if(spent[digest]||auth.executor!=address(this)||auth.nonce!=account.nonce()||auth.epoch!=account.epoch()||
            auth.deadline<block.timestamp||auth.callsHash!=account.callsHash(calls)||
            auth.maxGasPrice!=s.maxGasPrice||tx.gasprice>s.maxGasPrice||s.maxGasPrice==0||
            s.maxExecutionGas==0||s.maxGas<s.maxExecutionGas+GAS_BUFFER||s.maxCost!=s.maxGas*s.maxGasPrice||
            s.executionDigest!=account.executionDigest(auth)||s.executionSignatureHash!=keccak256(executionSignature))
            revert InvalidRequest();
        if(!_validOwner(owner,s.executionDigest,executionSignature)||
            account.isValidSignature(digest,sponsorshipSignature)!=0x1626ba7e)revert Unauthorized();
        address recipient;
        uint256 amount;
        uint256 notional;
        address target=s.token;
        DexGasless.Swap memory swap;
        Lending.Order memory loan;
        bool priority;
        if(address(extensions).codehash!=extensionsHash)revert InvalidRequest();
        Services.Order memory extension=extensions.inspect(calls,s.account,extensionsVersion);
        bool futuresRoute=calls.length==1&&futuresTarget!=address(0)&&calls[0].to==futuresTarget;
        if(extension.adapter!=address(0)){
            if(extension.token!=s.token||extension.amount>s.maxTokenAmount||tokenCodeHash[s.token]==0||
                tokenCodeHash[s.token]!=s.token.codehash)revert InvalidRequest();
            target=extension.target;
            notional=extension.usd;
        } else if(futuresRoute){
            if(address(serviceRoutes).codehash!=serviceRoutesHash)revert InvalidRequest();
            address collateral;
            uint256 margin;
            (collateral,notional,priority,margin)=serviceRoutes.validate(calls[0].to,calls[0].value,
                calls[0].data,s.account,auth.deadline,serviceRoutesVersion);
            if(collateral!=s.token||margin>s.maxTokenAmount||tokenCodeHash[s.token]==bytes32(0)||
                tokenCodeHash[s.token]!=s.token.codehash)revert InvalidRequest();
            target=futuresTarget;
        } else if(address(lendingGasless)!=address(0)&&address(lendingGasless).codehash==lendingGaslessHash&&
            (calls.length==1||calls.length==3)&&calls[calls.length==1?0:1].to==address(lendingGasless.core())){
            loan=lendingGasless.validate(calls,s.account);
            if(loan.token!=s.token||loan.amount>s.maxTokenAmount||tokenCodeHash[s.token]==bytes32(0)||
                tokenCodeHash[s.token]!=s.token.codehash)revert InvalidRequest();
            if(loan.action!=Lending.Action.Repay&&loan.usd<(loan.action==Lending.Action.Borrow?
                lendingBorrowMinimumUsdE18:lendingSupplyMinimumUsdE18))revert InvalidRequest();
            target=address(lendingGasless.core());
            notional=loan.usd;
        } else if(calls.length==1) {
            (recipient,amount)=_transferDetails(calls,s);
            if(address(oracle).codehash!=oracleCodeHash)revert InvalidNotional();
            uint256 observedAt;
            (notional,observedAt)=oracle.quoteUsdE18(s.token,amount);
            if(observedAt==0||observedAt>block.timestamp||block.timestamp-observedAt>120)revert InvalidNotional();
            if(notional<withdrawalMinimumUsdE18)revert BelowSponsoredWithdrawalMinimum();
        } else {
            if(address(dexGasless)==address(0)||address(dexGasless).codehash!=dexGaslessHash)revert InvalidRequest();
            swap=dexGasless.validate(calls,s.account,auth.deadline);
            if(swap.tokenIn!=s.token||swap.amountIn>s.maxTokenAmount||swap.usd<dexMinimumUsdE18||
                tokenCodeHash[s.token]==bytes32(0)||tokenCodeHash[s.token]!=s.token.codehash||
                tokenCodeHash[swap.tokenOut]==bytes32(0)||tokenCodeHash[swap.tokenOut]!=swap.tokenOut.codehash)
                revert InvalidRequest();
            target=address(dexGasless.router());
            notional=swap.usd;
        }
        if(s.maxCost>sponsorRemaining(s.payer))revert BudgetUnavailable();
        bool emergency=priority||loan.action==Lending.Action.Repay;
        budgetManager.reserveMonthly(digest,s.maxCost,emergency);
        if(emergency){
            policy.authorizeRepayment(owner,target,s.token,s.maxCost);
            if(priority)emit PriorityFuturesReserved(digest,s.maxCost);
            else emit PriorityRepaymentReserved(digest,s.maxCost);
        } else policy.authorizeSponsorship(owner,target,s.token,notional,s.maxCost);
        costSettlement.reserve(digest,s.payer,owner,s.maxCost);
        spent[digest]=true;
        emit SponsorshipReserved(digest,s.account,s.payer,s.maxCost);

        address adapter;
        bytes memory context;
        if(extension.adapter!=address(0)){adapter=extension.adapter;context=extension.context;}
        else if(futuresRoute){adapter=address(serviceRoutes.futures());context=calls[0].data;}
        else if(loan.action!=Lending.Action.None){adapter=address(lendingGasless);context=abi.encode(loan);}
        else if(swap.tokenIn!=address(0)){adapter=address(dexGasless);context=abi.encode(swap);}
        if(gasleft()<s.maxExecutionGas+s.maxExecutionGas/63+25_000)revert InvalidRequest();
        (success,)=address(this).call{gas:s.maxExecutionGas}(abi.encodeCall(
            this.executeValidated,(account,calls,auth,executionSignature,s.token,recipient,amount,adapter,context)));
        if(success)costSettlement.recordSuccess(digest);
        emit SponsoredResult(digest,success,startGas-gasleft(),tx.gasprice);
    }

    function executeValidated(Account account,Account.Call[] calldata calls,Account.Authorization calldata auth,
        bytes calldata signature,address token,address recipient,uint256 amount,address adapter,bytes calldata context) external
    {
        if(msg.sender!=address(this)||unlocked!=2)revert Unauthorized();
        if(adapter!=address(0)){
            IGaslessAccountingAdapter checker=IGaslessAccountingAdapter(adapter);
            bytes memory before_=checker.capture(context,address(account));
            account.execute(calls,auth,signature);
            checker.reconcile(context,before_,checker.capture(context,address(account)));
            return;
        }
        uint256 fromBefore=IRelayToken(token).balanceOf(address(account));
        uint256 toBefore=IRelayToken(token).balanceOf(recipient);
        account.execute(calls,auth,signature);
        if(fromBefore<amount||IRelayToken(token).balanceOf(address(account))!=fromBefore-amount||
            IRelayToken(token).balanceOf(recipient)!=toBefore+amount)revert TransferMismatch();
    }
}
