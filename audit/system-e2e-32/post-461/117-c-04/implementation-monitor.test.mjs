import assert from 'node:assert/strict';
import test from 'node:test';
import {Interface,getAddress,keccak256,toUtf8Bytes,toBeHex} from '../../../../dex/node_modules/ethers/lib.esm/index.js';
import {collectObservation,prepareObservationCall} from './implementation-monitor.mjs';
const address=n=>getAddress(toBeHex(n,20));
const hash=n=>toBeHex(n,32);
const cfg={
    proxy:address(1),implementation:address(2),signer:address(3),observer:address(4),boundary:address(5),
    proxyHash:keccak256('0x0101'),implementationHash:keccak256('0x0202'),boundaryHash:keccak256('0x0303'),
    versionHash:keccak256(toUtf8Bytes('0.3.0')),fee:'0',signerExpiry:'9000',policyHash:hash(10),
    excludedAuthorities:[address(7),address(8),address(9)]
};
const abi=new Interface([
    'function version() returns(string)','function verification_fee() returns(uint256)',
    'function getTrustedSignerExpiry(address) returns(uint256)','function isValidSigner(address) returns(bool)',
    'function expectedChainId() returns(uint256)','function pythVerifier() returns(address)',
    'function expectedImplementation() returns(address)','function expectedImplementationHash() returns(bytes32)',
    'function implementationObserver() returns(address)','function implementationPolicyHash() returns(bytes32)',
    'function pythSigner() returns(address)','function pythSignerExpiry() returns(uint256)',
    'function pythVersionHash() returns(bytes32)','function pythFee() returns(uint256)',
    'function MAX_OBSERVATION_AGE() returns(uint256)','function observationNonce() returns(uint256)',
    'function observationBlock() returns(uint256)','function verifierRetired() returns(bool)',
    'function observeImplementation(uint256,uint256,bytes32,uint256,address,bytes32,bytes32)',
]);
const genesis='0x6d3c66c5357ec91d5c43af47e234a939b22557cbb552dc45bebbceeed90fbe34';
const anchor={number:'0x64',timestamp:'0x3e8',hash:hash(100)};
const latest={number:'0x65',timestamp:'0x3ea',hash:hash(101)};
const clock=()=>1003n;
function fixture(overrides={}) {
    const calls=[];
    const common={version:'0.3.0',verification_fee:0n,getTrustedSignerExpiry:9000n,isValidSigner:true,
        expectedChainId:97n,pythVerifier:cfg.proxy,expectedImplementation:cfg.implementation,
        expectedImplementationHash:cfg.implementationHash,implementationObserver:cfg.observer,implementationPolicyHash:cfg.policyHash,
        pythSigner:cfg.signer,pythSignerExpiry:9000n,pythVersionHash:cfg.versionHash,pythFee:0n,MAX_OBSERVATION_AGE:30n,
        observationNonce:4n,observationBlock:99n,verifierRetired:false,...overrides.state};
    return {calls,witnesses:[0,1].map(i=>({id:'provider-'+i,rpc:async(method,params)=>{
        calls.push({i,method,params});
        switch(method){
            case 'eth_chainId':return '0x61';
            case 'eth_getBlockByNumber':
                if(params[0]==='0x0')return {hash:genesis};
                if(params[0]==='latest')return latest;
                if(overrides.blockDiff&&i===1)return {...anchor,hash:hash(555)};
                return anchor;
            case 'eth_getStorageAt':
                if(overrides.rpcDown&&i===1)throw Error('eth_getStorageAt HTTP 408');
                return toBeHex(BigInt(overrides.splitImpl&&i===1?address(20):overrides.implementation??cfg.implementation),32);
            case 'eth_getCode':
                return params[0]===cfg.boundary?'0x0303':params[0]===cfg.proxy?'0x0101':params[0]===cfg.implementation?'0x0202':'0x0404';
            case 'eth_call':{
                const f=abi.parseTransaction({data:params[0].data}).fragment;
                if(f.name==='observeImplementation')return overrides.invalidSimulation?'0x01':'0x';
                if(overrides.pendingReplay&&params[1]==='pending'&&f.name==='observationNonce')
                    return abi.encodeFunctionResult(f,[5n]);
                return abi.encodeFunctionResult(f,[common[f.name]]);
            }
            default:assert.fail('unexpected '+method);
        }
    }}))};
}
test('two matching finalized observations construct a single, unsigned Boundary call',async()=>{
    const {witnesses,calls}=fixture();
    const result=await prepareObservationCall(witnesses,cfg,clock);
    assert.equal(result.status,'UNSIGNED_OBSERVATION_READY');
    assert.equal(result.validUntil,'1030');
    assert.equal(result.transaction.from,cfg.observer);
    assert.equal(result.transaction.to,cfg.boundary);
    assert.equal(result.transaction.value,'0x0');
    assert.deepEqual(Array.from(abi.decodeFunctionData('observeImplementation',result.transaction.data)),
        [4n,100n,anchor.hash,1000n,cfg.implementation,cfg.implementationHash,cfg.policyHash]);
    assert.equal(calls.filter(x=>x.method==='eth_call'&&x.params[0].from===cfg.observer).length,2);
    assert(calls.every(x=>!x.method.startsWith('eth_send')));
});
test('RPC outage, divergent block and divergent implementation stop output',async()=>{
    for(const [option,status] of [
        ['rpcDown','BLOCKED_RPC_UNAVAILABLE'],['blockDiff','BLOCKED_FINALIZED_BLOCK_DISAGREES'],['splitImpl','BLOCKED_RPC_POLICY_DISAGREES']
    ]){
        const r=await prepareObservationCall(fixture({[option]:true}).witnesses,cfg,clock);
        assert.equal(r.status,status);assert.equal(r.transaction,null);
    }
});
test('confirmed implementation or signer-policy drift blocks even when witnesses agree',async()=>{
    for(const changes of [{implementation:address(20)},{state:{verification_fee:1n}},{state:{isValidSigner:false}}]){
        const r=await prepareObservationCall(fixture(changes).witnesses,cfg,clock);
        assert.equal(r.status,'BLOCKED_POLICY_CHANGED');assert.equal(r.transaction,null);
    }
});
test('30-second expiry and insufficient inclusion window are distinct',async()=>{
    const {witnesses}=fixture();
    assert.equal((await collectObservation(witnesses,cfg,()=>1030n)).status,'BLOCKED_FINALITY_LATENCY');
    assert.equal((await collectObservation(witnesses,cfg,()=>1027n)).status,'BLOCKED_INCLUSION_WINDOW');
});
test('a reused anchor, spent nonce, or retired verifier cannot emit a new call',async()=>{
    for(const [changes,status] of [
        [{state:{observationBlock:100n}},'BLOCKED_STALE_OR_RETIRED'],
        [{state:{verifierRetired:true}},'BLOCKED_STALE_OR_RETIRED'],
        [{pendingReplay:true},'BLOCKED_OBSERVATION_STATE_CHANGED'],
    ]){
        const r=await prepareObservationCall(fixture(changes).witnesses,cfg,clock);
        assert.equal(r.status,status);assert.equal(r.transaction,null);
    }
});
test('observer may not be a configured authority or substitute for the immutable on-chain observer',async()=>{
    const {witnesses}=fixture();
    assert.equal((await prepareObservationCall(witnesses,{...cfg,observer:cfg.excludedAuthorities[0]},clock)).status,
        'BLOCKED_OBSERVER_ROLE_CONFLICT');
    assert.equal((await prepareObservationCall(witnesses,{...cfg,observer:address(12)},clock)).status,'BLOCKED_BOUNDARY_PREFLIGHT');
});
test('missing deployment, non-independent RPC, or failed simulation produces no transaction',async()=>{
    const {witnesses}=fixture({invalidSimulation:true});
    assert.equal((await prepareObservationCall(witnesses,{...cfg,boundary:undefined},clock)).status,'BLOCKED_BOUNDARY_NOT_CONFIGURED');
    assert.equal((await prepareObservationCall([witnesses[0],witnesses[0]],cfg,clock)).status,'BLOCKED_INDEPENDENT_RPC_REQUIRED');
    const r=await prepareObservationCall(witnesses,cfg,clock);
    assert.equal(r.status,'BLOCKED_BOUNDARY_PREFLIGHT');assert.equal(r.transaction,null);
});
