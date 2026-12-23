import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Worker for support/run-rwa-verifier.py. The launcher supplies pinned JSON on stdin.
const [f,e,g]=JSON.parse(readFileSync(0,'utf8'));
assert.equal(g.compiler,f.compiler);
function layoutShape(layout){
    const resolve=id=>{
        const t=layout.types[id],row={label:t.label,encoding:t.encoding,bytes:t.numberOfBytes};
        for(const k of ['key','value','base'])if(t[k])row[k]=resolve(t[k]);
        if(t.members)row.members=t.members.map(slot);
        return row;
    };
    const slot=x=>({label:x.label,slot:x.slot,offset:x.offset,type:resolve(x.type)});
    return layout.storage.map(slot);
}
const changed={};
for(const name of ['RwaExecution','RwaProductSettlement','RwaFinalityGate']){
    const source=name==='RwaExecution'?e:f;
    const old=source.artifacts[name],next=g.artifacts[name];
    for(const setting of ['viaIR','optimizer','evmVersion'])assert.deepEqual(g.settings[name][setting],source.settings[name][setting]);
    const nextAbi=new Set(next.abi.map(x=>JSON.stringify(x)));
    for(const x of old.abi)assert.ok(nextAbi.has(JSON.stringify(x)),name+' '+x.name);
    for(const [signature,selector] of Object.entries(old.evm.methodIdentifiers)){
        assert.equal(next.evm.methodIdentifiers[signature],selector,name+' '+signature);
    }
    const oldLayout=layoutShape(old.storageLayout),newLayout=layoutShape(next.storageLayout);
    assert.deepEqual(newLayout.slice(0,oldLayout.length),oldLayout,name+' persistent layout prefix');
    changed[name]={before:source.contracts[name],after:g.contracts[name],existingAbiPreserved:true,
        retainedSelectors:Object.keys(old.evm.methodIdentifiers).length,
        retainedStorageEntries:oldLayout.length,newStorage:newLayout.slice(oldLayout.length)};
}
assert.ok(Object.values(g.contracts).every(c=>c.bytes<=24576));
const price=g.artifacts.RwaRiskOracle;
process.stdout.write(JSON.stringify({compiler:g.compiler,changed,
    addedOracle:{...g.contracts.RwaRiskOracle,selectors:price.evm.methodIdentifiers,storage:layoutShape(price.storageLayout)},
    reusedInfra:['QShield ECDSA and ML-DSA-65','Parlia finality verifiers and receipt proof','Gasless account and relays','SolverRegistry','BondVault'],
    newSolidityProductionArtifacts:4},null,2)+'\n');
