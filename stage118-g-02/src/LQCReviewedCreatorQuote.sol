// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LQCCreatorPriceGuard as Guard} from "./LQCCreatorPriceGuard.sol";
import {LQCCreatorAuthenticatedFeedAdapter as Feed} from "./LQCCreatorAuthenticatedFeedAdapter.sol";
import {LQCTimeGuard as Time} from "./LQCTimeGuard.sol";

/// @notice Immutable reviewed quote boundary, compatible with ILaunchQuote.
/// @dev Approval must be anchored by independently reviewed hashes in deployment/registry policy.
/// This contract alone cannot certify the identity or independence of data providers.
contract LQCReviewedCreatorQuote {
    error InvalidBinding();
    Guard public immutable guard;
    bytes32 public immutable guardHash;
    address public immutable asset;
    uint256 public immutable chainId;
    bytes32 public immutable reviewEvidence;
    bytes32 public immutable configurationHash;

    struct Approval {
        address guardAddress;
        bytes32 guardRuntimeHash;
        address token;
        uint256 chain;
        address primaryAdapter;
        bytes32 primaryRuntimeHash;
        bytes32 primaryConfigHash;
        address witnessAdapter;
        bytes32 witnessRuntimeHash;
        bytes32 witnessConfigHash;
        bytes32 evidence;
    }

    constructor(Approval memory a) {
        if(a.chain!=block.chainid||a.guardAddress.code.length==0||
           a.guardAddress.codehash!=a.guardRuntimeHash||a.token.code.length==0||
           a.evidence==bytes32(0)||a.primaryAdapter==a.witnessAdapter||
           a.primaryAdapter.code.length==0||a.witnessAdapter.code.length==0||
           a.primaryAdapter.codehash!=a.primaryRuntimeHash||
           a.witnessAdapter.codehash!=a.witnessRuntimeHash||
           a.primaryConfigHash==bytes32(0)||a.witnessConfigHash==bytes32(0))revert InvalidBinding();
        Guard g=Guard(a.guardAddress);
        if(g.asset()!=a.token||g.expectedChain()!=a.chain||
           address(g.primary())!=a.primaryAdapter||address(g.witness())!=a.witnessAdapter||
           g.primaryCodeHash()!=a.primaryRuntimeHash||g.witnessCodeHash()!=a.witnessRuntimeHash||
           g.primaryConfigHash()!=a.primaryConfigHash||g.witnessConfigHash()!=a.witnessConfigHash||
           g.maxAge()==0||g.maxAge()>120||g.maxSkew()>30||g.maxDeviationBps()>500)revert InvalidBinding();
        Feed p=Feed(a.primaryAdapter); Feed w=Feed(a.witnessAdapter);
        if(p.asset()!=a.token||w.asset()!=a.token||p.chainId()!=a.chain||w.chainId()!=a.chain||
           p.assetDecimals()!=g.assetDecimals()||w.assetDecimals()!=g.assetDecimals()||
           p.feedId()!=g.primaryFeed()||w.feedId()!=g.witnessFeed()||
           p.configurationHash()!=a.primaryConfigHash||w.configurationHash()!=a.witnessConfigHash)
            revert InvalidBinding();
        address ps=p.source();address ws=w.source();address pu=p.underlying();address wu=w.underlying();
        if(ps==address(0)||ws==address(0)||ps==ws||ps==wu||ws==pu||
           (pu!=address(0)&&pu==wu))revert InvalidBinding();
        guard=g;guardHash=a.guardRuntimeHash;asset=a.token;chainId=a.chain;reviewEvidence=a.evidence;
        configurationHash=keccak256(abi.encode(a));
    }

    function quoteUsdE18(address token,uint256 amount) external view returns(uint256 usd,uint256 observedAt) {
        if(block.chainid!=chainId||token!=asset||address(guard).codehash!=guardHash)revert InvalidBinding();
        (usd,observedAt)=guard.quoteUsdE18(token,amount);
        // Defense in depth at this boundary; does not replace either source's freshness check.
        if(!Time.fresh(observedAt,block.timestamp,guard.maxAge())||usd==0)revert InvalidBinding();
    }
}
