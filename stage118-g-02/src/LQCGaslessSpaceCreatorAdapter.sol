// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCSmartAccount as Account} from "gasless/src/LQCSmartAccount.sol";
import {LQCAccountFactory as Factory} from "gasless/src/LQCAccountFactory.sol";
import {CreatorSpaceVault as Vault} from "./CreatorSpaceVault.sol";
import {LQCPayoutGate as Gate} from "creator-core/LQCPayoutGate.sol";
import {LQCCreatorQuoteApproval as Approval} from "./LQCCreatorQuoteApproval.sol";
import {IGaslessAccountingAdapter} from "gasless/src/IGaslessAccountingAdapter.sol";
import {ILaunchQuote as Quote,ILaunchAsset as Token} from "gasless/src/LQCGaslessLaunchpadAdapter.sol";

/// @notice Bound Vault executor and read-only Gasless accounting adapter.
contract LQCGaslessSpaceCreatorAdapter is IGaslessAccountingAdapter {
    Vault public immutable vault;
    Factory public immutable factory;
    Quote public immutable quote;
    bytes32 private immutable vaultHash;
    bytes32 private immutable factoryHash;
    bytes32 private immutable quoteHash;
    address public immutable batchOperator;
    uint256 public constant version=2;
    uint256 public constant minimumUsd=10 ether;
    error CreatorClaimUnavailable();
    error CreatorAccountingMismatch();
    struct State {uint256 recipient; uint256 cash; uint256 assigned; uint256 budget; uint256 unpaid; uint256 paid; uint256 nonce; bool done;}

    constructor(Vault vault_,Factory factory_,Quote quote_,address batchOperator_){
        if(address(vault_).code.length==0||address(factory_).code.length==0||address(quote_).code.length==0)
            revert CreatorClaimUnavailable();
        Gate gate=vault_.payoutGate();
        if(address(gate).code.length==0||gate.vault()!=address(vault_)||batchOperator_==address(0)||
            batchOperator_==vault_.approver()||batchOperator_==vault_.activationAuthority()||
            batchOperator_==vault_.treasury()||batchOperator_==vault_.legacyAttestor()||
            batchOperator_==gate.risk()||batchOperator_==gate.guardian()||factory_.isAccount(batchOperator_))
            revert CreatorClaimUnavailable();
        vault=vault_;factory=factory_;quote=quote_;batchOperator=batchOperator_;
        vaultHash=address(vault_).codehash;factoryHash=address(factory_).codehash;quoteHash=address(quote_).codehash;
    }

    function adapter() external view returns(address){return address(this);}

    function claim(Vault.Payout calldata payout,bytes calldata signature) external {
        _check(payout,signature,msg.sender);
        vault.executeApprovedPayout(payout,signature);
    }

    /// @notice The same bound executor handles batch payouts. Each grant still requires the Vault's original checks.
    function pay(Vault.Payout[] calldata requests,bytes[] calldata signatures) external {
        if(msg.sender!=batchOperator||address(factory).codehash!=factoryHash||factory.isAccount(msg.sender)||
            requests.length==0||requests.length>26||
            requests.length!=signatures.length)revert CreatorClaimUnavailable();
        _binding();
        for(uint256 i;i<requests.length;++i) vault.executeApprovedPayout(requests[i],signatures[i]);
    }

    function validate(Account.Call[] calldata calls,address account,uint256 expected)
        external view returns(address token,address target,uint256 amount,uint256 usd,bytes memory context)
    {
        if(expected!=version||calls.length!=1||calls[0].to!=address(this)||calls[0].value!=0||
            calls[0].data.length<4||bytes4(calls[0].data[:4])!=this.claim.selector||address(quote).codehash!=quoteHash)
            revert CreatorClaimUnavailable();
        (Vault.Payout memory payout,bytes memory signature)=abi.decode(calls[0].data[4:],(Vault.Payout,bytes));
        _check(payout,signature,account);
        uint256 at;
        (usd,at)=quote.quoteUsdE18(payout.asset,payout.amount);
        if(usd<minimumUsd||at==0||at>block.timestamp||block.timestamp-at>120)revert CreatorClaimUnavailable();
        return (payout.asset,address(this),payout.amount,usd,abi.encode(payout));
    }

    function creatorApprovalVersion() external pure returns(uint256){return 1;}

    /// @notice Sponsored path. The trusted registry supplies its pinned approval root.
    function validateApproved(Account.Call[] calldata calls,address account,Approval approval)
        external view returns(address token,address target,uint256 amount,uint256 usd,bytes memory context)
    {
        if(calls.length!=1||calls[0].to!=address(this)||calls[0].value!=0||
            calls[0].data.length<4||bytes4(calls[0].data[:4])!=this.claim.selector)
            revert CreatorClaimUnavailable();
        (Vault.Payout memory payout,bytes memory signature)=abi.decode(calls[0].data[4:],(Vault.Payout,bytes));
        _check(payout,signature,account);
        // The reviewed quote validates both source timestamps at execution.
        (usd,)=approval.quoteUsdE18(payout.asset,payout.amount);
        if(usd<minimumUsd)revert CreatorClaimUnavailable();
        return (payout.asset,address(this),payout.amount,usd,abi.encode(payout));
    }

    function _check(Vault.Payout memory p,bytes memory signature,address account) private view {
        _binding();
        if(p.recipient!=account||address(factory).codehash!=factoryHash||
            !factory.isAccount(account))revert CreatorClaimUnavailable();
        // Vault is authoritative for request validity; preserve Adapter failure semantics.
        try vault.previewPayout(p) returns(bytes32 digest,uint256 amount) {
            if(amount!=p.amount||Account(payable(account)).isValidSignature(digest,signature)!=0x1626ba7e)
                revert CreatorClaimUnavailable();
        } catch { revert CreatorClaimUnavailable(); }
    }

    function _binding() private view {
        if(address(vault).codehash!=vaultHash||vault.payoutExecutor()!=address(this)||
            !vault.paymentsEnabled())revert CreatorClaimUnavailable();
        Gate gate=vault.payoutGate();
        if(address(gate).code.length==0||gate.held()||gate.vault()!=address(vault))revert CreatorClaimUnavailable();
    }

    function capture(bytes calldata context,address account) external view returns(bytes memory){
        Vault.Payout memory payout=abi.decode(context,(Vault.Payout));
        _binding();
        if(payout.recipient!=account)revert CreatorClaimUnavailable();
        (uint256 cash,uint256 assigned,uint256 budget,uint256 unpaid,uint256 paid,)=vault.assetReconciliation(payout.asset);
        (,,,,,,bool done)=vault.rewards(payout.id);
        return abi.encode(State(Token(payout.asset).balanceOf(account),cash,assigned,budget,unpaid,paid,
            vault.payoutNonce(account),done));
    }

    function reconcile(bytes calldata context,bytes calldata before_,bytes calldata after_) external pure {
        uint256 n=abi.decode(context,(Vault.Payout)).amount;
        State memory a=abi.decode(before_,(State));State memory b=abi.decode(after_,(State));
        if(a.done||!b.done||b.recipient!=a.recipient+n||a.cash!=b.cash+n||
            a.assigned!=b.assigned+n||a.budget!=b.budget||a.unpaid!=b.unpaid+n||
            b.paid!=a.paid+n||b.nonce!=a.nonce+1)revert CreatorAccountingMismatch();
    }
}
