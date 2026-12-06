import {createSolverJournal} from '../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs';
import {withRecoveryAnchor,searchFinalizedTransaction,transactionObservation,assertSameObservation,reobserveTransaction} from './transaction-recovery.mjs';

const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
export function createDexRecovery(rpc,storage,locks,ethers) {
    const storageJournal=createSolverJournal(storage,locks,ethers);
    const journal=withRecoveryAnchor(storageJournal,rpc);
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
    async function verify(row,hash,priorObservation) {
        const chain=await rpc('eth_chainId',[]);
        if(chain!=='0x61') throw Error('RecoveryChainMismatch');
        const [rawReceipt,tx]=await Promise.all([rpc('eth_getTransactionReceipt',[hash]),rpc('eth_getTransactionByHash',[hash])]);
        if(!rawReceipt) return {status:'PENDING',receiptMissing:true};
        const receipt=structuredClone(rawReceipt);
        const [block,head]=await Promise.all([
            rpc('eth_getBlockByNumber',[receipt.blockNumber,false]),rpc('eth_getBlockByNumber',['finalized',false])
        ]);
        const observed=transactionObservation(chain,hash,tx,receipt,block);
        if(!same(observed.from,row.tx.from)||!same(observed.to,row.tx.to)||!same(observed.input,row.tx.data)||
            BigInt(observed.nonce)!==BigInt(row.tx.nonce)||BigInt(observed.value)!==BigInt(row.tx.value??0))
            throw Error('TransactionMismatch');
        if(priorObservation)assertSameObservation(priorObservation,observed);
        if(!head?.hash)throw Error('FinalizedHeadUnavailable');
        const headAnchor=Object.freeze({number:head.number,hash:head.hash});
        if(BigInt(headAnchor.number)<BigInt(observed.blockNumber)) return {status:'PENDING'};
        if(observed.status==='0x0') {
            await reobserveTransaction(rpc,observed,headAnchor);
            return {status:'FAILED'};
        }
        const at={blockHash:observed.blockHash,requireCanonical:true};
        const ledger={logs:JSON.parse(observed.logs)};
        if(row.action==='approve') {
            const [spender,amount]=token.decodeFunctionData('approve',row.tx.data);
            const matching=logs(ledger,row.tx.to,token,'Approval').filter(log=>
                same(log.owner,row.tx.from)&&same(log.spender,spender)&&log.value===amount);
            const [allowance]=token.decodeFunctionResult('allowance',await rpc('eth_call',[{to:row.tx.to,
                data:token.encodeFunctionData('allowance',[row.tx.from,spender])},at]));
            if(matching.length!==1||allowance!==amount) throw Error('ApprovalLedgerMismatch');
        } else {
            const [dexId,input,output,amount,minimum,recipient]=swap.decodeFunctionData('swapExactInput',row.tx.data);
            const events=logs(ledger,row.tx.to,swap,'SwapExecuted');
            const [event]=events;
            if(events.length!==1||!same(event.sender,row.tx.from)||!same(event.dexId,dexId)||!same(event.recipient,recipient)||
                !same(event.tokenIn,input)||!same(event.tokenOut,output)||event.amountIn!==amount||event.amountOut<minimum)
                throw Error('SwapEventMismatch');
            const transfersIn=logs(ledger,input,token,'Transfer').filter(log=>same(log.from,row.tx.from)&&same(log.to,row.tx.to));
            const transfersOut=logs(ledger,output,token,'Transfer').filter(log=>same(log.to,recipient));
            const total=transfers=>transfers.reduce((sum,log)=>sum+log.value,0n);
            const [registry]=swap.decodeFunctionResult('riskRegistry',await rpc('eth_call',[{to:row.tx.to,
                data:swap.encodeFunctionData('riskRegistry')},at]));
            const consumption=logs(ledger,registry,risk,'SwapConsumed');
            const [day,used]=risk.decodeFunctionResult('dailyUsage',await rpc('eth_call',[{to:registry,
                data:risk.encodeFunctionData('dailyUsage',[input])},at]));
            if(total(transfersIn)!==amount||total(transfersOut)!==event.amountOut||consumption.length!==1||
                !same(consumption[0].tokenIn,input)||!same(consumption[0].tokenOut,output)||consumption[0].totalAmountIn!==amount||day!==consumption[0].day||used<amount)
                throw Error('SwapLedgerMismatch');
        }
        await reobserveTransaction(rpc,observed,headAnchor);
        return {status:'CONFIRMED'};
    }
    async function recoverRow(row,update){
        const originalHash=row.originalHash??row.hash;
        if(originalHash){
            const original=await verify(row,originalHash);
            if(!original.receiptMissing){
                if(['CONFIRMED','FAILED'].includes(original.status))
                    update({originalHash,hash:originalHash,finalized:true,submissionStatus:original.status});
                return {...original,hash:originalHash};
            }
        }
        const found=await searchFinalizedTransaction(rpc,row,{requireLocation:true});
        if(found.checkpoint)update({recoveryScan:found.checkpoint});
        if(found.status==='FOUND'){
            const verified=await verify(row,found.hash,found.observed);
            if(['CONFIRMED','FAILED'].includes(verified.status)){
                update({originalHash,hash:originalHash??found.hash,
                    replacementHash:originalHash&&!same(originalHash,found.hash)?found.hash:undefined,
                    recoveredHash:found.hash,recoveryBlockHash:found.observed.blockHash,finalized:true,submissionStatus:verified.status});
            }
            return {...verified,hash:found.hash,originalHash};
        }
        if(found.status!=='REPLACED'){
            if(!originalHash&&found.status==='PENDING')return {...found,status:'SUBMISSION_UNKNOWN'};
            return {...found,hash:originalHash};
        }
        const tx=found.observed;
        const selfCancel=same(tx.to,tx.from)&&tx.input==='0x'&&BigInt(tx.value)===0n;
        const status=tx.status==='0x0'?'REPLACEMENT_FAILED':selfCancel?'CANCELLED':'REPLACED';
        const replacementKind=selfCancel?'CANCEL':'DIFFERENT_CALL';
        update({originalHash,replacementHash:found.hash,replacementKind,recoveryBlockHash:found.observed.blockHash,
            finalized:true,submissionStatus:status});
        return {status,hash:found.hash,originalHash,replacementKind};
    }
    const legacyKey=wallet=>'lqc-flow-pending-swap:97:'+wallet.toLowerCase();
    const terminal=new Set(['CONFIRMED','FAILED','CANCELLED','REPLACED','REPLACEMENT_FAILED']);
    function legacyNonce(value){
        if(!(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0)&&
            !(typeof value==='string'&&/^(?:0|[1-9][0-9]*|0x(?:0|[1-9a-f][0-9a-f]*))$/i.test(value)))
            throw Error('LegacyNonceUnavailable');
        return BigInt(value);
    }
    const requestIdFor=tx=>ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
        ['address','uint256','bytes'],[tx.to,tx.nonce,tx.data]));
    function assertLegacyExecution(wallet,router,hash,nonce,tx){
        if(!same(tx?.hash,hash)||!same(tx.from,wallet)||!same(tx.to,router)||
            tx.chainId!=='0x61'||legacyNonce(tx.nonce)!==nonce||legacyNonce(tx.value)!==0n)
            throw Error('LegacyExecutionMismatch');
        const fields=swap.decodeFunctionData('swapExactInput',tx.input);
        if(!same(swap.encodeFunctionData('swapExactInput',fields),tx.input))
            throw Error('LegacyExecutionMismatch');
        return {from:wallet,to:router,nonce:'0x'+nonce.toString(16),value:'0x0',data:tx.input.toLowerCase()};
    }
    async function migrateLegacy(wallet,router){
        const walletScope=scope(wallet),key=legacyKey(wallet);
        return storageJournal.reconcile(walletScope,async(rows,update,append)=>{
            const raw=storage.getItem(key);
            if(raw==null)return null;
            if(!ethers.isAddress(wallet)||!ethers.isAddress(router)||/^0x0{40}$/i.test(router))
                throw Error('LegacyScopeUnavailable');
            const marker=JSON.parse(raw);
            if(!ethers.isHexString(marker?.hash,32))throw Error('LegacyHashUnavailable');
            const nonce=legacyNonce(marker.nonce);
            if((marker.from!==undefined&&!same(marker.from,wallet))||
                (marker.chainId!==undefined&&legacyNonce(marker.chainId)!==97n))
                throw Error('LegacyScopeMismatch');
            const hash=marker.hash.toLowerCase();
            const matching=rows.filter(row=>row.nonce===String(nonce)||same(row.originalHash??row.hash,hash));
            if(matching.length>1)throw Error('LegacyJournalConflict');
            const [existing]=matching;
            let row;
            if(existing){
                if(existing.kind!=='submission'||existing.rejected||existing.action!=='swap'||
                   existing.submissionStatus==='NOT_SUBMITTED'||!same(existing.originalHash??existing.hash,hash)||
                   existing.nonce!==String(nonce)||(existing.legacySource&&existing.legacySource!==raw))
                    throw Error('LegacyJournalConflict');
                const tx=assertLegacyExecution(wallet,router,hash,nonce,{...existing.tx,
                    hash,chainId:'0x61',input:existing.tx.data});
                if(!same(existing.requestId,requestIdFor(tx)))throw Error('LegacyJournalConflict');
                row=existing;
            }else{
                const source=await rpc('eth_getTransactionByHash',[hash]);
                if(!source)return {status:'PENDING'};
                const tx=assertLegacyExecution(wallet,router,hash,nonce,source);
                row={kind:'submission',chainId:97,wallet,nonce:String(nonce),action:'swap',hash,tx,
                    requestId:requestIdFor(tx)};
            }
            if((marker.to!==undefined&&!same(marker.to,row.tx.to))||
                (marker.data!==undefined&&!same(marker.data,row.tx.data))||
                (marker.value!==undefined&&legacyNonce(marker.value)!==0n))
                throw Error('LegacyExecutionMismatch');
            let fields={};
            const result=await recoverRow({...row,recoveryScan:undefined},change=>{fields={...fields,...change};});
            if(!terminal.has(result.status)||fields.finalized!==true)return result;
            if(storage.getItem(key)!==raw)throw Error('LegacyMarkerChanged');
            const saved={...row,...fields,legacySource:raw};
            const id=existing?.id??append(saved);
            if(existing)update(id,saved);
            const stored=storageJournal.read(walletScope).find(entry=>entry.id===id);
            if(!stored||JSON.stringify(stored)!==JSON.stringify({...saved,id}))
                throw Error('LegacyJournalReadbackMismatch');
            if(storage.getItem(key)!==raw)throw Error('LegacyMarkerChanged');
            storage.removeItem(key);
            if(storage.getItem(key)!==null)throw Error('LegacyMarkerStillPresent');
            return result;
        });
    }
    return {
        migrateLegacy,
        async submit(tx,send,{trackDispatch=false}={}){
            const walletScope=scope(tx.from);
            const action=tx.data.slice(0,10)===token.getFunction('approve').selector?'approve':'swap';
            const requestId=requestIdFor(tx);
            let localAbort;
            async function trackedSend(){
                let dispatched=false,closed=false;
                try{
                    const hash=await send(request=>{
                        if(dispatched||closed)throw Error('DuplicateWalletDispatch');
                        dispatched=true;
                        return request();
                    });
                    if(!dispatched)throw Error('WalletDispatchMissing');
                    if(!ethers.isHexString(hash,32))throw Error('WalletTransactionHashUnavailable');
                    return hash;
                }catch(error){
                    if(!dispatched)localAbort=error instanceof Error?error:new Error('LocalPreflightStopped',{cause:error});
                    throw localAbort??error;
                }finally{closed=true;}
            }
            // Recheck terminal outcomes for the same nonce; the ordinary submission guard still checks the live nonce.
            const revalidate=async previous=>{
                const result=await recoverRow({...previous,recoveryScan:undefined},()=>{});
                return ['REPLACED','REPLACEMENT_FAILED'].includes(result.status)?{status:'CANCELLED'}:result;
            };
            return journal.submit({...walletScope,book:tx.to},{tx,action,requestId,chainId:97,nonce:String(BigInt(tx.nonce))},
                trackDispatch?trackedSend:send,revalidate,
                {
                 requireClear:true,
                 assertReady:()=>{
                     if(storage.getItem(legacyKey(tx.from))!=null)throw Error('LegacyPendingSwapUnresolved');
                 },
                 isNotSubmitted:trackDispatch?error=>localAbort!==undefined&&error===localAbort:undefined});
        },
        async recover(wallet){
            if(BigInt(await rpc('eth_chainId',[]))!==97n)throw Error('RecoveryChainMismatch');
            const walletScope=scope(wallet);
            return storageJournal.reconcile(walletScope,async(rows,update)=>{
                const row=rows.findLast(entry=>!entry.finalized&&!entry.rejected);
                if(!row)return null;
                return recoverRow(row,fields=>update(row.id,fields));
            });
        },
    };
}
