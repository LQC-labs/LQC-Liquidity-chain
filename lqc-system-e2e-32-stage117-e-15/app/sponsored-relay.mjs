import {isIntentUserRoute,verifyIntentUserReceipt} from './intent-receipt.mjs';
import {isCreatorClaim,verifyCreatorReceipt} from './creator-receipt.mjs';
import {isLaunchpad,verifyLaunchpadReceipt} from './launchpad-receipt.mjs';
import {isStaking,verifyStakingReceipt} from './staking-receipt.mjs';
import {decodeFuturesOrder,isSponsoredFutures,verifyFuturesReceipt} from './futures-receipt.mjs';
import {isSponsoredLending,verifySponsoredLendingReceipt} from './lending-receipt.mjs';
import {verifySponsoredDexReceipt} from './dex-receipt.mjs';
import {createSolverJournal} from '../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs';
import {withRecoveryAnchor,reconcileJournalEntry} from '../../lqc-system-e2e-32-stage114-c/app/transaction-recovery.mjs';
export {renderConflictReview} from '../../lqc-system-e2e-32-stage114-c/app/conflict-review.mjs';

const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const check=(value,reason)=>{if(!value)throw Error(reason);};
const TYPES={
    Sponsorship:[['account','address'],['payer','address'],['token','address'],['maxTokenAmount','uint256'],
        ['executionDigest','bytes32'],['executionSignatureHash','bytes32'],['maxExecutionGas','uint256'],
        ['maxGas','uint256'],['maxGasPrice','uint256'],['maxCost','uint256'],['policyVersion','uint256']]
        .map(([name,type])=>({name,type})),
};
const ACCOUNT_SIGNATURE=[{name:'hash',type:'bytes32'},{name:'epoch',type:'uint256'}];

export function sponsorshipSigningPayload(ethers,chainId,relay,sponsorship,epoch) {
    const relayDomain={name:'LQC Sponsored Relay',version:'1',chainId,verifyingContract:relay};
    const digest=ethers.TypedDataEncoder.hash(relayDomain,TYPES,sponsorship);
    const accountDomain={name:'LQC Smart Account',version:'1',chainId,verifyingContract:sponsorship.account};
    const typedData=ethers.TypedDataEncoder.getPayload(accountDomain,{AccountSignature:ACCOUNT_SIGNATURE},
        {hash:digest,epoch});
    return {digest,typedData};
}

export function createSponsoredRelayClient(provider,profile,storage,locks,ethers) {
    const rpc=(method,params=[])=>provider.request({method,params});
    const relay=ethers.getAddress(profile.relay);
    const journal=withRecoveryAnchor(createSolverJournal(storage,locks,ethers),rpc);
    const abi=new ethers.Interface([
        'function sponsor(tuple(address to,uint256 value,bytes data)[] calls,tuple(bytes32 callsHash,address executor,uint256 nonce,uint256 epoch,uint256 deadline,uint256 maxGasPrice) auth,bytes executionSignature,tuple(address account,address payer,address token,uint256 maxTokenAmount,bytes32 executionDigest,bytes32 executionSignatureHash,uint256 maxExecutionGas,uint256 maxGas,uint256 maxGasPrice,uint256 maxCost,uint256 policyVersion) s,bytes sponsorshipSignature) returns(bool)',
        'function spent(bytes32) view returns(bool)',
    'function extensions() view returns(address)',
    'function lendingGasless() view returns(address)',
    'function dexGasless() view returns(address)',
    'function budgetManager() view returns(address)',
    'function settledReceipt(bytes32) view returns(bool)',
        'event SponsorshipReserved(bytes32 indexed digest,address indexed account,address indexed payer,uint256 maximumWei)',
        'event SponsoredResult(bytes32 indexed digest,bool success,uint256 measuredGas,uint256 gasPrice)',
    ]);
    const tokenABI=new ethers.Interface(['function transfer(address,uint256)']);
    async function wallet() {
        const [chain,accounts]=await Promise.all([rpc('eth_chainId'),rpc('eth_accounts')]);
        check(BigInt(chain)===BigInt(profile.chainId)&&accounts?.[0],'SponsorWalletOrChainMismatch');
        const payer=ethers.getAddress(accounts[0]);
        return {chainId:profile.chainId,book:relay,wallet:payer,key:['lqc.sponsored-relay',chain,payer,relay,profile.runtimeHash].join(':')};
    }
    async function runtime(tag) {
        const code=await rpc('eth_getCode',[relay,tag]);
        check(code!=='0x'&&same(ethers.keccak256(code),profile.runtimeHash),'SponsoredRelayRuntimeMismatch');
    }
    async function review(signed) {
        const {calls,auth,executionSignature,sponsorship:s,sponsorshipSignature}=signed;
        const scope=await wallet();
        check(same(s.payer,scope.wallet)&&same(auth.executor,relay),'SponsorOrExecutorMismatch');
        let recipient,amount,swap,lending,futures,extension;
        if(isStaking(profile,calls)||isLaunchpad(profile,calls)||isCreatorClaim(profile,calls)||isIntentUserRoute(profile,calls)){
            await runtime('latest');
            const binding=await rpc('eth_call',[{to:relay,data:abi.encodeFunctionData('extensions')},'latest']);
            const [routes]=abi.decodeFunctionResult('extensions',binding);
            const code=await rpc('eth_getCode',[routes,'latest']);
            check(same(routes,profile.extensions.address)&&code!=='0x'&&
                same(ethers.keccak256(code),profile.extensions.runtimeHash),'ServiceRegistryMismatch');
            const routeAbi=new ethers.Interface([
                'function version() view returns(uint256)',
                'function inspect(tuple(address to,uint256 value,bytes data)[],address,uint256) view returns(tuple(address adapter,address token,address target,uint256 amount,uint256 usd,bytes context))',
            ]);
            const raw=await rpc('eth_call',[{to:routes,data:routeAbi.encodeFunctionData('version')},'latest']);
            const [version]=routeAbi.decodeFunctionResult('version',raw);
            const result=await rpc('eth_call',[{to:routes,data:routeAbi.encodeFunctionData('inspect',[calls,s.account,version])},'latest']);
            const [order]=routeAbi.decodeFunctionResult('inspect',result);
            check(same(order.token,s.token)&&order.adapter!==ethers.ZeroAddress,'ServiceTokenMismatch');
            recipient=ethers.getAddress(s.account);
            amount=order.amount;
            extension=Object.freeze({target:order.target,usd:String(order.usd),version:String(version)});
        } else if(isSponsoredFutures(profile,calls)){
            const order=decodeFuturesOrder(ethers,profile,calls,s.account);
            const code=await rpc('eth_getCode',[profile.futures.engine,'latest']);
            check(code!=='0x'&&same(ethers.keccak256(code),profile.futures.engineRuntimeHash)&&
                same(s.token,profile.futures.collateral),'SponsoredFuturesBindingMismatch');
            recipient=ethers.getAddress(s.account);
            amount=order.margin;
            futures=Object.freeze({market:String(order.marketId),action:Number(order.action),sizeUsd:String(order.sizeUsd),
                priceLimit:String(order.priceLimit),positionId:String(order.positionId),nonce:String(order.nonce)});
        } else if(isSponsoredLending(profile,calls)){
            const lendingABI=new ethers.Interface([
                'function validate(tuple(address to,uint256 value,bytes data)[] calls,address account) view returns(tuple(uint8 action,bytes32 market,address token,uint256 amount,uint256 usd))',
            ]);
            await runtime('latest');
            const raw=await rpc('eth_call',[{to:relay,data:abi.encodeFunctionData('lendingGasless')},'latest']);
            const [adapter]=abi.decodeFunctionResult('lendingGasless',raw);
            check(same(adapter,profile.lending.adapter),'SponsoredLendingAdapterMismatch');
            const code=await rpc('eth_getCode',[adapter,'latest']);
            check(code!=='0x'&&same(ethers.keccak256(code),profile.lending.adapterRuntimeHash),'SponsoredLendingRuntimeMismatch');
            const data=await rpc('eth_call',[{to:adapter,data:lendingABI.encodeFunctionData('validate',[calls,s.account])},'latest']);
            const [order]=lendingABI.decodeFunctionResult('validate',data);
            check(same(order.token,s.token),'SponsoredLendingTokenMismatch');
            recipient=ethers.getAddress(s.account);
            amount=order.amount;
            lending=Object.freeze({core:profile.lending.core,action:Number(order.action),market:order.market,priority:order.action===4n});
        } else if(calls.length===1){
            check(same(calls[0].to,s.token)&&BigInt(calls[0].value)===0n,'UnsupportedSponsoredCall');
            [recipient,amount]=tokenABI.decodeFunctionData('transfer',calls[0].data);
        } else {
            const dex=profile.dex;
            check(dex&&calls.length===3&&same(calls[1].to,dex.router),'UnsupportedSponsoredCall');
            const dexABI=new ethers.Interface([
                'function validate(tuple(address to,uint256 value,bytes data)[] calls,address account,uint256 expires) view returns(tuple(address tokenIn,address tokenOut,uint256 amountIn,uint256 minOut,uint256 usd))',
            ]);
            await runtime('latest');
            const active=await rpc('eth_call',[{to:relay,data:abi.encodeFunctionData('dexGasless')},'latest']);
            const [adapter]=abi.decodeFunctionResult('dexGasless',active);
            check(same(adapter,dex.adapter),'SponsoredDexAdapterMismatch');
            const adapterCode=await rpc('eth_getCode',[adapter,'latest']);
            check(adapterCode!=='0x'&&same(ethers.keccak256(adapterCode),dex.adapterRuntimeHash),'SponsoredDexRuntimeMismatch');
            const validated=await rpc('eth_call',[{to:adapter,data:dexABI.encodeFunctionData('validate',[calls,s.account,auth.deadline])},'latest']);
            const [route]=dexABI.decodeFunctionResult('validate',validated);
            check(same(route.tokenIn,s.token),'SponsoredDexTokenMismatch');
            recipient=ethers.getAddress(s.account);
            amount=route.amountIn;
            swap=Object.freeze({router:ethers.getAddress(dex.router),tokenOut:route.tokenOut,
                minOut:String(route.minOut),usdE18:String(route.usd)});
        }
        const cap=BigInt(s.maxCost);
        check((amount>0n||futures)&&amount<=BigInt(s.maxTokenAmount)&&cap>0n&&cap===BigInt(s.maxGas)*BigInt(s.maxGasPrice)&&
            BigInt(s.maxGas)<=BigInt(profile.maxGas)&&BigInt(s.maxGasPrice)<=BigInt(profile.maxGasPrice),'SponsoredCostOrAmountMismatch');
        const {digest}=sponsorshipSigningPayload(ethers,profile.chainId,relay,s,auth.epoch);
        const data=abi.encodeFunctionData('sponsor',[calls,auth,executionSignature,s,sponsorshipSignature]);
        const tx={from:scope.wallet,to:relay,data,value:'0x0',gas:ethers.toQuantity(s.maxGas),
            gasPrice:ethers.toQuantity(s.maxGasPrice)};
        await runtime('latest');
        const managerResult=await rpc('eth_call',[{to:relay,data:abi.encodeFunctionData('budgetManager')},'latest']);
        const [manager]=abi.decodeFunctionResult('budgetManager',managerResult);
        const budgetAbi=new ethers.Interface(['function monthlyBudgetStatusFor(uint256,bool) view returns(bool)']);
        const lane=lending?.priority===true||futures?.action===1||futures?.action===2;
        const availability=await rpc('eth_call',[{to:manager,data:budgetAbi.encodeFunctionData('monthlyBudgetStatusFor',[cap,lane])},'latest']);
        check(budgetAbi.decodeFunctionResult('monthlyBudgetStatusFor',availability)[0],'MonthlySponsorshipUnavailable');
        const balance=await rpc('eth_getBalance',[scope.wallet,'latest']);
        check(BigInt(balance)>=cap,'SponsorGasBalanceInsufficient');
        const [simulated,estimated]=await Promise.all([rpc('eth_call',[tx,'latest']),rpc('eth_estimateGas',[tx])]);
        check(abi.decodeFunctionResult('sponsor',simulated)[0]&&BigInt(estimated)<=BigInt(s.maxGas),'SponsoredSimulationFailed');
        check((await wallet()).key===scope.key,'SponsorWalletChanged');
        return Object.freeze({chainId:profile.chainId,account:ethers.getAddress(s.account),payer:scope.wallet,relay,
            digest,token:ethers.getAddress(s.token),recipient,amount:String(amount),swap,lending,futures,extension,maxCostWei:String(cap),
            policyVersion:String(s.policyVersion),deadline:String(auth.deadline),tx:Object.freeze(tx)});
    }

    async function verify(row,hash) {
        const [tx,receipt,head]=await Promise.all([rpc('eth_getTransactionByHash',[hash]),
            rpc('eth_getTransactionReceipt',[hash]),rpc('eth_getBlockByNumber',['finalized',false])]);
        if(!receipt||BigInt(head.number)<BigInt(receipt.blockNumber))return {status:'PENDING'};
        check(same(tx?.hash,hash)&&same(receipt.transactionHash,hash)&&same(tx.from,row.tx.from)&&same(tx.to,relay)&&
            same(tx.input,row.tx.data)&&BigInt(tx.nonce)===BigInt(row.tx.nonce)&&BigInt(tx.value)===0n&&
            same(tx.blockHash,receipt.blockHash)&&BigInt(tx.blockNumber)===BigInt(receipt.blockNumber)&&
            (tx.chainId==null||BigInt(tx.chainId)===BigInt(profile.chainId)),'SponsoredTransactionMismatch');
        const block=await rpc('eth_getBlockByNumber',[receipt.blockNumber,false]);
        check(same(block?.hash,receipt.blockHash)&&same(block.transactions?.[Number(BigInt(receipt.transactionIndex))],hash),
            'SponsoredReceiptMismatch');
        const [calls,auth,,s]=abi.decodeFunctionData('sponsor',row.tx.data);
        const {digest}=sponsorshipSigningPayload(ethers,profile.chainId,relay,s.toObject(),auth.epoch);
        check(digest===row.requestId&&same(s.payer,row.tx.from)&&['0x0','0x1'].includes(receipt.status),'SponsoredAuthorizationMismatch');
        const gas=BigInt(receipt.gasUsed),price=BigInt(receipt.effectiveGasPrice);
        check(gas>0n&&price>=0n,'InvalidSponsoredReceiptGas');
        const actualCost=gas*price;
        const aboveCap=gas>s.maxGas||price>s.maxGasPrice||actualCost>s.maxCost;
        let success=false,reservedWei=0n;
        if(receipt.status==='0x1'){
            const logs=name=>receipt.logs.filter(log=>same(log.address,relay)&&
                log.topics[0]===abi.getEvent(name).topicHash).map(log=>abi.parseLog(log).args);
            const reservations=logs('SponsorshipReserved'),outcomes=logs('SponsoredResult');
            const [reservation]=reservations,[outcome]=outcomes;
            check(reservations.length===1&&outcomes.length===1&&reservation.digest===digest&&outcome.digest===digest&&
                same(reservation.account,s.account)&&same(reservation.payer,s.payer)&&reservation.maximumWei===s.maxCost&&
                outcome.gasPrice===price&&outcome.measuredGas>0n&&outcome.measuredGas<=BigInt(tx.gas),'SponsoredLedgerMismatch');
            const at={blockHash:receipt.blockHash,requireCanonical:true};
            await runtime(at);
            const charged=await rpc('eth_call',[{to:relay,data:abi.encodeFunctionData('spent',[digest])},at]);
            check(abi.decodeFunctionResult('spent',charged)[0],'SponsoredLedgerMismatch');
            success=outcome.success;
            reservedWei=reservation.maximumWei;
        }
        if(isIntentUserRoute(profile,calls))await verifyIntentUserReceipt(rpc,ethers,profile,calls,s.account,receipt,success,s.maxTokenAmount);
        else if(isCreatorClaim(profile,calls))await verifyCreatorReceipt(rpc,ethers,profile,calls,s.account,receipt,success,s.maxTokenAmount);
        else if(isLaunchpad(profile,calls))await verifyLaunchpadReceipt(rpc,ethers,profile,calls,s.account,receipt,success,s.maxTokenAmount);
        else if(isStaking(profile,calls))await verifyStakingReceipt(rpc,ethers,profile,calls,s.account,receipt,success,s.maxTokenAmount);
        else if(isSponsoredFutures(profile,calls))await verifyFuturesReceipt(rpc,ethers,profile,calls,s.account,receipt,success);
        else if(isSponsoredLending(profile,calls))verifySponsoredLendingReceipt(ethers,profile,calls,s.account,receipt,success);
        else verifySponsoredDexReceipt(ethers,profile,calls,s.account,receipt,success);
        const [canonical,finalized,scope]=await Promise.all([rpc('eth_getBlockByNumber',[receipt.blockNumber,false]),
            rpc('eth_getBlockByNumber',[head.number,false]),wallet()]);
        check(same(canonical?.hash,receipt.blockHash)&&same(finalized?.hash,head.hash)&&same(scope.wallet,row.tx.from),
            'SponsoredFinalityOrWalletChanged');
        return {status:success?'CONFIRMED':'FAILED',executionOnly:true,
            feeEvidence:{chainId:profile.chainId,digest,txHash:hash,blockHash:receipt.blockHash,blockNumber:String(BigInt(receipt.blockNumber)),
                policyVersion:String(s.policyVersion),gasUsed:String(gas),effectiveGasPriceWei:String(price),
                payer:s.payer,actualWei:String(actualCost),reservedWei:String(reservedWei),
                outcome:success?'SUCCESS':receipt.status==='0x0'?'OUTER_REVERT':'EXECUTION_REVERT',
                settlement:aboveCap?'HALT_REVIEW':'INDEPENDENT_PROOF_REQUIRED'}};
    }

    return {review,
        async submit(signed,approved) {
            const scope=await wallet();
            check(locks?.request,'SponsorJournalLockRequired');
            return locks.request(scope.key+':sponsor-review',async()=>{
                const rows=journal.read(scope);
                check(!rows.some(row=>row.feeEvidence?.settlement==='HALT_REVIEW'),'SponsoredAccountingHalt');
                check(!rows.some(row=>!row.finalized&&!row.rejected),'SponsorSubmissionUnresolved');
                check(!rows.some(row=>row.requestId===approved.digest&&!row.rejected),'SponsoredApprovalAlreadyUsed');
                const externallyReverted=rows.filter(row=>row.feeEvidence?.outcome==='OUTER_REVERT');
                if(externallyReverted.length){
                    const finalized=await rpc('eth_getBlockByNumber',['finalized',false]);
                    check(ethers.isHexString(finalized?.hash,32),'SponsorSettlementFinalityUnavailable');
                    const tag={blockHash:finalized.hash,requireCanonical:true};
                    await runtime(tag);
                    for(const row of externallyReverted){
                        const result=await rpc('eth_call',[{to:relay,data:abi.encodeFunctionData('settledReceipt',[row.hash])},tag]);
                        check(abi.decodeFunctionResult('settledReceipt',result)[0],'UnsettledOuterRevert');
                    }
                }
                const fresh=await review(signed);
                check(JSON.stringify(approved)===JSON.stringify(fresh),'SponsoredReviewChanged');
                check(same(scope.wallet,fresh.payer)&&(await wallet()).key===scope.key,'SponsorWalletChanged');
                const nonce=await rpc('eth_getTransactionCount',[scope.wallet,'pending']);
                const tx={...fresh.tx,nonce};
                return journal.submit(scope,{tx,nonce:String(BigInt(nonce)),chainId:profile.chainId,
                    requestId:fresh.digest,action:'sponsoredRelay'},async()=>{
                    check((await wallet()).key===scope.key&&BigInt(await rpc('eth_getTransactionCount',[scope.wallet,'pending']))===BigInt(nonce),
                        'SponsorWalletOrNonceChanged');
                    check(JSON.stringify(await review(signed))===JSON.stringify(approved),'SponsoredReviewChanged');
                    const hash=await rpc('eth_sendTransaction',[tx]);
                    check(ethers.isHexString(hash,32),'SponsorTransactionHashUnavailable');
                    return hash;
                },row=>verify(row,row.hash));
            });
        },
        async history(){return journal.read(await wallet());},
        async recover(id,proofSources) {
            const scope=await wallet();
            const row=journal.read(scope).find(entry=>entry.id===id);
            check(row,'UnknownSponsoredJournalEntry');
            let feeEvidence;
            const journalWithFeeEvidence={...journal,update:(owner,entry,fields)=>journal.update(owner,entry,
                fields.finalized&&feeEvidence?{...fields,feeEvidence}:fields)};
            return reconcileJournalEntry({rpc,journal:journalWithFeeEvidence,scope,row,proofSources,verify:async hash=>{
                const checked=await verify(row,hash);
                feeEvidence=checked.feeEvidence;
                return checked;
            }});
        },
    };
}
