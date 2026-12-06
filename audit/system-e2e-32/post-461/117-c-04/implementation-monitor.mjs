import {Interface,ZeroAddress,getAddress,isHexString,keccak256,toQuantity,toBeHex,toUtf8Bytes} from '../../../../dex/node_modules/ethers/lib.esm/index.js';

export const OBSERVATION_AGE = 30n;
const INCLUSION_BUFFER = 3n;
const BSC97_GENESIS = '0x6d3c66c5357ec91d5c43af47e234a939b22557cbb552dc45bebbceeed90fbe34';
const slot = toBeHex(BigInt(keccak256(toUtf8Bytes('eip1967.proxy.implementation')))-1n,32);
const policyAbi = new Interface([
    'function version() view returns(string)','function verification_fee() view returns(uint256)',
    'function getTrustedSignerExpiry(address) view returns(uint256)','function isValidSigner(address) view returns(bool)',
]);
const boundaryAbi = new Interface([
    'function expectedChainId() view returns(uint256)','function pythVerifier() view returns(address)',
    'function expectedImplementation() view returns(address)','function expectedImplementationHash() view returns(bytes32)',
    'function implementationObserver() view returns(address)','function implementationPolicyHash() view returns(bytes32)',
    'function pythSigner() view returns(address)','function pythSignerExpiry() view returns(uint256)',
    'function pythVersionHash() view returns(bytes32)','function pythFee() view returns(uint256)',
    'function MAX_OBSERVATION_AGE() view returns(uint256)',
    'function observationNonce() view returns(uint256)','function observationBlock() view returns(uint256)',
    'function verifierRetired() view returns(bool)',
    'function observeImplementation(uint256,uint256,bytes32,uint256,address,bytes32,bytes32)',
]);
const readMethods=new Set(['eth_chainId','eth_getBlockByNumber','eth_getStorageAt','eth_getCode','eth_call']);
const block=(rpc,tag)=>rpc('eth_getBlockByNumber',[tag,false]);
const fail=status=>({status,transaction:null});
const quantities=['number','timestamp'];
const validBlock=b=>isHexString(b?.hash,32)&&quantities.every(k=>/^0x[0-9a-f]+$/i.test(b[k]??''));
const sameBlock=(a,b)=>validBlock(a)&&validBlock(b)&&a.hash===b.hash&&
    quantities.every(k=>BigInt(a[k])===BigInt(b[k]));
const configuredRpc = Object.freeze([
    'https://bsc-testnet-rpc.publicnode.com',
    'https://data-seed-prebsc-2-s2.bnbchain.org:8545/',
]);

export function bsc97Witnesses() {
    return configuredRpc.map(endpoint=>({id:new URL(endpoint).hostname, async rpc(method,params=[]) {
        if(!readMethods.has(method)) throw Error('ReadOnly');
        const response=await fetch(endpoint,{method:'POST',redirect:'error',headers:{'content-type':'application/json'},
            body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(8000)});
        if(!response.ok) throw Error(method+' HTTP '+response.status);
        const data=await response.json();
        if(!Object.hasOwn(data,'result')) throw Error(method+' RPC '+data.error?.code);
        return data.result;
    }}));
}

async function getter(rpc,to,abi,name,tag,args=[]) {
    const data=abi.encodeFunctionData(name,args);
    return abi.decodeFunctionResult(name,await rpc('eth_call',[{to,data},tag]))[0];
}

async function observe(rpc,tag,proxy,signer) {
    const get=(name,args)=>getter(rpc,proxy,policyAbi,name,tag,args);
    const [raw,code,version,fee,expiry,signerValid]=await Promise.all([
        rpc('eth_getStorageAt',[proxy,slot,tag]),rpc('eth_getCode',[proxy,tag]),
        get('version'),get('verification_fee'),get('getTrustedSignerExpiry',[signer]),get('isValidSigner',[signer]),
    ]);
    if(!isHexString(raw,32)||!/^0x0{24}/i.test(raw)||code==='0x') throw Error('ProxyObservationInvalid');
    const implementation=getAddress('0x'+raw.slice(-40));
    const implementationCode=await rpc('eth_getCode',[implementation,tag]);
    if(implementation===ZeroAddress||implementationCode==='0x') throw Error('ImplementationUnavailable');
    return {proxyHash:keccak256(code),implementation,implementationHash:keccak256(implementationCode),
        version,versionHash:keccak256(toUtf8Bytes(version)),fee:String(fee),signerExpiry:String(expiry),signerValid};
}

export async function collectObservation(witnesses,{proxy,signer},clock=()=>BigInt(Math.floor(Date.now()/1000))) {
    if(witnesses.length!==2||!witnesses[0].id||!witnesses[1].id||witnesses[0].id===witnesses[1].id)
        return fail('BLOCKED_INDEPENDENT_RPC_REQUIRED');
    try{
        const rpcs=witnesses.map(w=>w.rpc);
        const heads=await Promise.all(rpcs.map(async rpc=>{
            const [id,genesis,head]=await Promise.all([rpc('eth_chainId'),block(rpc,'0x0'),block(rpc,'finalized')]);
            if(BigInt(id)!==97n||genesis?.hash!==BSC97_GENESIS||!validBlock(head)) throw Error('WrongChainOrFinality');
            return head;
        }));
        const tag=toQuantity(heads.map(h=>BigInt(h.number)).reduce((a,b)=>a<b?a:b));
        const anchors=await Promise.all(rpcs.map(rpc=>block(rpc,tag)));
        if(!sameBlock(...anchors))return fail('BLOCKED_FINALIZED_BLOCK_DISAGREES');
        const [anchor]=anchors;
        const identity={number:String(BigInt(anchor.number)),hash:anchor.hash,timestamp:String(BigInt(anchor.timestamp))};
        const observedAt=BigInt(identity.timestamp);
        const base={anchor:identity,providers:witnesses.map(w=>w.id),transaction:null};
        const results=await Promise.all(rpcs.map(rpc=>observe(rpc,tag,proxy,signer)));
        if(JSON.stringify(results[0])!==JSON.stringify(results[1])) return {...base,status:'BLOCKED_RPC_POLICY_DISAGREES'};
        const canonical=await Promise.all(rpcs.map(rpc=>block(rpc,tag)));
        if(!canonical.every(b=>sameBlock(anchor,b))) return {...base,status:'BLOCKED_FINALIZED_BLOCK_CHANGED'};
        const age=clock()-observedAt;
        const status=age<0n||age>=OBSERVATION_AGE?'BLOCKED_FINALITY_LATENCY':
            age>=OBSERVATION_AGE-INCLUSION_BUFFER?'BLOCKED_INCLUSION_WINDOW':'OBSERVED';
        return {...base,status,ageSeconds:String(age),usableSeconds:String(OBSERVATION_AGE-age),policy:results[0]};
    }catch(error){
        return {...fail('BLOCKED_RPC_UNAVAILABLE'),reason:/^(?:eth_[A-Za-z]+ (?:HTTP \d+|RPC -?\d+)|WrongChainOrFinality|ProxyObservationInvalid|ImplementationUnavailable)$/
            .test(error.message)?error.message:error.cause?.code??error.name};
    }
}

export async function prepareObservationCall(witnesses,config,clock=()=>BigInt(Math.floor(Date.now()/1000))) {
    if(!config.boundary||!config.boundaryHash||!config.observer) return fail('BLOCKED_BOUNDARY_NOT_CONFIGURED');
    // Signing and submission are intentionally outside the monitor.
    const observation=await collectObservation(witnesses,config,clock);
    if(observation.status!=='OBSERVED')return observation;
    const {policy,anchor}=observation;
    if(policy.proxyHash!==config.proxyHash||policy.implementation!==config.implementation||
        policy.implementationHash!==config.implementationHash||policy.versionHash!==config.versionHash||
        policy.fee!==String(config.fee)||policy.signerExpiry!==String(config.signerExpiry)||!policy.signerValid)
        return {...observation,status:'BLOCKED_POLICY_CHANGED'};
    try{
        const target=getAddress(config.boundary);
        const observer=getAddress(config.observer);
        if(observer===ZeroAddress||observer===target||observer===getAddress(config.proxy)||
            !Array.isArray(config.excludedAuthorities)||config.excludedAuthorities.length===0||
            config.excludedAuthorities.map(getAddress).includes(observer))return {...observation,status:'BLOCKED_OBSERVER_ROLE_CONFLICT'};
        const tag=toQuantity(anchor.number);
        const expectations=[
            ['expectedChainId',97n],['pythVerifier',getAddress(config.proxy)],
            ['expectedImplementation',config.implementation],['expectedImplementationHash',config.implementationHash],
            ['implementationObserver',observer],['implementationPolicyHash',config.policyHash],
            ['pythSigner',getAddress(config.signer)],['pythSignerExpiry',BigInt(config.signerExpiry)],
            ['pythVersionHash',config.versionHash],['pythFee',BigInt(config.fee)],['MAX_OBSERVATION_AGE',OBSERVATION_AGE],
        ];
        const states=await Promise.all(witnesses.map(async ({rpc})=>{
            if(keccak256(await rpc('eth_getCode',[target,tag]))!==config.boundaryHash)throw Error('BoundaryRuntimeMismatch');
            const get=(name,at=tag)=>getter(rpc,target,boundaryAbi,name,at);
            const [checked,old,current]=await Promise.all([
                Promise.all(expectations.map(async ([name,expected])=>(await get(name))===expected)),
                Promise.all(['observationNonce','observationBlock','verifierRetired'].map(name=>get(name))),
                Promise.all(['observationNonce','observationBlock','verifierRetired'].map(name=>get(name,'pending'))),
            ]);
            if(!checked.every(Boolean))throw Error('BoundaryPolicyMismatch');
            return {old,current};
        }));
        const [{old,current}]=states;
        if(states.some(state=>state.old.some((value,i)=>value!==old[i])||state.current.some((value,i)=>value!==current[i]))||
            old.some((value,i)=>value!==current[i]))return {...observation,status:'BLOCKED_OBSERVATION_STATE_CHANGED'};
        if(old[2]||BigInt(anchor.number)<=old[1])return {...observation,status:'BLOCKED_STALE_OR_RETIRED'};
        const data=boundaryAbi.encodeFunctionData('observeImplementation',[old[0],anchor.number,anchor.hash,anchor.timestamp,
            policy.implementation,policy.implementationHash,config.policyHash]);
        const call={from:observer,to:target,data,value:'0x0'};
        await Promise.all(witnesses.map(async ({rpc})=>{
            const latest=await block(rpc,'latest');
            if(!validBlock(latest)||BigInt(latest.number)<=BigInt(anchor.number)||
                BigInt(latest.number)-BigInt(anchor.number)>256n||BigInt(latest.timestamp)-BigInt(anchor.timestamp)>=OBSERVATION_AGE)
                throw Error('ObservationWindowUnavailable');
            if(await rpc('eth_call',[call,'latest'])!=='0x')throw Error('ObservationSimulationFailed');
        }));
        const age=clock()-BigInt(anchor.timestamp);
        if(age<0n||age>=OBSERVATION_AGE-INCLUSION_BUFFER)return {...observation,status:'BLOCKED_INCLUSION_WINDOW'};
        return {...observation,status:'UNSIGNED_OBSERVATION_READY',validUntil:String(BigInt(anchor.timestamp)+OBSERVATION_AGE),
            transaction:{chainId:97,...call}};
    }catch(error){
        return {...observation,status:'BLOCKED_BOUNDARY_PREFLIGHT',
            reason:/^(?:BoundaryRuntimeMismatch|BoundaryPolicyMismatch|ObservationWindowUnavailable|ObservationSimulationFailed)$/.test(error.message)
                ?error.message:'BoundaryObservationFailed'};
    }
}
