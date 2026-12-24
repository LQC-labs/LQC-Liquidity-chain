import {createIntentActions} from './intent-actions.mjs';
import {createServiceSdk} from '../../lqc-system-e2e-32-stage114-a/app/service-sdk.mjs';
import {journalScope} from '../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs';
import {recoveryAnchor} from '../../lqc-system-e2e-32-stage107-candidate/app/solver-autorecovery.mjs';
import {ORDER,ROUTE} from '../../lqc-system-e2e-32-stage107-candidate/app/signed-intent-order.mjs';
import {readSettlementResult} from '../../lqc-system-e2e-32-stage107-candidate/app/settlement-result.mjs';

const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
export function createSolverSubmissions(provider,profile,journal,ethers) {
    const actions=createIntentActions(provider,profile,ethers);
    const rpc=(method,params)=>provider.request({method,params});
    const sdk=createServiceSdk(rpc,ethers);
    const bidAbi=new ethers.Interface([
        'function submit(bytes32,tuple(bytes32,address,uint256,uint256,uint256,bytes))',
        'event BidSubmitted(bytes32 indexed requestId,address indexed solver,uint256 guaranteedOut,uint256 expiry)',
        'event WinnerSelected(bytes32 indexed requestId,bytes32 indexed intentHash,address indexed solver,bytes32 quoteHash,uint256 guaranteedOut)'
    ]);
    const settlementAbi=new ethers.Interface([`function execute(${ORDER},${ROUTE},bytes)`]);
    const scope=async action=>{
        if(!['bid','select','settle'].includes(action)) throw Error('UnsupportedAction');
        const wallet=await journalScope(provider,profile,ethers);
        return {...wallet,book:action==='settle'?profile.hub:profile.quoteBook,key:wallet.key+':solver:'+action};
    };
    async function prepare(action,id,input) {
        const connection=await sdk.state('intent');
        if(!connection.ready) throw Error('ServiceUnavailable: intent');
        return actions.prepare(action,id,input);
    }
    async function verify(row,hash) {
        if(!ethers.isHexString(hash,32)) throw Error('TransactionHashRequired');
        const [tx,receipt]=await Promise.all([rpc('eth_getTransactionByHash',[hash]),rpc('eth_getTransactionReceipt',[hash])]);
        if(!receipt) return {status:'PENDING'};
        if(!same(receipt.transactionHash,hash)||!same(tx?.hash,hash)||!same(tx?.from,row.tx.from)||
            !same(tx?.to,row.tx.to)||!same(tx?.input,row.tx.data)||BigInt(tx.value)!==0n||BigInt(tx.nonce)!==BigInt(row.tx.nonce)||
            !same(receipt.blockHash,tx.blockHash)||BigInt(receipt.blockNumber)!==BigInt(tx.blockNumber)) throw Error('TransactionMismatch');
        const [head,block]=await Promise.all([
            rpc('eth_getBlockByNumber',['finalized',false]),rpc('eth_getBlockByNumber',[receipt.blockNumber,false])
        ]);
        if(!head?.hash||!block?.hash||!same(block.hash,receipt.blockHash)||
            !same(block.transactions?.[Number(BigInt(receipt.transactionIndex))],hash)) throw Error('ReceiptBlockMismatch');
        if(BigInt(head.number)<BigInt(receipt.blockNumber)) return {status:'PENDING'};
        if(row.anchor) {
            const saved=await rpc('eth_getBlockByNumber',[row.anchor.number,false]);
            if(!same(saved?.hash,row.anchor.hash)||BigInt(receipt.blockNumber)<BigInt(row.anchor.number)) throw Error('RecoveryAnchorMismatch');
        }
        if(receipt.status==='0x0') return {status:'FAILED'};
        if(receipt.status!=='0x1') throw Error('UnknownReceiptStatus');
        if(row.action==='settle') {
            const [order,route,signature]=settlementAbi.decodeFunctionData('execute',row.tx.data);
            return readSettlementResult(provider,{...profile,solver:order.selectedSolver,adapter:order.adapter},
                {chainId:97,verifyingContract:profile.hub,order:order.toObject(),route:route.toObject(),digest:route.intentHash,signature},hash,ethers);
        }
        if(row.action==='select') {
            const evidence=receipt.logs.filter(log=>same(log.address,profile.quoteBook)&&same(log.topics?.[0],bidAbi.getEvent('WinnerSelected').topicHash))
                .map(log=>bidAbi.parseLog(log).args);
            if(evidence.length!==1||!same(evidence[0].requestId,row.requestId)||same(evidence[0].intentHash,ethers.ZeroHash))
                throw Error('SelectionReceiptMismatch');
            const selected=evidence[0];
            const abi=new ethers.Interface([
                'function selectedIntent(bytes32) view returns(bytes32)',
                'function assignments(bytes32) view returns(address,bytes32,uint256,uint256,bool)',
            ]);
            const at={blockHash:receipt.blockHash,requireCanonical:true};
            const read=async (to,fn,id)=>abi.decodeFunctionResult(fn,
                await rpc('eth_call',[{to,data:abi.encodeFunctionData(fn,[id])},at]));
            const [recorded,assignment]=await Promise.all([
                read(profile.quoteBook,'selectedIntent',row.requestId),
                read(profile.assignments,'assignments',selected.intentHash),
            ]);
            if(!same(recorded[0],selected.intentHash)||!same(assignment[0],selected.solver)||
                !same(assignment[1],selected.quoteHash)) throw Error('SelectionAssignmentMismatch');
            return {status:'CONFIRMED',intentHash:selected.intentHash};
        }
        const [,bid]=bidAbi.decodeFunctionData('submit',row.tx.data);
        const evidence=receipt.logs.filter(log=>same(log.address,profile.quoteBook)&&same(log.topics?.[0],bidAbi.getEvent('BidSubmitted').topicHash))
            .map(log=>bidAbi.parseLog(log).args);
        if(evidence.length!==1||!same(evidence[0].requestId,row.requestId)||!same(evidence[0].solver,row.tx.from)||
            evidence[0].guaranteedOut!==bid[2]||evidence[0].expiry!==bid[4]) throw Error('BidReceiptMismatch');
        return {status:'CONFIRMED'};
    }
    return {
        prepare,
        async submit(review,input) {
            const current=await prepare(review.action,review.requestId,input);
            if(current.tx.from!==review.tx.from||current.tx.to!==review.tx.to||current.tx.data!==review.tx.data)
                throw Error('ActionChangedAfterReview');
            return actions.submit(review,input,async(draft,send)=>{
                const selected=await scope(draft.action);
                const anchor=await recoveryAnchor(provider);
                const nonce=await rpc('eth_getTransactionCount',[selected.wallet,'pending']);
                return journal.submit(selected,{...draft,tx:{...draft.tx,nonce},anchor},async()=>{
                    if((await scope(draft.action)).key!==selected.key) throw Error('WalletChanged');
                    if(BigInt(await rpc('eth_getTransactionCount',[selected.wallet,'pending']))!==BigInt(nonce)) throw Error('WalletNonceChanged');
                    const hash=await send(nonce);
                    if(!ethers.isHexString(hash,32)) throw Error('UnknownWalletResponse');
                    return hash;
                },row=>verify(row,row.hash));
            });
        },
        async pending(action,requestId) {
            const selected=await scope(action);
            return journal.read(selected).filter(row=>row.requestId===requestId&&!row.rejected);
        },
        async recover(action,requestId,providedHash) {
            const selected=await scope(action);
            const row=journal.read(selected).findLast(entry=>entry.requestId===requestId&&!entry.rejected);
            if(!row) throw Error('NoRecordedSubmission');
            if(row.hash&&providedHash&&!same(row.hash,providedHash)) throw Error('TransactionHashMismatch');
            const hash=row.hash||providedHash;
            if(!hash) return {status:'SUBMISSION_UNKNOWN'};
            const result=await verify(row,hash);
            if((await scope(action)).key!==selected.key) throw Error('WalletChanged');
            if(['CONFIRMED','FAILED'].includes(result.status)) await journal.update(selected,row.id,{hash,finalized:true});
            return {...result,hash};
        },
    };
}
