const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const hash=value=>/^0x[0-9a-f]{64}$/i.test(value??'');
const address=value=>/^0x[0-9a-f]{40}$/i.test(value??'');
const bytes=value=>/^0x(?:[0-9a-f]{2})*$/i.test(value??'');
const quantity=value=>typeof value==='string'&&/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(value);
const hex=value=>'0x'+BigInt(value).toString(16);
const page=16n, limit=256n;

const rpcQuantity=value=>typeof value==='string'&&/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value);

export function assertTransactionLocation(expectedHash,tx,receipt,block) {
    const numbers=[tx?.blockNumber,receipt?.blockNumber,block?.number];
    const indexes=[tx?.transactionIndex,receipt?.transactionIndex];
    if(!hash(expectedHash)||!same(tx?.hash,expectedHash)||!same(receipt?.transactionHash,expectedHash)||
        !hash(block?.hash)||!same(tx?.blockHash,block.hash)||!same(receipt?.blockHash,block.hash)||
        !numbers.every(rpcQuantity)||!indexes.every(rpcQuantity)||
        numbers.some(number=>BigInt(number)!==BigInt(block.number))||BigInt(indexes[0])!==BigInt(indexes[1])||
        !Array.isArray(block.transactions)) throw Error('TransactionLocationMismatch');
    const index=BigInt(indexes[0]);
    if(index>=BigInt(block.transactions.length)) throw Error('TransactionLocationMismatch');
    const entry=block.transactions[Number(index)];
    if(!same(typeof entry==='string'?entry:entry?.hash,expectedHash)) throw Error('TransactionLocationMismatch');
}

function normalizeReceiptLogs(receipt) {
    if(!Array.isArray(receipt.logs)||receipt.status==='0x0'&&receipt.logs.length)
        throw Error('InvalidReceiptLogs');
    let previous=-1n;
    const logs=[];
    for(const log of receipt.logs){
        if(!log||!address(log.address)||!Array.isArray(log.topics)||log.topics.length>4||
            Array.from(log.topics).some(topic=>typeof topic!=='string'||!hash(topic))||
            typeof log.data!=='string'||!bytes(log.data)||!rpcQuantity(log.logIndex)||
            log.removed!==false||!same(log.transactionHash,receipt.transactionHash)||
            !same(log.blockHash,receipt.blockHash)||!rpcQuantity(log.blockNumber)||
            !rpcQuantity(log.transactionIndex)||BigInt(log.blockNumber)!==BigInt(receipt.blockNumber)||
            BigInt(log.transactionIndex)!==BigInt(receipt.transactionIndex)||BigInt(log.logIndex)<=previous)
            throw Error('InvalidReceiptLog');
        previous=BigInt(log.logIndex);
        logs.push({address:log.address.toLowerCase(),topics:log.topics.map(topic=>topic.toLowerCase()),
            data:log.data.toLowerCase(),logIndex:hex(previous),transactionHash:log.transactionHash.toLowerCase(),
            blockHash:log.blockHash.toLowerCase(),blockNumber:hex(log.blockNumber),
            transactionIndex:hex(log.transactionIndex),removed:false});
    }
    return JSON.stringify(logs);
}

export function transactionObservation(chain,expectedHash,tx,receipt,block) {
    assertTransactionLocation(expectedHash,tx,receipt,block);
    if(!rpcQuantity(chain)||!rpcQuantity(tx.chainId)||BigInt(chain)!==BigInt(tx.chainId)||
        !address(tx.from)||(tx.to!==null&&!address(tx.to))||!rpcQuantity(tx.nonce)||
        !rpcQuantity(tx.value)||!bytes(tx.input)||!['0x0','0x1'].includes(receipt.status))
        throw Error('IncompleteTransactionObservation');
    return Object.freeze({
        chain:hex(chain),from:tx.from.toLowerCase(),nonce:hex(tx.nonce),
        hash:expectedHash.toLowerCase(),blockNumber:hex(block.number),blockHash:block.hash.toLowerCase(),
        index:hex(tx.transactionIndex),to:tx.to?.toLowerCase()??null,value:hex(tx.value),
        input:tx.input.toLowerCase(),status:receipt.status,logs:normalizeReceiptLogs(receipt),
    });
}

export function assertSameObservation(first,current) {
    if(Object.keys(first).some(field=>first[field]!==current[field])) throw Error('RecoveryViewChanged');
}

export async function reobserveTransaction(rpc,first,head) {
    const [chain,tx,receipt,block,anchor]=await Promise.all([
        rpc('eth_chainId',[]),rpc('eth_getTransactionByHash',[first.hash]),
        rpc('eth_getTransactionReceipt',[first.hash]),
        rpc('eth_getBlockByNumber',[first.blockNumber,false]),
        rpc('eth_getBlockByNumber',[head.number,false]),
    ]);
    const current=transactionObservation(chain,first.hash,tx,receipt,block);
    assertSameObservation(first,current);
    if(!same(anchor?.hash,head.hash)||!rpcQuantity(anchor?.number)||BigInt(anchor.number)!==BigInt(head.number))
        throw Error('RecoveryViewChanged');
}

export async function recoveryAnchor(rpc,chainId) {
    if(BigInt(await rpc('eth_chainId',[]))!==BigInt(chainId)) throw Error('RecoveryChainMismatch');
    const block=await rpc('eth_getBlockByNumber',['latest',false]);
    if(!hash(block?.hash)||!quantity(block.number)) throw Error('RecoveryAnchorUnavailable');
    return {number:block.number,hash:block.hash};
}

export function withRecoveryAnchor(journal,rpc) {
    return {
        read:journal.read.bind(journal),update:journal.update.bind(journal),
        async submit(scope,draft,send,revalidate,options) {
            const anchor=draft.anchor??await recoveryAnchor(rpc,draft.chainId);
            return journal.submit(scope,{...draft,anchor},send,revalidate,options);
        },
    };
}

export async function searchFinalizedTransaction(rpc,row,{requireLocation=false}={}) {
    const {tx,anchor,recoveryScan}=row;
    const nonce=tx?.nonce;
    if(!address(tx?.from)||!address(tx.to)||!bytes(tx.data)||!quantity(nonce)||!quantity(tx.value??'0x0'))
        return {status:'RECOVERY_INPUT_MISSING'};
    if(!anchor) return {status:'RECOVERY_ANCHOR_MISSING'};
    if(!quantity(anchor.number)||!hash(anchor.hash)) throw Error('RecoveryAnchorInvalid');
    const block=(at,full=false)=>rpc('eth_getBlockByNumber',[at,full]);
    const chain=await rpc('eth_chainId',[]);
    if(BigInt(chain)!==BigInt(row.chainId)) throw Error('RecoveryChainMismatch');
    const [base,head]=await Promise.all([block(anchor.number),block('finalized')]);
    if(!same(base?.hash,anchor.hash)) throw Error('RecoveryAnchorReorg');
    if(!hash(head?.hash)||!quantity(head.number)) throw Error('FinalizedHeadUnavailable');
    const start=BigInt(anchor.number);
    const ceiling=start+limit-1n;
    if(BigInt(head.number)<start) return {status:'PENDING'};
    let next=start;
    let parent=base.parentHash;
    if(recoveryScan) {
        if(!quantity(recoveryScan.number)||!hash(recoveryScan.hash)) throw Error('RecoveryCheckpointInvalid');
        const position=BigInt(recoveryScan.number);
        if(position<start||position>ceiling||position>BigInt(head.number)) throw Error('RecoveryCheckpointOutOfRange');
        if(!same((await block(hex(position)))?.hash,recoveryScan.hash)) throw Error('RecoveryCheckpointReorg');
        next=position+1n;
        parent=recoveryScan.hash;
    }
    const end=[next+page-1n,ceiling,BigInt(head.number)].reduce((a,b)=>a<b?a:b);
    let checkpoint;
    for(let height=next;height<=end;height++) {
        const current=await block(hex(height),true);
        if(!hash(current?.hash)||!quantity(current.number)||BigInt(current.number)!==height||
            (height===start?!same(current.hash,anchor.hash):!same(current.parentHash,parent))||
            !Array.isArray(current.transactions)||current.transactions.length>4000) throw Error('IncompleteRecoveryBlock');
        const candidates=current.transactions.filter(item=>{
            if(!hash(item?.hash)||!address(item.from)||!quantity(item.nonce)||!same(item.blockHash,current.hash))
                throw Error('IncompleteRecoveryTransaction');
            return same(item.from,tx.from)&&BigInt(item.nonce)===BigInt(nonce);
        });
        if(candidates.length>1) throw Error('AmbiguousRecoveryNonce');
        if(candidates.length) {
            const [candidate]=candidates;
            if(!bytes(candidate.input)||!quantity(candidate.value)||(candidate.to!==null&&!address(candidate.to))) throw Error('IncompleteRecoveryTransaction');
            if(candidate.chainId!=null&&BigInt(candidate.chainId)!==BigInt(chain)) throw Error('RecoveryChainMismatch');
            const receipt=await rpc('eth_getTransactionReceipt',[candidate.hash]);
            const index=receipt?.transactionIndex;
            if(!quantity(index)||!same(current.transactions[Number(BigInt(index))]?.hash,candidate.hash)||
                !same(receipt.transactionHash,candidate.hash)||!same(receipt.blockHash,current.hash)||
                !quantity(receipt.blockNumber)||BigInt(receipt.blockNumber)!==height||
                !['0x0','0x1'].includes(receipt.status)) throw Error('RecoveryReceiptMismatch');
            if(requireLocation){
                const observed=transactionObservation(chain,candidate.hash,candidate,receipt,current);
                const headAnchor=Object.freeze({number:head.number,hash:head.hash});
                await reobserveTransaction(rpc,observed,headAnchor);
                const matches=same(observed.to,tx.to)&&same(observed.input,tx.data)&&BigInt(observed.value)===BigInt(tx.value??0);
                return {status:matches?'FOUND':'REPLACED',hash:observed.hash,observed};
            }
            if(!same((await block(head.number))?.hash,head.hash)||!same((await block(hex(height)))?.hash,current.hash)||
                BigInt(await rpc('eth_chainId',[]))!==BigInt(chain)) throw Error('RecoveryViewChanged');
            const matches=same(candidate.to,tx.to)&&same(candidate.input,tx.data)&&BigInt(candidate.value)===BigInt(tx.value??0);
            return {status:matches?'FOUND':'REPLACED',hash:candidate.hash,receipt,transaction:candidate};
        }
        parent=current.hash;
        checkpoint={number:current.number,hash:current.hash};
    }
    if(checkpoint&&(!same((await block(checkpoint.number))?.hash,checkpoint.hash)||
        !same((await block(head.number))?.hash,head.hash)||BigInt(await rpc('eth_chainId',[]))!==BigInt(chain)))
        throw Error('RecoveryViewChanged');
    return {status:end>=ceiling?'SEARCH_LIMIT':end<BigInt(head.number)?'SEARCHING':'PENDING',checkpoint};
}

export async function reconcileJournalEntry({rpc,journal,scope,row,providedHash,verify}) {
    if(row.rejected) return {status:'REJECTED'};
    if(row.hash&&providedHash&&!same(row.hash,providedHash)) throw Error('TransactionHashMismatch');
    let selected=row.hash||providedHash;
    if(!selected) {
        const found=await searchFinalizedTransaction(rpc,row);
        if(found.checkpoint) await journal.update(scope,row.id,{recoveryScan:found.checkpoint});
        if(found.status!=='FOUND') return found;
        selected=found.hash;
    }
    const verified=await verify(selected);
    if(['CONFIRMED','FAILED'].includes(verified.status)) await journal.update(scope,row.id,{hash:selected,finalized:true});
    return {...verified,hash:selected};
}

export const recoveryMessage={
    REPLACED:'같은 nonce의 다른 거래가 확정됐습니다. 원래 요청은 재전송하지 않습니다.',
    SEARCH_LIMIT:'검색 범위 끝까지 일치 거래를 확인하지 못했습니다.',
    SEARCHING:'확정 블록 일부를 확인했습니다. 다음 구간을 조회할 수 있습니다.',
    PENDING:'확정 대기 또는 일치 거래 미확인',
    SUBMISSION_UNKNOWN:'제출 여부 미확인 · 중복 제출을 차단합니다.',
    RECOVERY_INPUT_MISSING:'이전 기록에 확정 검색에 필요한 발신 정보가 없습니다.',
    RECOVERY_ANCHOR_MISSING:'이전 기록은 기준 블록이 없어 거래 해시가 필요합니다.',
};
