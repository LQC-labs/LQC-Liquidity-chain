// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCSponsorValidation} from "./LQCSponsorValidation.sol";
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
interface IHybridSponsoredAccount {
    function executeSponsored(Account.Call[] calldata calls,Account.Authorization calldata auth,bytes32 budget,bytes calldata proof) external;
}

interface IIntentQuotaLink {
    function relay() external view returns(address);
    function policy() external view returns(address);
    function ready() external view returns(bool);
    function consumeBudget(address wallet,address account,bytes32 budget,uint256 nonce,uint256 epoch,uint256 cost,uint256 deadline) external;
}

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
    mapping(address=>bytes32) public hybridAccountHash;

    function setHybridAccount(address account,bytes32 hash) external onlyGovernance guarded {
        if(hash!=bytes32(0)&&(account.code.length==0||account.codehash!=hash)) revert InvalidRequest();
        hybridAccountHash[account]=hash;
        _advance();
    }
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
    bytes32 private extensionsHash;
    uint256 private extensionsVersion;
    Costs public immutable costSettlement;
    LQCGaslessProofSettlement public immutable proofSettlement;
    address private immutable validation;
    bytes32 private immutable validationHash;

    // Appended only. A separate candidate relay pins its remote quota link
    // once while paused. Settlement remains independent of admission.
    IIntentQuotaLink public quotaLink;
    bytes32 public quotaLinkHash;
    event QuotaLinkBound(address indexed link,bytes32 runtimeHash);

    function bindQuotaLink(IIntentQuotaLink link,bytes32 runtimeHash) external onlyGovernance guarded {
        if(!paused||address(quotaLink)!=address(0)||address(link).code.length==0||
            address(link).codehash!=runtimeHash||link.relay()!=address(this)||
            link.policy()!=address(policy)||!link.ready())revert InvalidRequest();
        quotaLink=link;quotaLinkHash=runtimeHash;
        _advance();
        emit QuotaLinkBound(address(link),runtimeHash);
    }

    constructor(address governance_,address guardian_,Factory factory_,Policy policy_,IRelayNotional oracle_,LQCGaslessProofSettlement proof_,bytes32 proofHash) {
        if(governance_==address(0)||guardian_==address(0)||governance_==guardian_||
            address(factory_).code.length==0||address(policy_).code.length==0||address(oracle_).code.length==0||
            policy_.expectedChainId()!=block.chainid)revert InvalidRequest();
        governance=governance_;
        guardian=guardian_;
        factory=factory_;
        policy=policy_;
        oracle=oracle_;
        oracleCodeHash=address(oracle_).codehash;
        budgetManager=new LQCGaslessBudgetManager();
        costSettlement=new Costs();
        if(address(proof_).code.length==0||address(proof_).codehash!=proofHash||
            address(proof_.relay())!=address(this)||proof_.consensusChain()!=block.chainid)revert InvalidRequest();
        proofSettlement=proof_;
        validation=address(new LQCSponsorValidation());
        validationHash=validation.codehash;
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
        if(address(registry_).code.length==0||address(registry_).codehash!=approvedHash||
            registry_.governance()!=governance)revert InvalidRequest();
        extensions=registry_;
        extensionsHash=approvedHash;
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
        if(settlementHalted||settlementAuthority==address(0)||policy.owner()!=address(this)||policy.executor()!=address(this)||
            address(quotaLink)==address(0)||address(quotaLink).codehash!=quotaLinkHash||!quotaLink.ready())revert Unauthorized();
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
        if(selector==LQCSponsorValidation.prepare.selector){
            if(msg.sender!=address(this)||validation.codehash!=validationHash)revert InvalidRequest();
            // The only self-entry is _prepare's STATICCALL. The static flag propagates through DELEGATECALL.
            (bool valid,bytes memory result)=validation.delegatecall(input);
            if(!valid)assembly ("memory-safe") { revert(add(result,32),mload(result)) }
            return result;
        }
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

    function _prepare(Account.Call[] calldata calls,Account.Authorization calldata auth,bytes calldata executionSignature,
        Sponsorship calldata s,bytes calldata sponsorshipSignature,bool hybrid)
        private view returns(LQCSponsorValidation.Plan memory)
    {
        LQCSponsorValidation.Config memory cfg=LQCSponsorValidation.Config(
            extensions,extensionsHash,extensionsVersion,futuresTarget,dexMinimumUsdE18,serviceRoutes,serviceRoutesHash,
            serviceRoutesVersion,lendingGasless,lendingGaslessHash,lendingBorrowMinimumUsdE18,lendingSupplyMinimumUsdE18,
            oracle,oracleCodeHash,withdrawalMinimumUsdE18,dexGasless,dexGaslessHash);
        (bool ok,bytes memory output)=address(this).staticcall(abi.encodeCall(
            LQCSponsorValidation.prepare,(calls,auth,executionSignature,s,sponsorshipSignature,hybrid,cfg)));
        if(!ok)assembly ("memory-safe") { revert(add(output,32),mload(output)) }
        return abi.decode(output,(LQCSponsorValidation.Plan));
    }

    /// @dev Simulation and execution share this path; reserve the signed ceiling until receipt settlement.
    function sponsor(Account.Call[] calldata calls,Account.Authorization calldata auth,bytes calldata executionSignature,
        Sponsorship calldata s,bytes calldata sponsorshipSignature) external guarded returns(bool success)
    {
        uint256 startGas=gasleft();
        bytes32 hybridHash=hybridAccountHash[s.account];
        bool hybrid=hybridHash!=bytes32(0);
        if(block.chainid!=31337||!hybrid||calls.length!=1||calls[0].to!=s.account||
            bytes4(calls[0].data)!=0x3eba72dd)revert InvalidRequest();
        if(hybrid&&(s.account.codehash!=hybridHash||s.maxGas>16_777_216||s.maxExecutionGas>14_000_000||sponsorshipSignature.length!=0))
            revert InvalidRequest();
        if(paused||settlementHalted||costSettlement.unpricedOuterWei()!=0||policy.owner()!=address(this)||policy.pendingOwner()!=address(0)||policy.executor()!=address(this)||
            s.payer!=msg.sender||s.payer!=tx.origin||(!hybrid&&!factory.isAccount(s.account))||s.policyVersion!=policyVersion)
            revert Unauthorized();
        Account account=Account(payable(s.account));
        LQCSponsorValidation.Plan memory plan=_prepare(calls,auth,executionSignature,s,sponsorshipSignature,hybrid);
        address owner=plan.owner;
        bytes32 digest=plan.digest;
        if(s.maxCost>sponsorRemaining(s.payer))revert BudgetUnavailable();
        if(address(quotaLink)==address(0)||address(quotaLink).codehash!=quotaLinkHash)revert InvalidRequest();
        quotaLink.consumeBudget(owner,s.account,digest,auth.nonce,auth.epoch,s.maxCost,auth.deadline);
        bool emergency=plan.emergency;
        budgetManager.reserveMonthly(digest,s.maxCost,emergency);
        if(emergency){
            policy.authorizeRepayment(owner,plan.target,s.token,s.maxCost);
            if(plan.priority)emit PriorityFuturesReserved(digest,s.maxCost);
            else emit PriorityRepaymentReserved(digest,s.maxCost);
        } else policy.authorizeSponsorship(owner,plan.target,s.token,plan.notional,s.maxCost);
        costSettlement.reserve(digest,s.payer,owner,s.maxCost);
        spent[digest]=true;
        emit SponsorshipReserved(digest,s.account,s.payer,s.maxCost);

        address adapter=plan.resolveFutures?address(serviceRoutes.futures()):plan.adapter;
        if(gasleft()<s.maxExecutionGas+s.maxExecutionGas/63+25_000)revert InvalidRequest();
        bytes memory failure;
        (success,failure)=address(this).call{gas:s.maxExecutionGas}(abi.encodeCall(
            this.executeValidated,(account,calls,auth,executionSignature,s.token,plan.recipient,plan.amount,adapter,plan.context,hybrid?digest:bytes32(0))));
        if(hybrid&&!success)assembly ("memory-safe") { revert(add(failure,32),mload(failure)) }
        if(success)costSettlement.recordSuccess(digest);
        emit SponsoredResult(digest,success,startGas-gasleft(),tx.gasprice);
    }

    function executeValidated(Account account,Account.Call[] calldata calls,Account.Authorization calldata auth,
        bytes calldata signature,address token,address recipient,uint256 amount,address adapter,bytes calldata context,bytes32 hybridBudget) external
    {
        if(msg.sender!=address(this)||unlocked!=2)revert Unauthorized();
        bytes memory before_;
        uint256 fromBefore;
        uint256 toBefore;
        if(adapter!=address(0)){
            if(hybridBudget!=bytes32(0)&&(calls.length!=1||bytes4(calls[0].data)!=0x3eba72dd))revert InvalidRequest();
            before_=IGaslessAccountingAdapter(adapter).capture(context,address(account));
        } else {
            fromBefore=IRelayToken(token).balanceOf(address(account));
            toBefore=IRelayToken(token).balanceOf(recipient);
        }
        if(hybridBudget==bytes32(0)) account.execute(calls,auth,signature);
        else IHybridSponsoredAccount(address(account)).executeSponsored(calls,auth,hybridBudget,signature);
        if(adapter!=address(0)){
            IGaslessAccountingAdapter checker=IGaslessAccountingAdapter(adapter);
            checker.reconcile(context,before_,checker.capture(context,address(account)));
            return;
        }
        if(fromBefore<amount||IRelayToken(token).balanceOf(address(account))!=fromBefore-amount||
            IRelayToken(token).balanceOf(recipient)!=toBefore+amount)revert TransferMismatch();
    }
}
