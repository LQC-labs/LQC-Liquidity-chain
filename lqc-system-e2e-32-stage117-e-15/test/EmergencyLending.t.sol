// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCAccountFactory as Factory} from "../src/LQCAccountFactory.sol";
import {LQCSmartAccount as Account} from "../src/LQCSmartAccount.sol";
import {LQCSponsoredRelay as Relay,IRelayNotional,INativeUsdQuote} from "../src/LQCSponsoredRelay.sol";
import {LQCGaslessPolicy as Policy} from "../src/LQCGaslessPolicy.sol";
import {LQCGaslessLendingAdapter as Adapter} from "../src/LQCGaslessLendingAdapter.sol";
import {IDexGaslessQuote} from "../src/LQCGaslessDexAdapter.sol";
import {LQCLendingCore as Core} from "../src/lending/LQCLendingCore.sol";
import {LQCLendingMarketRegistry as Registry} from "../src/lending/LQCLendingMarketRegistry.sol";
import {LQCLendingInterestIndex as Index} from "../src/lending/LQCLendingInterestIndex.sol";
import {LQCInterestRateModel as Rate} from "../src/lending/LQCInterestRateModel.sol";
import {LQCLiquidationEngine as Engine} from "../src/lending/LQCLiquidationEngine.sol";
import {LQCOracleManager as Oracle} from "../src/lending/LQCOracleManager.sol";
import {LQCTestnetPriceFeed as Feed} from "../src/lending/LQCTestnetPriceFeed.sol";
import {MockERC20 as Token} from "./MockERC20.sol";

interface Vm {
    function addr(uint256) external returns(address);
    function sign(uint256,bytes32) external returns(uint8,bytes32,bytes32);
    function prank(address,address) external;
    function expectRevert(bytes4) external;
    function warp(uint256) external;
    function roll(uint256) external;
    function chainId(uint256) external;
    function txGasPrice(uint256) external;
}

contract QuoteFixture is IRelayNotional,IDexGaslessQuote,INativeUsdQuote {
    bool public stale;
    function age() external {stale=true;}
    function nativeUsdE18() external view returns(uint256,uint256){return (40_000_000_000_000 ether,block.timestamp);}
    function quoteUsdE18(address,uint256 amount) external view override(IRelayNotional,IDexGaslessQuote)
        returns(uint256,uint256)
    { return (amount,stale?block.timestamp-121:block.timestamp); }
}

contract EmergencyLendingTest {
    Vm constant vm=Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant PAYER=address(0xa01);
    address constant GUARDIAN=address(0xa02);
    address constant ATTESTOR=address(0xa03);
    uint256 constant GAS=1_500_000;
    Relay relay;
    Account account;
    Core core;
    Registry registry;
    Token debt;
    Token collateral;
    QuoteFixture quote;
    bytes32 market;

    function setUp() external {
        vm.chainId(97);vm.warp(1000);vm.roll(100);vm.txGasPrice(1);
        debt=new Token("Debt","DEBT");
        collateral=new Token("Collateral","COL");
        Oracle oracle=new Oracle(address(this),GUARDIAN);
        _feed(oracle,address(debt));
        _feed(oracle,address(collateral));
        registry=new Registry(address(this),GUARDIAN,address(oracle));
        market=registry.configureMarket(Registry.MarketConfig(address(collateral),address(debt),18,18,5000,
            7000,500,5_000 ether,2_000 ether,1 ether,true));
        Rate rate=new Rate(address(this),GUARDIAN);
        rate.configureRate(market,Rate.RateConfig(200,800,9000,8000,1000,true));
        Index index=new Index(address(this),address(rate));
        index.initializeMarket(market);
        core=new Core(address(this),address(registry),address(index));
        index.setCore(address(core));
        core.setLiquidationEngine(address(new Engine(address(core))));
        debt.mint(address(this),1_000 ether);
        debt.approve(address(core),1_000 ether);
        core.supplyLiquidity(market,1_000 ether);

        Factory factory=new Factory();
        account=Account(payable(factory.create(vm.addr(1),address(0),address(0),bytes32(0))));
        Policy policy=new Policy(address(this),GUARDIAN,97,1 ether,GAS,GAS*12,5);
        quote=new QuoteFixture();
        relay=new Relay(address(this),GUARDIAN,factory,policy,quote);
        policy.beginOwnershipTransfer(address(relay));
        relay.acceptPolicy();
        relay.setToken(address(debt),true);
        relay.setToken(address(collateral),true);
        relay.setSponsor(PAYER,GAS*12);
        relay.setSettlementAuthority(ATTESTOR);
        relay.setMonthlyPolicy(quote,1_000 ether,100 ether,50 ether);
        relay.setLendingGasless(new Adapter(core,quote,market),20 ether,50 ether);
        relay.resume();
        collateral.mint(address(account),300 ether);
        debt.mint(address(account),100 ether);
    }

    function _feed(Oracle oracle,address token) private {
        oracle.configureAsset(token,address(new Feed(address(this),8,1e8)),address(new Feed(address(this),8,1e8)),3600,200);
    }

    function _sign(bytes32 digest) private returns(bytes memory) {
        (uint8 v,bytes32 r,bytes32 s)=vm.sign(1,digest);
        return abi.encodePacked(r,s,v);
    }

    function _pull(Token asset,uint256 amount,bytes memory operation) private view returns(Account.Call[] memory calls) {
        calls=new Account.Call[](3);
        calls[0]=Account.Call(address(asset),0,abi.encodeCall(asset.approve,(address(core),amount)));
        calls[1]=Account.Call(address(core),0,operation);
        calls[2]=Account.Call(address(asset),0,abi.encodeCall(asset.approve,(address(core),0)));
    }

    function _borrow(uint256 amount,address recipient) private view returns(Account.Call[] memory calls) {
        calls=new Account.Call[](1);
        calls[0]=Account.Call(address(core),0,abi.encodeCall(core.borrow,(market,amount,recipient)));
    }

    function _send(Account.Call[] memory calls,Token token,bytes4 fail) private returns(bool ok,bytes32 signedDigest) {
        Account.Authorization memory auth=Account.Authorization(account.callsHash(calls),address(relay),account.nonce(),
            account.epoch(),block.timestamp+50,1);
        bytes32 digest=account.executionDigest(auth);
        bytes memory signature=_sign(digest);
        Relay.Sponsorship memory sponsor=Relay.Sponsorship(address(account),PAYER,address(token),1_000 ether,
            digest,keccak256(signature),1_000_000,GAS,1,GAS,relay.policyVersion());
        signedDigest=relay.sponsorshipDigest(sponsor);
        bytes memory signedSponsor=_sign(account.signatureDigest(signedDigest));
        if(fail!=bytes4(0))vm.expectRevert(fail);
        vm.prank(PAYER,PAYER);
        ok=relay.sponsor(calls,auth,signature,sponsor,signedSponsor);
    }

    function _deposit(uint256 amount,bytes4 fail) private returns(bool ok) {
        (ok,)=_send(_pull(collateral,amount,abi.encodeCall(core.depositCollateral,(market,amount))),collateral,fail);
    }


    function testOnlyRepayUsesEmergencyAndOwnGasRemainsAfterExhaustion() external {
        require(_deposit(200 ether,0));
        (bool borrowed,)=_send(_borrow(50 ether,address(account)),debt,0);
        require(borrowed);
        require(relay.budgetManager().pendingEmergencyUsdE18()==0);
        uint256 amount=1 ether;
        Account.Call[] memory repay=_pull(debt,amount,abi.encodeCall(core.repay,(market,amount,address(account))));
        (bool paid,)=_send(repay,debt,0);
        require(paid&&relay.budgetManager().pendingEmergencyUsdE18()==60 ether);
        _send(repay,debt,Relay.MonthlyBudgetUnavailable.selector);
        uint256 nonce=account.nonce();
        address owner=vm.addr(1);
        Account.Authorization memory auth=Account.Authorization(account.callsHash(repay),owner,nonce,
            account.epoch(),1050,1);
        bytes memory sig=_sign(account.executionDigest(auth));
        vm.prank(owner,owner);
        account.execute(repay,auth,sig);
        require(account.nonce()==nonce+1&&core.debtOf(market,address(account))==48 ether);
        require(relay.budgetManager().pendingEmergencyUsdE18()==60 ether);
    }
}
