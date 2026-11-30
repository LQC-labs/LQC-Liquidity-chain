import test from 'node:test';
import assert from 'node:assert/strict';
import {searchFinalizedTransaction,reconcileJournalEntry,withRecoveryAnchor} from '../app/transaction-recovery.mjs';

const hex=x=>'0x'+BigInt(x).toString(16);
const hash=x=>'0x'+BigInt(x).toString(16).padStart(64,'0');
const from='0x'+'01'.repeat(20),to='0x'+'02'.repeat(20);
const transaction={from,to,data:'0x1234',nonce:'0x7',value:'0x0'};
const row={id:'fixture',chainId:97,tx:transaction,anchor:{number:'0xa',hash:hash(10)}};

function fixture({height=40,recordAt=30,input='0x1234',chain='0x61',failAt,corrupt,headReorg=false}={}) {
    const scans=[];
    const tx={hash:hash(999),from,to,nonce:'0x7',input,value:'0x0',blockHash:hash(recordAt),chainId:'0x61'};
    const receipt={transactionHash:tx.hash,transactionIndex:'0x0',blockHash:tx.blockHash,blockNumber:hex(recordAt),status:'0x1'};
    let finalizedReads=0;
    const rpc=async (method,[arg,full]=[])=>{
        if(method==='eth_chainId') return chain;
        if(method==='eth_getTransactionReceipt') return corrupt?{...receipt,blockHash:hash(123)}:receipt;
        assert.equal(method,'eth_getBlockByNumber');
        const n=arg==='finalized'||arg==='latest'?height:Number(BigInt(arg));
        if(full) {
            scans.push(n);
            if(n===failAt) throw Error('RPC archive page unavailable');
        }
        if(n===height&&!full)finalizedReads++;
        return {number:hex(n),hash:n===height&&headReorg&&finalizedReads>1?hash(123):hash(n),
            parentHash:hash(n-1),transactions:n===recordAt?[full?tx:tx.hash]:[]};
    };
    return {rpc,tx,receipt,scans};
}

test('resume a paged scan and reconcile exact finalized calldata with the service verifier',async()=>{
    const {rpc,tx,scans}=fixture();
    const first=await searchFinalizedTransaction(rpc,row);
    assert.equal(first.status,'SEARCHING');
    assert.equal(first.checkpoint.number,'0x19');
    const updates=[];
    const result=await reconcileJournalEntry({rpc,scope:{},row:{...row,recoveryScan:first.checkpoint},
        journal:{update:async (...args)=>updates.push(args[2])},
        verify:async selected=>{assert.equal(selected,tx.hash);return {status:'CONFIRMED',ledgerMatched:true};}});
    assert.deepEqual(result,{status:'CONFIRMED',ledgerMatched:true,hash:tx.hash});
    assert.deepEqual(updates,[{hash:tx.hash,finalized:true}]);
    assert.deepEqual(scans,Array.from({length:21},(_,i)=>10+i));
});

test('same nonce with different calldata is a replacement and cannot complete original request',async()=>{
    const {rpc,tx}=fixture({recordAt:15,input:'0xabcd'});
    const result=await reconcileJournalEntry({rpc,scope:{},row,
        journal:{update:()=>assert.fail('replacement finalized original')},verify:()=>assert.fail('replacement verified')});
    assert.equal(result.status,'REPLACED');
    assert.equal(result.hash,tx.hash);
});

test('pending, expired search horizon and legacy records stay unresolved',async()=>{
    assert.equal((await searchFinalizedTransaction(fixture({height:12}).rpc,row)).status,'PENDING');
    assert.equal((await searchFinalizedTransaction(fixture().rpc,{...row,anchor:undefined})).status,'RECOVERY_ANCHOR_MISSING');
    const until={number:hex(265),hash:hash(265)};
    assert.equal((await searchFinalizedTransaction(fixture({height:500}).rpc,{...row,recoveryScan:until})).status,'SEARCH_LIMIT');
});

test('wrong chain, range failure, inconsistent Receipt and reorg are fail-closed',async()=>{
    await assert.rejects(searchFinalizedTransaction(fixture({chain:'0x38'}).rpc,row),/RecoveryChainMismatch/);
    await assert.rejects(searchFinalizedTransaction(fixture({failAt:12}).rpc,row),/RPC archive page unavailable/);
    await assert.rejects(searchFinalizedTransaction(fixture({recordAt:12,corrupt:true}).rpc,row),/RecoveryReceiptMismatch/);
    await assert.rejects(searchFinalizedTransaction(fixture({recordAt:12,headReorg:true}).rpc,row),/RecoveryViewChanged/);
    await assert.rejects(searchFinalizedTransaction(fixture().rpc,{...row,recoveryScan:{number:'0xb',hash:hash(357)}}),/RecoveryCheckpointReorg/);
});

test('journal pins a chain anchor before handing control to the wallet',async()=>{
    const {rpc}=fixture({height:10});
    const calls=[];
    const journal=withRecoveryAnchor({
        read:()=>[],update:()=>{},
        async submit(scope,draft,send){calls.push(['prepared',draft.anchor]);return send();}
    },rpc);
    await journal.submit({}, {chainId:97},async()=>{calls.push(['send']);});
    assert.deepEqual(calls,[['prepared',row.anchor],['send']]);
});
