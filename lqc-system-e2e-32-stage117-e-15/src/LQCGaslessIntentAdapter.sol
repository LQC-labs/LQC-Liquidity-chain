// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCSmartAccount as Account} from "./LQCSmartAccount.sol";
import {LQCSolverQuoteBook as Book} from "./intent-v1/LQCSolverQuoteBook.sol";
import {IGaslessAccountingAdapter} from "./IGaslessAccountingAdapter.sol";
import {ILaunchQuote as Quote,ILaunchAsset as Token} from "./LQCGaslessLaunchpadAdapter.sol";

/// @notice User-only budget route for QuoteBook open and cancel.
/// Solver bids, selection and execution have no sponsored route in this module.
contract LQCGaslessIntentAdapter is IGaslessAccountingAdapter {
    Book public immutable book;
    Quote public immutable quote;
    bytes32 private immutable bookHash;
    bytes32 private immutable quoteHash;
    uint256 public constant version=1;
    error InvalidIntentRoute();
    error IntentAccountingMismatch();
    struct Context {bytes32 id; bool cancel; address token;}
    struct State {uint256 balance; uint256 custody; address user; bool cancelled; uint256 reserved; bytes32 consumed;}

    constructor(Book book_,Quote quote_) {
        if(address(book_).code.length==0||address(quote_).code.length==0)revert InvalidIntentRoute();
        book=book_;quote=quote_;
        bookHash=address(book_).codehash;quoteHash=address(quote_).codehash;
    }

    function adapter() external view returns(address){return address(this);}

    function validate(Account.Call[] calldata calls,address account,uint256 expected)
        external view returns(address token,address target,uint256 amount,uint256 usd,bytes memory context)
    {
        if(expected!=version||calls.length!=1||calls[0].to!=address(book)||calls[0].value!=0||
            address(book).codehash!=bookHash||address(quote).codehash!=quoteHash||calls[0].data.length<4)
            revert InvalidIntentRoute();
        bytes calldata data=calls[0].data;
        Book.Request memory r;
        bytes32 id;
        bool cancel;
        if(bytes4(data[:4])==Book.open.selector&&data.length==292){
            r=abi.decode(data[4:],(Book.Request));
            id=keccak256(abi.encode(block.chainid,address(book),r));
            if(r.close<=block.timestamp||r.close>=r.deadline||book.phase(id)!=Book.Phase.Missing)
                revert InvalidIntentRoute();
        } else if(bytes4(data[:4])==Book.cancel.selector&&data.length==36){
            cancel=true;id=abi.decode(data[4:],(bytes32));r=book.requestDetails(id);
            Book.Phase phase=book.phase(id);
            if(phase!=Book.Phase.Open&&phase!=Book.Phase.AwaitingSelection&&phase!=Book.Phase.Selected&&
                phase!=Book.Phase.Expired)revert InvalidIntentRoute();
        } else revert InvalidIntentRoute();

        if(r.user!=account||r.recipient!=account||r.tokenIn!=book.stablecoin()||
            r.tokenOut==r.tokenIn||r.tokenOut.code.length==0||r.amountIn==0||r.minimum==0)
            revert InvalidIntentRoute();
        uint256 at;
        (usd,at)=quote.quoteUsdE18(r.tokenIn,r.amountIn);
        if(usd==0||at==0||at>block.timestamp||block.timestamp-at>120)revert InvalidIntentRoute();
        return (r.tokenIn,address(book),r.amountIn,usd,abi.encode(Context(id,cancel,r.tokenIn)));
    }

    function capture(bytes calldata context,address account) external view returns(bytes memory){
        Context memory c=abi.decode(context,(Context));
        Book.Request memory r=book.requestDetails(c.id);
        return abi.encode(State(Token(c.token).balanceOf(account),Token(c.token).balanceOf(address(book.hub().escrow())),
            r.user,book.cancelled(c.id),book.assignments().reservedExposure(book.selectedIntent(c.id)),
            book.hub().escrow().intentForNonce(account,r.nonce)));
    }
    function reconcile(bytes calldata context,bytes calldata before_,bytes calldata after_) external pure {
        Context memory c=abi.decode(context,(Context));
        State memory a=abi.decode(before_,(State));State memory b=abi.decode(after_,(State));
        if(a.balance!=b.balance||a.custody!=b.custody||b.consumed!=bytes32(0)||
            (c.cancel?(a.user!=b.user||a.cancelled||!b.cancelled||b.reserved!=0):
                (a.user!=address(0)||b.user==address(0)||b.cancelled||b.reserved!=0)))
            revert IntentAccountingMismatch();
    }
}
