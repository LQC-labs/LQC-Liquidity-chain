import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import solc from '../dex/node_modules/solc/index.js';
import {ethers} from '../dex/node_modules/ethers/lib.esm/index.js';
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const json=p=>JSON.parse(read(p));
const q=json('../lqc-flow-production-readiness-057-q/SOURCE-OVERLAYS.json');
const j=json('../lqc-flow-production-readiness-057-j/SOURCE-OVERLAYS.json');
const r=json('../lqc-flow-production-readiness-057-r/CONTRACT-MANIFEST.json');
const z=json('./CONTRACT-MANIFEST.json');
const earlier=json('./INTENT-COMPILED.json').validation;
const input={
    'src/LQCSponsoredRelay.sol':{content:read('./IntentQuotaSponsoredRelay.sol')},
    'src/LQCGaslessProofSettlement.sol':{content:q.proof},
    'src/LQCSponsorValidation.sol':{content:j.module},
    'src/LendingSponsorship.sol':{content:read('../lqc-flow-production-readiness-057-l/LendingSponsorship.sol')},
    'src/FuturesSponsorship.sol':{content:read('../lqc-flow-production-readiness-057-n/FuturesSponsorship.sol').replace(
        'import {IFuturesProtectedEngine} from "./ProtectedFuturesAccount.sol";','interface IFuturesProtectedEngine {'+
        read('../lqc-flow-production-readiness-057-m/ProtectedFuturesAccount.sol').split('interface IFuturesProtectedEngine {')[1].split('    function registry')[0]+'}\n')},
    'src/BscFinalityBoundary.sol':{content:read('../lqc-flow-production-readiness-057-q/SourceFeeFinality.sol')},
    'src/HybridIntentAccount.sol':{content:q.account},
    'src/HybridSmartAccount.sol':{content:read('../lqc-flow-production-readiness-053-f/HybridSmartAccount.sol').replace(
        'function validate(Call calldata item,bytes4 selector) private view','function validate(Call calldata item,bytes4 selector) internal view virtual')},
    'src/KeyManagedAccount.sol':{content:read('../lqc-flow-production-readiness-053-f/KeyManagedAccount.sol')},
    'src/QShieldAdapter.sol':{content:read('../lqc-flow-production-readiness-053-b/QShieldAdapter.sol')},
    'src/LocalSettlement.sol':{content:read('../lqc-flow-production-readiness-050-a/LocalSettlement.sol')},
    'src/IntentAdmission.sol':{content:read('../lqc-flow-production-readiness-057-p/IntentAdmission.sol')},
    'src/IntentSponsorOrder.sol':{content:read('../lqc-flow-production-readiness-057-q/IntentSponsorOrder.sol')}
};
const out=JSON.parse(solc.compile(JSON.stringify({language:'Solidity',sources:input,settings:{...r.compatibility.settings97,
    outputSelection:{'src/LQCSponsorValidation.sol':{'LQCSponsorValidation':['abi','storageLayout','evm.deployedBytecode']}}}}),{
    import:path=>{
        if(!/^src\/[A-Za-z0-9_/.-]+\.sol$/.test(path)||path.includes('..'))return {error:'Unexpected source '+path};
        try{return {contents:read('../lqc-system-e2e-32-stage118-e-04/'+path)};}catch{return {error:'Missing '+path};}
    }
}));
assert.deepEqual((out.errors??[]).filter(x=>x.severity==='error').map(x=>x.formattedMessage),[]);
const updated=out.contracts['src/LQCSponsorValidation.sol'].LQCSponsorValidation;
const executable=a=>{const b=Buffer.from(a.evm.deployedBytecode.object,'hex');return b.subarray(0,b.length-2-b.readUInt16BE(b.length-2));};
assert.deepEqual(executable(updated),executable(earlier));
assert.deepEqual(updated.abi,earlier.abi);
assert.deepEqual(updated.storageLayout.storage,earlier.storageLayout.storage);
function pin(a,entry){
    const raw=Buffer.from(a.evm.deployedBytecode.object,'hex');
    const refs=Object.values(a.evm.deployedBytecode.immutableReferences).flat();
    assert.equal(refs.length,1);assert.equal(refs[0].length,32);
    Buffer.from(ethers.zeroPadValue(entry.address,32).slice(2),'hex').copy(raw,refs[0].start);
    const hash=ethers.keccak256(raw);
    assert.equal(hash,entry.runtimeHash);
    return {address:entry.address,runtimeBytes:raw.length,runtimeHash:hash};
}
const result={source:'unchanged archived read-only LQCSponsorValidation',executableEqual:true,abiEqual:true,storageLayoutEqual:true,
    original:pin(earlier,r.bindings['31337'].validation),candidate:pin(updated,z.bindings.source.validation)};
writeFileSync(new URL('./VALIDATION-COMPATIBILITY.json',import.meta.url),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
console.log('PASS original and new validation executable, ABI and storage match; both actual deployed hashes reconstructed');
