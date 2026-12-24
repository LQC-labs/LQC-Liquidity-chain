const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
export const isCreatorClaim=(profile,calls)=>calls.length===1&&same(profile.creator?.adapter,calls[0].to);
export async function verifyCreatorReceipt(rpc,ethers,profile,calls,account,receipt,success,cap){
    const abi=new ethers.Interface([
        'function claim(tuple(bytes32 id,address asset,address recipient,uint256 amount,uint256 nonce,uint64 deadline),bytes)',
        'event Paid(bytes32 indexed id,address indexed recipient,address indexed asset,uint256 amount)',
    ]);
    const [request,signature]=abi.decodeFunctionData('claim',calls[0].data);
    if(BigInt(calls[0].value)!==0n||!same(request.recipient,account)||request.amount===0n||
        request.amount>BigInt(cap)||signature==='0x')throw Error('CreatorReceiptRequestMismatch');
    const at={blockHash:receipt.blockHash,requireCanonical:true};
    const p=profile.creator;
    const [adapter,vault]=await Promise.all([rpc('eth_getCode',[p.adapter,at]),rpc('eth_getCode',[p.vault,at])]);
    if(adapter==='0x'||vault==='0x'||!same(ethers.keccak256(adapter),p.adapterRuntimeHash)||
        !same(ethers.keccak256(vault),p.vaultRuntimeHash))throw Error('CreatorRuntimeMismatch');
    const logs=receipt.logs.filter(x=>same(x.address,p.vault)&&same(x.topics[0],abi.getEvent('Paid').topicHash));
    if(!success){
        if(logs.length)throw Error('UnexpectedCreatorPayment');
        return;
    }
    const row=logs.length===1?abi.parseLog(logs[0]).args:null;
    if(!row||!same(row.id,request.id)||!same(row.recipient,account)||!same(row.asset,request.asset)||
        row.amount!==request.amount||logs[0].removed||!same(logs[0].transactionHash,receipt.transactionHash)||
        !same(logs[0].blockHash,receipt.blockHash)||BigInt(logs[0].transactionIndex)!==BigInt(receipt.transactionIndex))
        throw Error('CreatorReceiptMismatch');
}
