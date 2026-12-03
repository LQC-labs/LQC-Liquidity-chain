// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LQCReviewedCreatorQuote as Reviewed} from "./LQCReviewedCreatorQuote.sol";

/// @notice Immutable approval root for a single independently reviewed Creator quote.
/// @dev Must itself be pinned by the deployment manifest and sponsor registry.
/// A fresh deployment with arbitrary parameters is NOT a trusted approval root.
contract LQCCreatorQuoteApproval {
    error UnapprovedQuote();
    address public immutable governance;
    Reviewed public immutable quote;
    bytes32 public immutable runtimeHash;
    bytes32 public immutable configurationHash;
    bytes32 public immutable evidence;
    address public immutable asset;
    uint256 public immutable chainId;
    bool public revoked;
    event Revoked();

    constructor(address owner,Reviewed reviewed,bytes32 expectedHash,bytes32 expectedConfig,
        bytes32 expectedEvidence,address token,uint256 chain) {
        if(owner==address(0)||address(reviewed).code.length==0||
           address(reviewed).codehash!=expectedHash||expectedConfig==bytes32(0)||
           expectedEvidence==bytes32(0)||chain!=block.chainid||token.code.length==0||
           reviewed.configurationHash()!=expectedConfig||reviewed.reviewEvidence()!=expectedEvidence||
           reviewed.asset()!=token||reviewed.chainId()!=chain) revert UnapprovedQuote();
        governance=owner;quote=reviewed;runtimeHash=expectedHash;
        configurationHash=expectedConfig;evidence=expectedEvidence;asset=token;chainId=chain;
    }

    function revoke() external {
        if(msg.sender!=governance||revoked)revert UnapprovedQuote();
        revoked=true;emit Revoked();
    }

    function assertApproved(address candidate,address token) public view {
        if(revoked||block.chainid!=chainId||token!=asset||candidate!=address(quote)||
           candidate.codehash!=runtimeHash||quote.configurationHash()!=configurationHash||
           quote.reviewEvidence()!=evidence||quote.asset()!=asset||quote.chainId()!=chainId)
            revert UnapprovedQuote();
    }

    /// @notice ILaunchQuote-compatible fail-closed sponsorship boundary.
    function quoteUsdE18(address token,uint256 amount) external view returns(uint256 usd,uint256 observedAt) {
        assertApproved(address(quote),token);
        return quote.quoteUsdE18(token,amount);
    }
}
