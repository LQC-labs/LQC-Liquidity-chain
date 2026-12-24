// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IGaslessAccountingAdapter} from "./IGaslessAccountingAdapter.sol";

interface IFuturesGaslessRegistry {
    function markets(uint256) external view returns(bytes32,address,address,address,uint32,uint32,bool);
    function marketMode(uint256) external view returns(uint8);
    function wrapperNominationVersion(uint256) external view returns(uint256);
    function isRecoveryOracleApproved(uint256) external view returns(bool);
}
interface IFuturesVaultSnapshot {
    function engine() external view returns(address);
    function lockedBalance(address,address) external view returns(uint256);
    function totalAccounted(address) external view returns(uint256);
}
interface IFuturesCollateralSnapshot {
    function balanceOf(address account) external view returns(uint256);
}
interface IFuturesGaslessEngine {
    struct Request {
        address user;
        uint256 marketId;
        uint8 action;
        uint256 sizeUsd;
        uint256 margin;
        bool isLong;
        uint256 priceLimit;
        uint256 positionId;
        uint256 deadline;
        uint256 nonce;
    }
    function vault() external view returns(IFuturesVaultSnapshot);
    function registry() external view returns(IFuturesGaslessRegistry);
    function positions(address,uint256) external view returns(uint256,uint256,uint256,bool,bool);
    function openInterestUsd(uint256) external view returns(uint256);
    function actionNonces(address) external view returns(uint256);
    function positionIds(address,uint256) external view returns(uint256);
    function executeAuthorizedPositionActionWithProof(Request calldata,bytes calldata,bytes calldata) external payable;
}
interface IFuturesGaslessOracle {
    function requiresSessionProof() external view returns(bool);
}
interface IFuturesMarginQuote {
    function quoteUsdE18(address,uint256) external view returns(uint256,uint256);
}

/// @notice Validates proof-bound Futures calls. Price authentication remains with the Engine and Session.
contract LQCGaslessFuturesAdapter is IGaslessAccountingAdapter {
    IFuturesGaslessEngine public immutable engine;
    IFuturesGaslessRegistry public immutable registry;
    IFuturesGaslessOracle public immutable session;
    IFuturesMarginQuote public immutable quote;
    uint256 public immutable market;
    IFuturesVaultSnapshot public immutable vault;
    bytes32 private immutable vaultHash;
    bytes32 private immutable engineHash;
    bytes32 private immutable registryHash;
    bytes32 private immutable sessionHash;
    bytes32 private immutable quoteHash;

    struct State {uint256 margin; uint256 size; uint256 nonce; uint256 openInterest; uint256 locked; uint256 custody; bool isLong; bool open;}
    error InvalidFuturesOrder();
    error OfficialSessionUnavailable();

    constructor(IFuturesGaslessEngine engine_,IFuturesGaslessOracle session_,IFuturesMarginQuote quote_,uint256 market_) {
        IFuturesGaslessRegistry registry_=engine_.registry();
        if(address(engine_).code.length==0||address(registry_).code.length==0||
            address(session_).code.length==0||address(quote_).code.length==0)
            revert OfficialSessionUnavailable();
        IFuturesVaultSnapshot vault_=engine_.vault();
        if(address(vault_).code.length==0)revert OfficialSessionUnavailable();
        vault=vault_;vaultHash=address(vault_).codehash;
        engine=engine_;registry=registry_;session=session_;quote=quote_;market=market_;
        engineHash=address(engine_).codehash;registryHash=address(registry_).codehash;
        sessionHash=address(session_).codehash;quoteHash=address(quote_).codehash;
    }

    function validate(address target,uint256 value,bytes calldata data,address account,uint256 deadline)
        external view returns(address collateral,uint256 marginUsd,bool priority)
    {
        if(target!=address(engine)||value!=0||data.length<4||
            bytes4(data[:4])!=IFuturesGaslessEngine.executeAuthorizedPositionActionWithProof.selector)
            revert InvalidFuturesOrder();
        (IFuturesGaslessEngine.Request memory r,bytes memory signature,bytes memory proof)=
            abi.decode(data[4:],(IFuturesGaslessEngine.Request,bytes,bytes));
        if(r.user!=account||r.marketId!=market||r.deadline<block.timestamp||r.deadline>deadline||
            r.sizeUsd==0||r.priceLimit==0||signature.length==0||proof.length==0||r.action>5)
            revert InvalidFuturesOrder();
        collateral=_verifiedCollateral(r.action==0||r.action>=3);
        if(r.action==5&&engine.positionIds(account,market)==0)revert InvalidFuturesOrder();
        if(r.nonce!=engine.actionNonces(account)||r.positionId!=engine.positionIds(account,market))revert InvalidFuturesOrder();
        (,uint256 size,,,bool open)=engine.positions(account,market);
        if(r.action==0||r.action>=3){
            if((r.action==0?open:!open)||r.margin==0||address(quote).codehash!=quoteHash)revert InvalidFuturesOrder();
            uint256 observed;
            (marginUsd,observed)=quote.quoteUsdE18(collateral,r.margin);
            if(((r.action==0||r.action==5)&&marginUsd<20 ether)||observed==0||observed>block.timestamp||block.timestamp-observed>120)
                revert InvalidFuturesOrder();
        } else {
            if(!open||r.margin!=0||r.isLong||r.sizeUsd>size||(r.action==2&&r.sizeUsd!=size))
                revert InvalidFuturesOrder();
            priority=true;
        }
    }

    function snapshot(address account) external view returns(State memory s){
        (s.margin,s.size,,s.isLong,s.open)=engine.positions(account,market);
        s.nonce=engine.actionNonces(account);
        s.openInterest=engine.openInterestUsd(market);
        (,,address collateral,,,,)=registry.markets(market);
        s.locked=vault.lockedBalance(account,collateral);
        s.custody=IFuturesCollateralSnapshot(collateral).balanceOf(address(vault));
        if(s.custody<vault.totalAccounted(collateral))revert InvalidFuturesOrder();
    }

    function verify(bytes calldata data,State calldata before_,State calldata after_) external pure {
        (IFuturesGaslessEngine.Request memory r,,)=abi.decode(data[4:],(IFuturesGaslessEngine.Request,bytes,bytes));
        if(after_.nonce!=before_.nonce+1||after_.custody!=before_.custody||
            after_.locked+before_.margin!=before_.locked+after_.margin)revert InvalidFuturesOrder();
        uint256 expectedSize=before_.size;
        uint256 expectedOi=before_.openInterest;
        if(r.action==0||r.action==5){
            expectedSize+=r.sizeUsd;
            expectedOi+=r.sizeUsd;
            if(after_.isLong!=r.isLong||after_.margin!=before_.margin+r.margin)revert InvalidFuturesOrder();
        } else if(r.action==1||r.action==2){
            expectedSize-=r.sizeUsd;
            expectedOi-=r.sizeUsd;
            uint256 release=before_.margin*r.sizeUsd/before_.size;
            if(after_.margin!=before_.margin-release)revert InvalidFuturesOrder();
        } else if(r.action==3){
            if(after_.margin!=before_.margin+r.margin)revert InvalidFuturesOrder();
        } else if(before_.margin!=after_.margin+r.margin)revert InvalidFuturesOrder();
        if(after_.size!=expectedSize||after_.openInterest!=expectedOi||after_.open!=(expectedSize!=0))
            revert InvalidFuturesOrder();
    }

    function _verifiedCollateral(bool opening) private view returns(address collateral){
        if(address(vault).codehash!=vaultHash||vault.engine()!=address(engine)||address(engine).codehash!=engineHash||address(registry).codehash!=registryHash||
            address(session).codehash!=sessionHash||address(engine.registry())!=address(registry))
            revert OfficialSessionUnavailable();
        address wrapper;
        bool active;
        (,,collateral,wrapper,,,active)=registry.markets(market);
        uint8 mode=registry.marketMode(market);
        if(wrapper!=address(session)||collateral==address(0)||mode>1||(opening&&(!active||mode!=0))||
            registry.wrapperNominationVersion(market)==0||!registry.isRecoveryOracleApproved(market)||
            !session.requiresSessionProof())revert OfficialSessionUnavailable();
    }

    function capture(bytes calldata,address account) external view returns(bytes memory) {
        return abi.encode(this.snapshot(account));
    }
    function reconcile(bytes calldata context,bytes calldata before_,bytes calldata after_) external view {
        this.verify(context,abi.decode(before_,(State)),abi.decode(after_,(State)));
    }
}
