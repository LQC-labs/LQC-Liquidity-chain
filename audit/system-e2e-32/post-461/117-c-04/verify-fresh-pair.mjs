import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {Interface,ZeroHash,getAddress,isHexString,keccak256,toBeHex,toQuantity,toUtf8Bytes}
    from '../../../../dex/node_modules/ethers/lib.esm/index.js';
import {bsc97Witnesses} from './implementation-monitor.mjs';

const load=file=>JSON.parse(readFileSync(file,'utf8'));
const evidence=load(new URL('./provider-observation.json',import.meta.url));
const providerEvidence=load(new URL('./bsc97-observation.json',import.meta.url));
const slot=toBeHex(BigInt(keccak256(toUtf8Bytes('eip1967.proxy.implementation')))-1n,32);
const sha=b=>createHash('sha256').update(b).digest('hex');
const proxy=evidence.pyth.proxy;
const approvals=new Interface([
    'function verification_fee() view returns(uint256)','function version() view returns(string)',
    'function isValidSigner(address) view returns(bool)','function getTrustedSignerExpiry(address) view returns(uint256)',
    'function verifyUpdate(bytes) payable returns(bytes,address)',
]);
const lookup=(name)=>load(new URL('../../out/'+name+'.sol/'+name+'.json',import.meta.url));
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const genesis='0x6d3c66c5357ec91d5c43af47e234a939b22557cbb552dc45bebbceeed90fbe34';

export async function localDecode(timestamp,verified,redstone,policy) {
    const {PYTH_PRO_API_KEY:_,...childEnv}=process.env;
    const child=spawn(join(homedir(),'.foundry/bin/anvil'),['--host','127.0.0.1','--port','0','--chain-id','97',
        '--hardfork','shanghai','--timestamp',String(timestamp)],{stdio:['ignore','pipe','ignore'],env:childEnv});
    try{
        const port=await new Promise((resolve,reject)=>{
            let output='';
            const timer=setTimeout(()=>reject(Error('LOCAL_ANVIL_TIMEOUT')),8000);
            const finish=(error,result)=>{clearTimeout(timer);if(error)reject(error);else resolve(result);};
            child.once('error',()=>finish(Error('LOCAL_ANVIL_START_FAILED')));
            child.once('exit',()=>finish(Error('LOCAL_ANVIL_EXITED')));
            child.stdout.on('data',text=>{
                output+=text;
                const result=output.match(/Listening on 127\.0\.0\.1:(\d+)/);
                if(result)finish(null,result[1]);
            });
        });
        const rpc=async(method,params=[])=>{
            assert(['eth_call','eth_getBlockByNumber','eth_chainId'].includes(method),'LOCAL_READ_ONLY');
            const response=await fetch('http://127.0.0.1:'+port,{method:'POST',headers:{'content-type':'application/json'},
                body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(5000)});
            if(!response.ok)throw Error('LOCAL_HTTP_'+response.status);
            const result=await response.json();
            if(!Object.hasOwn(result,'result'))throw Error('LOCAL_'+method+'_RPC_'+result.error?.code);
            return result.result;
        };
        assert.equal(await rpc('eth_chainId'),'0x61');
        const head=await rpc('eth_getBlockByNumber',['latest',false]);
        assert.equal(BigInt(head.timestamp),timestamp);
        const library = '0x1000000000000000000000000000000000000003';
        const libraryRuntime = await rpc('eth_call',[{data:lookup('PythLazerLib').bytecode.object},head.number]);
        assert(isHexString(libraryRuntime)&&libraryRuntime!=='0x','LOCAL_LIBRARY_RUNTIME_UNAVAILABLE');
        const libraryState = {[library]:{code:libraryRuntime}};
        async function call(name,args,target,fn,makeData){
            const artifact=lookup(name);
            const abi=new Interface(artifact.abi);
            let creation=artifact.bytecode.object;
            for(const libraries of Object.values(artifact.bytecode.linkReferences)){
                for(const [name,references] of Object.entries(libraries)){
                    assert.equal(name,'PythLazerLib','LOCAL_UNEXPECTED_LIBRARY');
                    for(const {start,length} of references){
                        assert.equal(length,20,'LOCAL_INVALID_LIBRARY_LINK');
                        const offset=2+start*2;
                        creation=creation.slice(0,offset)+library.slice(2)+creation.slice(offset+length*2);
                    }
                }
            }
            assert(isHexString(creation),'LOCAL_UNLINKED_BYTECODE');
            const initcode=creation+abi.encodeDeploy(args).slice(2);
            const runtime=await rpc('eth_call',[{data:initcode},head.number]);
            assert(isHexString(runtime)&&runtime!=='0x','LOCAL_RUNTIME_UNAVAILABLE');
            const result=await rpc('eth_call',[{to:target,data:makeData(abi)},head.number,{...libraryState,[target]:{code:runtime}}]);
            return abi.decodeFunctionResult(fn,result);
        }
        return await Promise.all([
            call('LQCPythLazerBtcDecoderN08',[3],'0x1000000000000000000000000000000000000001','decodeVerifiedBtcUsdUs',
                abi=>abi.encodeFunctionData('decodeVerifiedBtcUsdUs',[verified,1])),
            call('LQCRedStoneBtcConsumerN18',[97,policy.sourceDecimals,policy.policyEvidenceHash],
                '0x1000000000000000000000000000000000000002','readAuthenticatedBtcUsdMs',
                abi=>abi.encodeFunctionData('readAuthenticatedBtcUsdMs')+redstone.slice(2)),
        ]);
    }finally{child.kill('SIGTERM');}
}

async function main(){
    const key=process.env.PYTH_PRO_API_KEY?.trim();
    if(!key)throw Error('PYTH_PRO_API_KEY_NOT_CONFIGURED');
    if(process.argv.length!==4)throw Error('REVIEWED_POLICY_AND_REDSTONE_SUFFIX_REQUIRED');
    const policy=load(process.argv[2]);
    if(policy.service!=='redstone-primary-prod'||policy.feed!=='BTC'||!Number.isInteger(policy.sourceDecimals)||
        policy.sourceDecimals<0||policy.sourceDecimals>18||!isHexString(policy.policyEvidenceHash,32)||
        policy.policyEvidenceHash===ZeroHash)throw Error('REVIEWED_REDSTONE_POLICY_REQUIRED');
    const redstone=readFileSync(process.argv[3],'utf8').trim();
    if(!/^0x(?:[0-9a-f]{2})+$/i.test(redstone)||redstone.length>131074)throw Error('REDSTONE_SIGNED_SUFFIX_REQUIRED');
    const response=await fetch('https://pyth-lazer.dourolabs.app/v1/latest_price',{method:'POST',redirect:'error',
        headers:{'user-agent':'LQC-Futures/1.0',authorization:'Bearer '+key,'content-type':'application/json'},
        body:JSON.stringify({priceFeedIds:[1],channel:'fixed_rate@200ms',formats:['evm'],
            properties:['price','exponent','feedUpdateTimestamp'],jsonBinaryEncoding:'hex'}),
        signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw Error('PYTH_HTTP_'+response.status);
    const raw=(await response.json())?.evm?.data;
    if(typeof raw!=='string'||!/^\b(?:0x)?[0-9a-f]+$/i.test(raw))throw Error('PYTH_SIGNED_EVM_ENVELOPE_REQUIRED');
    const signed='0x'+raw.replace(/^0x/i,'');
    if(!isHexString(signed)||signed.length>131074)throw Error('PYTH_SIGNED_EVM_ENVELOPE_REQUIRED');
    const encoded=Buffer.from(signed.slice(2),'hex');
    // This untrusted timestamp only determines when to attempt official verification.
    if(encoded.length<83||encoded.readUInt32BE(0)!==706910618||encoded.readUInt16BE(69)!==encoded.length-71)
        throw Error('PYTH_SIGNED_EVM_ENVELOPE_REQUIRED');
    const envelopeTimestamp=encoded.readBigUInt64BE(75);
    const witnesses=bsc97Witnesses();
    const block=(rpc,tag)=>rpc('eth_getBlockByNumber',[tag,false]);
    await Promise.all(witnesses.map(async ({rpc})=>{
        if(await rpc('eth_chainId',[])!=='0x61'||(await block(rpc,'0x0'))?.hash!==genesis)
            throw Error('WRONG_BSC97_CHAIN');
    }));
    let anchor;
    for(let attempt=0;attempt<8;attempt++){
        const heads=await Promise.all(witnesses.map(({rpc})=>block(rpc,'finalized')));
        const tag=heads.reduce((a,b)=>BigInt(a.number)<=BigInt(b.number)?a:b).number;
        const [a,b]=await Promise.all(witnesses.map(({rpc})=>block(rpc,tag)));
        if(!a||!b||a.hash!==b.hash||a.timestamp!==b.timestamp)throw Error('FINALIZED_BLOCK_DISAGREEMENT');
        if(BigInt(a.timestamp)*1_000_000n>=envelopeTimestamp){anchor=a;break;}
        if(attempt<7)await pause(700);
    }
    if(!anchor)throw Error('PACKAGE_NOT_YET_COVERED_BY_FINALIZED_BLOCK');
    const [verified]=await Promise.all(witnesses.map(async ({rpc})=>{
        const at=anchor.number;
        const call=(fn,args=[],value='0x0')=>rpc('eth_call',[{to:proxy,data:approvals.encodeFunctionData(fn,args),value},at])
            .then(result=>approvals.decodeFunctionResult(fn,result));
        const [storage,code,[fee],[version],[valid],[expiry]]=await Promise.all([
            rpc('eth_getStorageAt',[proxy,slot,at]),rpc('eth_getCode',[proxy,at]),call('verification_fee'),call('version'),
            call('isValidSigner',[evidence.pyth.priorSigner]),call('getTrustedSignerExpiry',[evidence.pyth.priorSigner])
        ]);
        const approved=providerEvidence.policy;
        const impl=getAddress('0x'+storage.slice(-40));
        if(keccak256(code)!==approved.proxyHash||impl!==approved.implementation||
            keccak256(await rpc('eth_getCode',[impl,at]))!==approved.implementationHash||
            version!==approved.version||String(fee)!==approved.fee||String(expiry)!==approved.signerExpiry||!valid)
            throw Error('PYTH_POLICY_CHANGED');
        const [payload,signer]=await call('verifyUpdate',[signed],toQuantity(fee));
        if(signer!==evidence.pyth.priorSigner||keccak256(payload)!==keccak256('0x'+encoded.subarray(71).toString('hex')))
            throw Error('PYTH_SIGNED_PAYLOAD_MISMATCH');
        if((await block(rpc,at)).hash!==anchor.hash)throw Error('FINALIZED_BLOCK_CHANGED');
        return payload;
    })).then(result=>{
        if(result[0]!==result[1])throw Error('VERIFIER_RPC_DISAGREEMENT');
        return result;
    });
    const now=BigInt(anchor.timestamp);
    const [[pyth,pTime],[red,rTimeMs]]=await localDecode(now,verified,redstone,policy);
    const nowUs=now*1_000_000n;
    const rTime=rTimeMs*1000n;
    const delta=(a,b)=>a>=b?a-b:b-a;
    if(pTime<=0n||rTime<=0n||nowUs-pTime<0n||nowUs-rTime<0n||
        nowUs-pTime>120_000_000n||nowUs-rTime>120_000_000n||delta(pTime,rTime)>30_000_000n||
        pyth<=0n||red<=0n||delta(pyth,red)*10000n>red*500n)throw Error('PAIR_POLICY_REJECTED');
    console.log(JSON.stringify({status:'READ_ONLY_PAIR_PASS',block:Number(BigInt(anchor.number)),blockHash:anchor.hash,
        pythPrice18:String(pyth),redStonePrice18:String(red),pythAgeUs:String(nowUs-pTime),redStoneAgeUs:String(nowUs-rTime),
        skewUs:String(delta(pTime,rTime)),pythSignedSHA256:sha(encoded),redStoneSuffixSHA256:sha(Buffer.from(redstone.slice(2),'hex')),
        redStonePolicyEvidenceHash:policy.policyEvidenceHash},null,2));
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main().catch(error=>{
    const safe=/^(?:PYTH_[A-Z0-9_]+|REDSTONE_[A-Z0-9_]+|REVIEWED_[A-Z0-9_]+|WRONG_BSC97_CHAIN|FINALIZED_[A-Z0-9_]+|PACKAGE_NOT_YET_COVERED_BY_FINALIZED_BLOCK|LOCAL_[A-Z0-9_]+|VERIFIER_RPC_DISAGREEMENT|PAIR_POLICY_REJECTED)$/;
    console.error('BLOCKED '+(safe.test(error.message)?error.message:'PAIR_VERIFICATION_UNAVAILABLE'));
    process.exitCode=1;
});
