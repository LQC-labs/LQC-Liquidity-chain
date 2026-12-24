import {createSolverJournal} from '../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs';
import {withRecoveryAnchor,reconcileJournalEntry} from '../../lqc-system-e2e-32-stage114-c/app/transaction-recovery.mjs';
export {renderConflictReview} from '../../lqc-system-e2e-32-stage114-c/app/conflict-review.mjs';

const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const check=(condition,reason)=>{if(!condition)throw Error(reason);};

export function createSmartAccountClient(provider,profile,storage,locks,ethers,verifyServiceReceipt) {
    const rpc=(method,params=[])=>provider.request({method,params});
    const journal=withRecoveryAnchor(createSolverJournal(storage,locks,ethers),rpc);
    const account=ethers.getAddress(profile.account),factory=ethers.getAddress(profile.factory);
    const types={Authorization:[
        {name:'callsHash',type:'bytes32'},{name:'executor',type:'address'},{name:'nonce',type:'uint256'},
        {name:'epoch',type:'uint256'},{name:'deadline',type:'uint256'},{name:'maxGasPrice',type:'uint256'},
    ]};
    const abi=new ethers.Interface([
        'function owner() view returns(address)','function nonce() view returns(uint256)','function epoch() view returns(uint256)',
        'function callsHash(tuple(address to,uint256 value,bytes data)[] calls) pure returns(bytes32)',
        'function execute(tuple(address to,uint256 value,bytes data)[] calls,tuple(bytes32 callsHash,address executor,uint256 nonce,uint256 epoch,uint256 deadline,uint256 maxGasPrice) auth,bytes signature)',
        'function isAccount(address) view returns(bool)',
        'event Executed(bytes32 indexed digest,uint256 indexed nonce,address indexed executor)',
    ]);
    const domain={name:'LQC Smart Account',version:'1',chainId:profile.chainId,verifyingContract:account};
    const callTypeHash=ethers.id('Call(address to,uint256 value,bytes data)');
    const coder=ethers.AbiCoder.defaultAbiCoder();
    const call=async(to,name,args=[],at='latest')=>abi.decodeFunctionResult(name,
        await rpc('eth_call',[{to,data:abi.encodeFunctionData(name,args)},at]))[0];
    async function wallet(connect=false) {
        const [chain,accounts]=await Promise.all([rpc('eth_chainId'),
            rpc(connect?'eth_requestAccounts':'eth_accounts')]);
        check(BigInt(chain)===BigInt(profile.chainId)&&accounts?.[0],'WalletChainOrAccountMismatch');
        return ethers.getAddress(accounts[0]);
    }
    function scope(owner) {
        return {chainId:profile.chainId,wallet:owner,book:account,
            key:['lqc.smart-account',profile.chainId,owner,account,profile.accountRuntimeHash].join(':')};
    }
    async function assertRuntime(address,expected,at) {
        const code=await rpc('eth_getCode',[address,at]);
        check(ethers.isHexString(expected,32)&&code!=='0x'&&same(ethers.keccak256(code),expected),'SmartAccountRuntimeMismatch');
    }
    async function snapshot(owner) {
        const head=await rpc('eth_getBlockByNumber',['latest',false]);
        check(ethers.isHexString(head?.hash,32),'AccountBlockUnavailable');
        const at={blockHash:head.hash,requireCanonical:true};
        const [currentOwner,nonce,epoch,registered,balance]=await Promise.all([
            call(account,'owner',[],at),call(account,'nonce',[],at),call(account,'epoch',[],at),
            call(factory,'isAccount',[account],at),rpc('eth_getBalance',[account,at]),
            assertRuntime(factory,profile.factoryRuntimeHash,at),assertRuntime(account,profile.accountRuntimeHash,at),
        ]);
        check(same(currentOwner,owner)&&registered&&same(await wallet(),owner),'AccountOwnerOrFactoryMismatch');
        return {nonce,epoch,timestamp:BigInt(head.timestamp),balance:BigInt(balance)};
    }
    const hashCalls=calls=>ethers.keccak256(ethers.concat(calls.map(item=>ethers.keccak256(coder.encode(
        ['bytes32','address','uint256','bytes32'],[callTypeHash,item.to,item.value,ethers.keccak256(item.data)],
    )))));
    async function review(input) {
        const owner=await wallet(),state=await snapshot(owner);
        check(Array.isArray(input.calls)&&input.calls.length>0&&input.calls.length<=16,'InvalidCallCount');
        const calls=input.calls.map(item=>{
            const to=ethers.getAddress(item.to),value=BigInt(item.value).toString();
            check(to!==account&&to!==ethers.ZeroAddress&&BigInt(value)>=0n&&/^0x(?:[0-9a-f]{2})*$/i.test(item.data),
                'InvalidCall');
            return Object.freeze({to,value,data:item.data.toLowerCase()});
        });
        const total=calls.reduce((sum,item)=>sum+BigInt(item.value),0n);
        check(total<=state.balance,'InsufficientAccountBalance');
        const deadline=BigInt(input.deadline),maxGasPrice=BigInt(input.maxGasPrice),gasLimit=BigInt(input.gasLimit);
        check(deadline>state.timestamp&&deadline-state.timestamp<=900n&&maxGasPrice>0n&&gasLimit>0n&&
            maxGasPrice<=BigInt(profile.maxGasPrice)&&gasLimit<=BigInt(profile.maxGasLimit),'InvalidCostOrDeadline');
        const auth=Object.freeze({callsHash:hashCalls(calls),executor:owner,nonce:String(state.nonce),epoch:String(state.epoch),
            deadline:String(deadline),maxGasPrice:String(maxGasPrice)});
        return Object.freeze({owner,account,chainId:profile.chainId,calls:Object.freeze(calls),auth,gasLimit:String(gasLimit),
            totalValueWei:String(total),maximumWalletFeeWei:String(maxGasPrice*gasLimit),
            digest:ethers.TypedDataEncoder.hash(domain,types,auth)});
    }

    async function verifyReceipt(row,hash) {
        const [tx,receipt,head]=await Promise.all([rpc('eth_getTransactionByHash',[hash]),
            rpc('eth_getTransactionReceipt',[hash]),rpc('eth_getBlockByNumber',['finalized',false])]);
        if(!receipt||BigInt(head.number)<BigInt(receipt.blockNumber))return {status:'PENDING'};
        check(same(tx?.hash,hash)&&same(receipt.transactionHash,hash)&&same(tx.from,row.tx.from)&&same(tx.to,account)&&
            same(tx.input,row.tx.data)&&BigInt(tx.nonce)===BigInt(row.tx.nonce)&&BigInt(tx.value)===0n&&
            same(tx.blockHash,receipt.blockHash)&&BigInt(tx.blockNumber)===BigInt(receipt.blockNumber)&&
            (tx.chainId==null||BigInt(tx.chainId)===BigInt(profile.chainId)),'SmartAccountTransactionMismatch');
        const block=await rpc('eth_getBlockByNumber',[receipt.blockNumber,false]);
        check(same(block?.hash,receipt.blockHash)&&same(block.transactions?.[Number(BigInt(receipt.transactionIndex))],hash),
            'SmartAccountReceiptMismatch');
        const [calls,auth]=abi.decodeFunctionData('execute',row.tx.data);
        check(ethers.TypedDataEncoder.hash(domain,types,auth.toObject())===row.requestId,'SmartAccountAuthorizationMismatch');
        if(receipt.status==='0x1'){
            const events=receipt.logs.filter(log=>same(log.address,account)&&
                log.topics[0]===abi.getEvent('Executed').topicHash);
            const event=events.length===1?abi.parseLog(events[0]).args:null;
            const at={blockHash:receipt.blockHash,requireCanonical:true};
            await assertRuntime(account,profile.accountRuntimeHash,at);
            check(event&&same(event.digest,row.requestId)&&event.nonce===auth.nonce&&same(event.executor,row.tx.from)&&
                await call(account,'nonce',[],at)>auth.nonce,'SmartAccountExecutionLedgerMismatch');
        } else check(receipt.status==='0x0','UnknownReceiptStatus');
        if(verifyServiceReceipt)await verifyServiceReceipt(rpc,calls,receipt,receipt.status==='0x1');
        const [canonical,finalized]=await Promise.all([rpc('eth_getBlockByNumber',[receipt.blockNumber,false]),
            rpc('eth_getBlockByNumber',[head.number,false])]);
        check(same(canonical?.hash,receipt.blockHash)&&same(finalized?.hash,head.hash)&&same(await wallet(),row.tx.from),
            'SmartAccountFinalityOrWalletChanged');
        // The receipt proves account execution. The originating service still verifies its own economic ledger.
        return {status:receipt.status==='0x1'?'CONFIRMED':'FAILED',executionOnly:true};
    }

    return {
        connect:async()=>{const owner=await wallet(true); await snapshot(owner);return {owner,account,chainId:profile.chainId};},
        review,
        async submit(approved) {
            check(locks?.request,'BrowserLockRequired');
            const owner=await wallet(),selected=scope(owner);
            return locks.request(selected.key+':approval',async()=>{
                const refresh=()=>review({calls:approved.calls,deadline:approved.auth.deadline,
                    maxGasPrice:approved.auth.maxGasPrice,gasLimit:approved.gasLimit});
                const current=await refresh();
                check(JSON.stringify(current)===JSON.stringify(approved),'SmartAccountReviewChanged');
                check(!journal.read(selected).some(row=>row.requestId===approved.digest&&!row.rejected),
                    'SmartAccountRequestAlreadyJournaled');
                const envelope=ethers.TypedDataEncoder.getPayload(domain,types,approved.auth);
                const signature=await rpc('eth_signTypedData_v4',[owner,JSON.stringify(envelope)]);
                check(same(ethers.recoverAddress(approved.digest,signature),owner),'InvalidOwnerSignature');
                check(JSON.stringify(await refresh())===JSON.stringify(approved),'SmartAccountReviewChanged');
                const data=abi.encodeFunctionData('execute',[approved.calls,approved.auth,signature]);
                const nonce=await rpc('eth_getTransactionCount',[owner,'pending']);
                const tx={from:owner,to:account,value:'0x0',data,nonce,
                    gas:ethers.toQuantity(approved.gasLimit),gasPrice:ethers.toQuantity(approved.auth.maxGasPrice)};
                check(BigInt(await rpc('eth_estimateGas',[tx]))<=BigInt(approved.gasLimit),'ApprovedGasLimitExceeded');
                return journal.submit(selected,{tx,nonce:String(BigInt(nonce)),chainId:profile.chainId,
                    requestId:approved.digest,action:'smartAccountExecute'},async()=>{
                    check(same(await wallet(),owner)&&BigInt(await rpc('eth_getTransactionCount',[owner,'pending']))===BigInt(nonce),
                        'WalletNonceOrAccountChanged');
                    check(JSON.stringify(await refresh())===JSON.stringify(approved),'SmartAccountReviewChanged');
                    const hash=await rpc('eth_sendTransaction',[tx]);
                    check(ethers.isHexString(hash,32),'WalletTransactionHashUnavailable');
                    return hash;
                },row=>verifyReceipt(row,row.hash));
            });
        },
        async history(){return journal.read(scope(await wallet()));},
        async recover(id,proofSources) {
            const selected=scope(await wallet());
            const row=journal.read(selected).find(entry=>entry.id===id);
            check(row,'UnknownSmartAccountJournalEntry');
            return reconcileJournalEntry({rpc,journal,scope:selected,row,proofSources,verify:hash=>verifyReceipt(row,hash)});
        },
    };
}

export function renderSmartAccountReview(container,review) {
    container.textContent=[
        '체인 '+review.chainId+' · 스마트 계정 '+review.account+' · 지갑 '+review.owner,
        '총 전송 '+review.totalValueWei+' wei · 최대 지갑 네트워크 비용 '+review.maximumWalletFeeWei+' wei',
        '계정 nonce '+review.auth.nonce+' · 승인 만료 '+review.auth.deadline+' (Unix 초)',
        ...review.calls.map((item,index)=>(index+1)+'. '+item.to+' · '+item.value+' wei · '+item.data),
        '승인 해시 '+review.digest,
    ].join('\n');
}
