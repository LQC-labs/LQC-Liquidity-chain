const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const hash=value=>/^0x[0-9a-f]{64}$/i.test(value??'');
const address=value=>/^0x[0-9a-f]{40}$/i.test(value??'');
const bytes=value=>/^0x(?:[0-9a-f]{2})*$/i.test(value??'');
const quantity=value=>typeof value==='string'&&/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(value);
const hex=value=>'0x'+BigInt(value).toString(16);
const page=16n, limit=256n;

export async function recoveryAnchor(rpc,chainId) {
    if(BigInt(await rpc('eth_chainId',[]))!==BigInt(chainId)) throw Error('RecoveryChainMismatch');
    const block=await rpc('eth_getBlockByNumber',['latest',false]);
    if(!hash(block?.hash)||!quantity(block.number)) throw Error('RecoveryAnchorUnavailable');
    return {number:block.number,hash:block.hash};
}

export function withRecoveryAnchor(journal,rpc) {
    return {
        read:journal.read.bind(journal),update:journal.update.bind(journal),
        async submit(scope,draft,send,revalidate) {
            const anchor=draft.anchor??await recoveryAnchor(rpc,draft.chainId);
            return journal.submit(scope,{...draft,anchor},send,revalidate);
        },
    };
}

export async function searchFinalizedTransaction(rpc,row) {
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
            if(!bytes(candidate.input)||!quantity(candidate.value)) throw Error('IncompleteRecoveryTransaction');
            if(candidate.chainId!=null&&BigInt(candidate.chainId)!==BigInt(chain)) throw Error('RecoveryChainMismatch');
            const receipt=await rpc('eth_getTransactionReceipt',[candidate.hash]);
            const index=receipt?.transactionIndex;
            if(!quantity(index)||!same(current.transactions[Number(BigInt(index))]?.hash,candidate.hash)||
                !same(receipt.transactionHash,candidate.hash)||!same(receipt.blockHash,current.hash)||
                !quantity(receipt.blockNumber)||BigInt(receipt.blockNumber)!==height||
                !['0x0','0x1'].includes(receipt.status)) throw Error('RecoveryReceiptMismatch');
            if(!same((await block(head.number))?.hash,head.hash)||!same((await block(hex(height)))?.hash,current.hash)||
                BigInt(await rpc('eth_chainId',[]))!==BigInt(chain)) throw Error('RecoveryViewChanged');
            const matches=same(candidate.to,tx.to)&&same(candidate.input,tx.data)&&BigInt(candidate.value)===BigInt(tx.value??0);
            return {status:matches?'FOUND':'REPLACED',hash:candidate.hash,receipt};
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
    RECOVERY_INPUT_MISSING:'이전 기록에 확정 검색에 필요한 발신 정보가 없습니다.',
    RECOVERY_ANCHOR_MISSING:'이전 기록은 기준 블록이 없어 거래 해시가 필요합니다.',
};
