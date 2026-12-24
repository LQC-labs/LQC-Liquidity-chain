const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const request='tuple(address user,address tokenIn,address tokenOut,address recipient,uint256 nonce,uint256 amountIn,uint256 minimum,uint256 close,uint256 deadline)';
export const isIntentUserRoute=(profile,calls)=>calls.length===1&&same(profile.intent?.book,calls[0].to);
export async function verifyIntentUserReceipt(rpc,ethers,profile,calls,account,receipt,success,cap){
    const abi=new ethers.Interface([
        'function open('+request+' request)','function cancel(bytes32 id)',
        'event RequestOpened(bytes32 indexed id,address indexed user)','event RequestCancelled(bytes32 indexed id)',
    ]);
    const tx=abi.parseTransaction({data:calls[0].data});
    const open=tx?.name==='open';
    if(!tx||BigInt(calls[0].value)!==0n||(!open&&tx.name!=='cancel')||
        (open&&(!same(tx.args[0].user,account)||!same(tx.args[0].recipient,account)||tx.args[0].amountIn>BigInt(cap))))
        throw Error('IntentUserRouteMismatch');
    const book=profile.intent.book,at={blockHash:receipt.blockHash,requireCanonical:true};
    const code=await rpc('eth_getCode',[book,at]);
    if(code==='0x'||!same(ethers.keccak256(code),profile.intent.bookRuntimeHash))throw Error('IntentBookRuntimeMismatch');
    const event=abi.getEvent(open?'RequestOpened':'RequestCancelled');
    const logs=receipt.logs.filter(log=>same(log.address,book)&&same(log.topics[0],event.topicHash));
    if(!success){
        if(logs.length)throw Error('UnexpectedIntentUserEvent');
        return;
    }
    const expected=open?ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
        ['uint256','address',request],[profile.chainId,book,tx.args[0]])):tx.args.id;
    const row=logs.length===1?abi.parseLog(logs[0]).args:null;
    if(!row||!same(row.id,expected)||(open&&!same(row.user,account))||logs[0].removed||
        !same(logs[0].transactionHash,receipt.transactionHash)||!same(logs[0].blockHash,receipt.blockHash)||
        BigInt(logs[0].transactionIndex)!==BigInt(receipt.transactionIndex))throw Error('IntentUserReceiptMismatch');
}
