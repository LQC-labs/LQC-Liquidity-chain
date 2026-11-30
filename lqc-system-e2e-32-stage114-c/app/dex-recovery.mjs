import {createSolverJournal} from '../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs';
import {withRecoveryAnchor,reconcileJournalEntry} from './transaction-recovery.mjs';

const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
export function createDexRecovery(rpc,storage,locks,ethers) {
    const journal=withRecoveryAnchor(createSolverJournal(storage,locks,ethers),rpc);
    const swap=new ethers.Interface([
        'function swapExactInput(bytes32,address,address,uint256,uint256,address,uint256,bytes)',
        'event SwapExecuted(address indexed sender,bytes32 indexed dexId,address indexed recipient,address tokenIn,address tokenOut,uint256 amountIn,uint256 amountOut)',
        'function riskRegistry() view returns(address)',
    ]);
    const token=new ethers.Interface([
        'function approve(address,uint256)','function allowance(address,address) view returns(uint256)',
        'event Transfer(address indexed from,address indexed to,uint256 value)',
        'event Approval(address indexed owner,address indexed spender,uint256 value)',
    ]);
    const risk=new ethers.Interface(['event SwapConsumed(address indexed tokenIn,address indexed tokenOut,uint256 totalAmountIn,uint256 day)',
        'function dailyUsage(address) view returns(uint64 day,uint192 amount)']);
    const scope=wallet=>({chainId:97,wallet,key:'lqc.dex.recovery.v1:97:'+wallet.toLowerCase()});
    const logs=(receipt,contract,abi,event)=>receipt.logs.filter(log=>
        same(log.address,contract)&&same(log.topics?.[0],abi.getEvent(event).topicHash)).map(log=>abi.parseLog(log).args);
    async function verify(row,hash) {
        if(BigInt(await rpc('eth_chainId',[]))!==97n) throw Error('RecoveryChainMismatch');
        const [receipt,tx]=await Promise.all([rpc('eth_getTransactionReceipt',[hash]),rpc('eth_getTransactionByHash',[hash])]);
        if(!receipt) return {status:'PENDING'};
        if(!same(receipt.transactionHash,hash)||!same(tx?.hash,hash)||!same(tx?.from,row.tx.from)||
            !same(tx.to,row.tx.to)||!same(tx.input,row.tx.data)||!same(tx.blockHash,receipt.blockHash)||
            BigInt(tx.nonce)!==BigInt(row.tx.nonce)||BigInt(tx.value)!==BigInt(row.tx.value??0)) throw Error('TransactionMismatch');
        const [block,head]=await Promise.all([
            rpc('eth_getBlockByNumber',[receipt.blockNumber,false]),rpc('eth_getBlockByNumber',['finalized',false])
        ]);
        if(!head?.hash||!same(block?.hash,receipt.blockHash)||
            !same(block.transactions?.[Number(BigInt(receipt.transactionIndex))],hash)) throw Error('ReceiptBlockMismatch');
        if(BigInt(head.number)<BigInt(receipt.blockNumber)) return {status:'PENDING'};
        if(receipt.status==='0x0') return {status:'FAILED'};
        if(receipt.status!=='0x1') throw Error('UnknownReceiptStatus');
        const at={blockHash:receipt.blockHash,requireCanonical:true};
        if(row.action==='approve') {
            const [spender,amount]=token.decodeFunctionData('approve',row.tx.data);
            const matching=logs(receipt,row.tx.to,token,'Approval').filter(log=>
                same(log.owner,row.tx.from)&&same(log.spender,spender)&&log.value===amount);
            const [allowance]=token.decodeFunctionResult('allowance',await rpc('eth_call',[{to:row.tx.to,
                data:token.encodeFunctionData('allowance',[row.tx.from,spender])},at]));
            if(matching.length!==1||allowance!==amount) throw Error('ApprovalLedgerMismatch');
        } else {
            const [dexId,input,output,amount,minimum,recipient]=swap.decodeFunctionData('swapExactInput',row.tx.data);
            const events=logs(receipt,row.tx.to,swap,'SwapExecuted');
            const [event]=events;
            if(events.length!==1||!same(event.sender,row.tx.from)||!same(event.dexId,dexId)||!same(event.recipient,recipient)||
                !same(event.tokenIn,input)||!same(event.tokenOut,output)||event.amountIn!==amount||event.amountOut<minimum)
                throw Error('SwapEventMismatch');
            const transfersIn=logs(receipt,input,token,'Transfer').filter(log=>same(log.from,row.tx.from)&&same(log.to,row.tx.to));
            const transfersOut=logs(receipt,output,token,'Transfer').filter(log=>same(log.to,recipient));
            const total=transfers=>transfers.reduce((sum,log)=>sum+log.value,0n);
            const [registry]=swap.decodeFunctionResult('riskRegistry',await rpc('eth_call',[{to:row.tx.to,
                data:swap.encodeFunctionData('riskRegistry')},at]));
            const consumption=logs(receipt,registry,risk,'SwapConsumed');
            const [day,used]=risk.decodeFunctionResult('dailyUsage',await rpc('eth_call',[{to:registry,
                data:risk.encodeFunctionData('dailyUsage',[input])},at]));
            if(total(transfersIn)!==amount||total(transfersOut)!==event.amountOut||consumption.length!==1||
                !same(consumption[0].tokenIn,input)||!same(consumption[0].tokenOut,output)||consumption[0].totalAmountIn!==amount||day!==consumption[0].day||used<amount)
                throw Error('SwapLedgerMismatch');
        }
        return {status:'CONFIRMED'};
    }
    return {
        async submit(tx,send) {
            const walletScope=scope(tx.from);
            const action=tx.data.slice(0,10)===token.getFunction('approve').selector?'approve':'swap';
            const requestId=ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(['address','uint256','bytes'],[tx.to,tx.nonce,tx.data]));
            return journal.submit({...walletScope,book:tx.to},{tx,action,requestId,chainId:97,nonce:String(BigInt(tx.nonce))},send,
                previous=>verify(previous,previous.hash));
        },
        async recover(wallet) {
            if(BigInt(await rpc('eth_chainId',[]))!==97n) throw Error('RecoveryChainMismatch');
            const walletScope=scope(wallet);
            const row=journal.read(walletScope).findLast(entry=>!entry.finalized&&!entry.rejected);
            if(!row) return null;
            return reconcileJournalEntry({rpc,journal,scope:walletScope,row,verify:hash=>verify(row,hash)});
        },
    };
}
