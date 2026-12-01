import {isIntentUserRoute,verifyIntentUserReceipt} from '../../lqc-system-e2e-32-stage117-e-15/app/intent-receipt.mjs';
import {isCreatorClaim,verifyCreatorReceipt} from '../../lqc-system-e2e-32-stage117-e-15/app/creator-receipt.mjs';
import {isLaunchpad,verifyLaunchpadReceipt} from '../../lqc-system-e2e-32-stage117-e-15/app/launchpad-receipt.mjs';
import {isStaking,verifyStakingReceipt} from '../../lqc-system-e2e-32-stage117-e-15/app/staking-receipt.mjs';
import {decodeFuturesOrder,isSponsoredFutures,verifyFuturesReceipt} from '../../lqc-system-e2e-32-stage117-e-15/app/futures-receipt.mjs';
import {isSponsoredLending,verifySponsoredLendingReceipt} from '../../lqc-system-e2e-32-stage117-e-15/app/lending-receipt.mjs';
import {verifySponsoredDexReceipt} from '../../lqc-system-e2e-32-stage117-e-15/app/dex-receipt.mjs';
import {sponsorshipSigningPayload} from '../../lqc-system-e2e-32-stage117-e-15/app/sponsored-relay.mjs';

const GENESIS_BSC97='0x6d3c66c5357ec91d5c43af47e234a939b22557cbb552dc45bebbceeed90fbe34';
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const check=(ok,message)=>{if(!ok)throw Error(message);};
const quantity=value=>typeof value==='string'&&/^0x[0-9a-f]+$/i.test(value);
const parse=value=>{check(quantity(value),'InvalidReceiptQuantity');return BigInt(value);};

export function verifyReceiptEnvelope(tx, receipt, payer, relay) {
    check(same(tx.from,payer)&&same(receipt.from,payer)&&same(tx.to,relay)&&same(receipt.to,relay)&&
        receipt.contractAddress===null&&parse(tx.transactionIndex)===parse(receipt.transactionIndex),
        'SettlementReceiptIdentityMismatch');
    const gasUsed=parse(receipt.gasUsed),effectiveGasPrice=parse(receipt.effectiveGasPrice);
    const gasPriceCap=parse(tx.maxFeePerGas ?? tx.gasPrice);
    check(gasUsed>0n&&gasUsed<=parse(tx.gas)&&effectiveGasPrice<=gasPriceCap&&
        (tx.maxFeePerGas!=null||effectiveGasPrice===gasPriceCap),'SettlementReceiptGasMismatch');
    return {gasUsed,effectiveGasPrice};
}

/** Returns unsigned proof data. The caller independently controls the attestor and the two RPC sources. */
export async function verifyReceiptCost(witnesses,profile,row,ethers) {
    check(witnesses.length===2&&witnesses[0].id&&witnesses[1].id&&witnesses[0].id!==witnesses[1].id&&witnesses[0].rpc!==witnesses[1].rpc,
        'IndependentSettlementWitnessesRequired');
    check(row.finalized&&!row.conflict&&!row.rejected&&row.feeEvidence&&ethers.isHexString(row.hash,32),
        'MissingVerifiedSubmission');
    const relay=ethers.getAddress(profile.relay);
    check(profile.chainId===97&&row.chainId===97&&same(row.tx.to,relay)&&same(row.feeEvidence.txHash,row.hash),
        'WrongSettlementScope');
    const abi=new ethers.Interface([
        'function sponsor(tuple(address to,uint256 value,bytes data)[] calls,tuple(bytes32 callsHash,address executor,uint256 nonce,uint256 epoch,uint256 deadline,uint256 maxGasPrice) auth,bytes executionSignature,tuple(address account,address payer,address token,uint256 maxTokenAmount,bytes32 executionDigest,bytes32 executionSignatureHash,uint256 maxExecutionGas,uint256 maxGas,uint256 maxGasPrice,uint256 maxCost,uint256 policyVersion) s,bytes sponsorshipSignature) returns(bool)',
        'function nativeQuote() view returns(address)',
        'function nativeUsdE18() view returns(uint256 price,uint256 observedAt)',
        'function spent(bytes32) view returns(bool)',
        'event SponsorshipReserved(bytes32 indexed digest,address indexed account,address indexed payer,uint256 maximumWei)',
        'event SponsoredResult(bytes32 indexed digest,bool success,uint256 measuredGas,uint256 gasPrice)',
    ]);
    const [calls,auth,,reservation]=abi.decodeFunctionData('sponsor',row.tx.data);
    const {digest}=sponsorshipSigningPayload(ethers,97,relay,reservation.toObject(),auth.epoch);
    check(same(digest,row.requestId)&&same(row.tx.from,reservation.payer)&&same(auth.executor,relay)&&
        reservation.maxCost===reservation.maxGas*reservation.maxGasPrice,'SettlementAuthorizationMismatch');

    const block=(rpc,tag)=>rpc('eth_getBlockByNumber',[tag,false]);
    const proofRecords=await Promise.all(witnesses.map(async({rpc})=>{
        const [chain,genesis,head,tx,receipt]=await Promise.all([
            rpc('eth_chainId',[]),block(rpc,'0x0'),block(rpc,'finalized'),
            rpc('eth_getTransactionByHash',[row.hash]),rpc('eth_getTransactionReceipt',[row.hash]),
        ]);
        check(parse(chain)===97n&&same(genesis?.hash,GENESIS_BSC97)&&ethers.isHexString(head?.hash,32),'SettlementChainOrFinalityMismatch');
        check(tx&&receipt&&ethers.isHexString(receipt.blockHash,32)&&same(tx.hash,row.hash)&&same(receipt.transactionHash,row.hash)&&
            same(tx.from,row.tx.from)&&same(tx.to,relay)&&same(tx.input,row.tx.data)&&parse(tx.nonce)===parse(row.tx.nonce)&&
            parse(tx.value)===0n&&parse(tx.chainId)===97n&&same(tx.blockHash,receipt.blockHash)&&
            parse(tx.blockNumber)===parse(receipt.blockNumber)&&['0x0','0x1'].includes(receipt.status),'SettlementTransactionMismatch');
        const number=parse(receipt.blockNumber),final=parse(head.number);
        check(number<=final,'SettlementReceiptUnfinalized');
        const included=await block(rpc,ethers.toQuantity(number));
        check(same(included?.hash,receipt.blockHash)&&parse(included.number)===number&&
            same(included.transactions?.[Number(parse(receipt.transactionIndex))],row.hash),'SettlementInclusionMismatch');
        const {gasUsed,effectiveGasPrice}=verifyReceiptEnvelope(tx,receipt,reservation.payer,relay);
        const events=name=>receipt.logs.filter(log=>same(log.address,relay)&&same(log.topics?.[0],abi.getEvent(name).topicHash))
            .map(log=>{
                check(!log.removed&&same(log.transactionHash,row.hash)&&same(log.blockHash,receipt.blockHash)&&
                    parse(log.transactionIndex)===parse(receipt.transactionIndex),'SettlementLogInclusionMismatch');
                return abi.parseLog(log).args;
            });
        const reserved=events('SponsorshipReserved'),results=events('SponsoredResult');
        let outcome=2,reservedWei=0n;
        if(receipt.status==='0x1'){
            const [entry]=reserved,[result]=results;
            check(reserved.length===1&&results.length===1&&same(entry.digest,digest)&&same(result.digest,digest)&&
                same(entry.account,reservation.account)&&same(entry.payer,reservation.payer)&&entry.maximumWei===reservation.maxCost&&
                result.gasPrice===effectiveGasPrice&&result.measuredGas>0n&&result.measuredGas<=parse(tx.gas),'SettlementEventMismatch');
            outcome=result.success?0:1;
            reservedWei=entry.maximumWei;
        } else {
            check(reserved.length===0&&results.length===0,'UnexpectedRevertLedger');
        }
        if(isIntentUserRoute(profile,calls))await verifyIntentUserReceipt(rpc,ethers,profile,calls,reservation.account,receipt,outcome===0,reservation.maxTokenAmount);
        else if(isCreatorClaim(profile,calls))await verifyCreatorReceipt(rpc,ethers,profile,calls,reservation.account,receipt,outcome===0,reservation.maxTokenAmount);
        else if(isLaunchpad(profile,calls))await verifyLaunchpadReceipt(rpc,ethers,profile,calls,reservation.account,receipt,outcome===0,reservation.maxTokenAmount);
        else if(isStaking(profile,calls))await verifyStakingReceipt(rpc,ethers,profile,calls,reservation.account,receipt,outcome===0,reservation.maxTokenAmount);
        else if(isSponsoredFutures(profile,calls))await verifyFuturesReceipt(rpc,ethers,profile,calls,reservation.account,receipt,outcome===0);
        else if(isSponsoredLending(profile,calls))verifySponsoredLendingReceipt(ethers,profile,calls,reservation.account,receipt,outcome===0);
        else {
            check(calls.length!==1||(same(calls[0].to,reservation.token)&&calls[0].data.startsWith('0xa9059cbb')),
                'UnknownSponsoredService');
            verifySponsoredDexReceipt(ethers,profile,calls,reservation.account,receipt,outcome===0);
        }
        const tag={blockHash:receipt.blockHash,requireCanonical:true};
        const runtime=await rpc('eth_getCode',[relay,tag]);
        check(runtime!=='0x'&&same(ethers.keccak256(runtime),profile.runtimeHash),'SettlementRelayRuntimeMismatch');
        if(outcome!==2){
            const result=await rpc('eth_call',[{to:relay,data:abi.encodeFunctionData('spent',[digest])},tag]);
            check(abi.decodeFunctionResult('spent',result)[0],'SettlementLedgerMismatch');
        }
        const at=await rpc('eth_call',[{to:relay,data:abi.encodeFunctionData('nativeQuote')},tag]);
        const quote=abi.decodeFunctionResult('nativeQuote',at)[0];
        check(quote!==ethers.ZeroAddress,'SettlementNativeQuoteUnavailable');
        const raw=await rpc('eth_call',[{to:quote,data:abi.encodeFunctionData('nativeUsdE18')},tag]);
        const [nativeUsdE18,observedAt]=abi.decodeFunctionResult('nativeUsdE18',raw);
        const timestamp=parse(included.timestamp);
        check(nativeUsdE18>0n&&observedAt>0n&&timestamp>=observedAt&&timestamp-observedAt<=120n,
            'SettlementNativeQuoteInvalid');
        const proof={digest,txHash:row.hash.toLowerCase(),blockHash:receipt.blockHash.toLowerCase(),
            payer:ethers.getAddress(reservation.payer),blockNumber:String(number),blockTimestamp:String(parse(included.timestamp)),
            transactionNonce:String(parse(tx.nonce)),gasUsed:String(gasUsed),effectiveGasPrice:String(effectiveGasPrice),
            signedMaximum:String(reservation.maxCost),outcome,nativeUsdE18:String(nativeUsdE18)};
        return {proof,reservedWei:String(reservedWei),head:{number:final,hash:head.hash},actualWei:gasUsed*effectiveGasPrice};
    }));
    const [a,b]=proofRecords;
    check(JSON.stringify(a.proof)===JSON.stringify(b.proof),'SettlementWitnessDisagreement');
    const lowest=a.head.number<b.head.number?a.head:b.head;
    const canonical=await Promise.all(witnesses.map(async({rpc},i)=>Promise.all([
        block(rpc,ethers.toQuantity(lowest.number)),block(rpc,ethers.toQuantity(a.proof.blockNumber)),
        block(rpc,ethers.toQuantity(proofRecords[i].head.number)),rpc('eth_chainId',[]),
    ])));
    check(canonical.every(([low,included,head,chain],i)=>same(low?.hash,lowest.hash)&&
        same(included?.hash,a.proof.blockHash)&&same(head?.hash,proofRecords[i].head.hash)&&parse(chain)===97n),
        'SettlementCanonicalViewChanged');
    const tracked=row.feeEvidence;
    const outcome=['SUCCESS','EXECUTION_REVERT','OUTER_REVERT'][a.proof.outcome];
    check(tracked.chainId===97&&tracked.outcome===outcome&&same(tracked.digest,a.proof.digest)&&
        same(tracked.blockHash,a.proof.blockHash)&&same(tracked.payer,a.proof.payer)&&
        tracked.blockNumber===a.proof.blockNumber&&tracked.gasUsed===a.proof.gasUsed&&
        tracked.effectiveGasPriceWei===a.proof.effectiveGasPrice&&tracked.policyVersion===String(reservation.policyVersion)&&
        tracked.actualWei===String(a.actualWei)&&tracked.reservedWei===a.reservedWei,'SettlementJournalDisagreement');
    const reserved=BigInt(a.reservedWei);
    const aboveCost=a.actualWei>reservation.maxCost;
    const aboveLimit=BigInt(a.proof.gasUsed)>reservation.maxGas||BigInt(a.proof.effectiveGasPrice)>reservation.maxGasPrice;
    return {status:aboveCost?'OVERRUN_REQUIRES_HALT':aboveLimit?'SIGNED_LIMIT_REVIEW':'ATTESTATION_REQUIRED',proof:a.proof,
        reservedWei:a.reservedWei,actualWei:String(a.actualWei),unusedWei:String(reserved>a.actualWei?reserved-a.actualWei:0n),
        witnesses:witnesses.map(source=>source.id),commonFinalized:{number:String(lowest.number),hash:lowest.hash}};
}
