// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LendingReserveRevenueProof} from "./LendingReserveRevenueProof.sol";
import {ILQCLendingMarkets} from "./LQCLendingCore.sol";

interface IFreshLendingCore {
    function registry() external view returns(address);
    function interestIndex() external view returns(address);
    function firstRevenueBlock(bytes32 market) external view returns(uint256);
}
interface IBoundIndex {
    function core() external view returns(address);
}
interface IMarketIdentity {
    function marketId(address collateral,address debt) external view returns(bytes32);
}

/// @notice Proof boundary for a separately approved fresh market; no migration or custody.
contract FreshMarketRevenueProof is LendingReserveRevenueProof {
    struct FreshScope {
        address index;
        address registry;
        address collateral;
        uint256 coreDeploymentBlock;
        bytes32 coreDeploymentBlockHash;
        uint256 firstRevenueBlock;
    }
    address public immutable index;
    address public immutable marketRegistry;
    address public immutable collateral;
    bytes32 public immutable indexHash;
    bytes32 public immutable marketRegistryHash;
    uint256 public immutable coreDeploymentBlock;
    bytes32 public immutable coreDeploymentBlockHash;
    uint256 public immutable firstRevenueBlock;

    constructor(address lending,bytes32 lendingHash,uint256 chain,bytes32 evidence,uint256 depth,
        bytes32 market_,address token_,address treasury_,uint256 project_,FreshScope memory scope)
        LendingReserveRevenueProof(lending,lendingHash,chain,evidence,depth,market_,token_,treasury_,project_) {
        if(scope.coreDeploymentBlock>=block.number||scope.coreDeploymentBlockHash==0||
          blockhash(scope.coreDeploymentBlock)!=scope.coreDeploymentBlockHash||scope.firstRevenueBlock<=block.number||
          scope.index.code.length==0||scope.registry.code.length==0||scope.collateral.code.length==0)
            revert InvalidRevenueProof();
        index=scope.index;
        marketRegistry=scope.registry;
        collateral=scope.collateral;
        indexHash=scope.index.codehash;
        marketRegistryHash=scope.registry.codehash;
        coreDeploymentBlock=scope.coreDeploymentBlock;
        coreDeploymentBlockHash=scope.coreDeploymentBlockHash;
        firstRevenueBlock=scope.firstRevenueBlock;
        _checkBinding();
    }

    function _checkBinding() private view {
        if(index.codehash!=indexHash||marketRegistry.codehash!=marketRegistryHash||
           IFreshLendingCore(source).interestIndex()!=index||
           IFreshLendingCore(source).registry()!=marketRegistry||IBoundIndex(index).core()!=source||
           IFreshLendingCore(source).firstRevenueBlock(market)!=firstRevenueBlock||
           IMarketIdentity(marketRegistry).marketId(collateral,token)!=market)revert InvalidRevenueProof();
        ILQCLendingMarkets.MarketConfig memory config=ILQCLendingMarkets(marketRegistry).getMarket(market);
        if(config.collateralAsset!=collateral||config.debtAsset!=token)revert InvalidRevenueProof();
    }

    function _checkScope(uint256 height) internal view override {
        if(height<firstRevenueBlock)revert InvalidRevenueProof();
        _checkBinding();
    }
}
