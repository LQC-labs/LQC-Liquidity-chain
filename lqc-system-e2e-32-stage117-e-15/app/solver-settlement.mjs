import {createSolverJournal} from '../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs';
import {withRecoveryAnchor,reconcileJournalEntry} from '../../lqc-system-e2e-32-stage114-c/app/transaction-recovery.mjs';
import {readSettlementResult} from '../../lqc-system-e2e-32-stage104-candidate/app/settlement-result.mjs';

const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();

export function createSolverSelfPaidSettlement(provider,profile,storage,locks,ethers){
    const rpc=(method,params=[])=>provider.request({method,params});
    const journal=withRecoveryAnchor(createSolverJournal(storage,locks,ethers),rpc);
    const abi=new ethers.Interface(['function execute(tuple(address user,uint256 nonce,address selectedSolver,address adapter,uint256 quoteExpiry),tuple(bytes32 intentHash,bytes32 dexId,address tokenIn,address tokenOut,uint256 amountIn,uint256 amountOutMinimum,address recipient,uint256 deadline,bytes routeData),bytes)']);
    async function scope(){
        const [chain,accounts]=await Promise.all([rpc('eth_chainId'),rpc('eth_accounts')]);
        if(BigInt(chain)!==BigInt(profile.chainId)||!same(accounts[0],profile.solver))throw Error('SolverWalletMismatch');
        const wallet=ethers.getAddress(accounts[0]);
        return {chainId:profile.chainId,wallet,book:profile.hub,key:['lqc.solver-self-paid',chain,wallet,profile.hub].join(':')};
    }
    const verify=(row,hash)=>{
        const [order,route,signature]=abi.decodeFunctionData('execute',row.tx.data);
        return readSettlementResult(provider,profile,{chainId:profile.chainId,verifyingContract:profile.hub,
            order:order.toObject(),route:route.toObject(),digest:row.requestId,signature},hash,ethers);
    };
    return {
        async submit(envelope,approved){
            if(approved!==true||!locks?.request)throw Error('SolverGasApprovalRequired');
            const s=await scope(), {order,route,signature}=envelope;
            if(!same(order.selectedSolver,s.wallet)||!same(envelope.verifyingContract,profile.hub)||
                envelope.chainId!==profile.chainId||envelope.digest!==route.intentHash)throw Error('SolverOrderMismatch');
            const a=[order.user,order.nonce,order.selectedSolver,order.adapter,order.quoteExpiry];
            const b=[route.intentHash,route.dexId,route.tokenIn,route.tokenOut,route.amountIn,route.amountOutMinimum,
                route.recipient,route.deadline,route.routeData];
            const tx={from:s.wallet,to:profile.hub,value:'0x0',data:abi.encodeFunctionData('execute',[a,b,signature])};
            return locks.request(s.key+':self-paid',async()=>{
                const rows=journal.read(s);
                if(rows.some(row=>!row.finalized&&!row.rejected)||rows.some(row=>row.requestId===envelope.digest&&!row.rejected))
                    throw Error('SolverSubmissionAlreadyJournaled');
                await rpc('eth_call',[tx,'latest']);
                const nonce=await rpc('eth_getTransactionCount',[s.wallet,'pending']);
                const send={...tx,nonce};
                return journal.submit(s,{tx:send,nonce:String(BigInt(nonce)),chainId:profile.chainId,
                    requestId:envelope.digest,action:'solverSelfPaid'},async()=>{
                    if((await scope()).key!==s.key||BigInt(await rpc('eth_getTransactionCount',[s.wallet,'pending']))!==BigInt(nonce))
                        throw Error('SolverWalletOrNonceChanged');
                    return rpc('eth_sendTransaction',[send]);
                },row=>verify(row,row.hash));
            });
        },
        async history(){return journal.read(await scope());},
        async recover(id){
            const selected=await scope();
            const row=journal.read(selected).find(r=>r.id===id);
            if(!row)throw Error('UnknownSolverSettlement');
            return reconcileJournalEntry({rpc,journal,scope:selected,row,verify:hash=>verify(row,hash)});
        },
    };
}
