import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ethers} from '../dex/node_modules/ethers/lib.esm/index.js';
import {verifyHistoricalState} from '../lqc-flow-production-readiness-048-e/historical-state.mjs';
import {unpack} from '../lqc-flow-production-readiness-056-e/proofs.mjs';
export const old=(stage,file)=>JSON.parse(readFileSync(new URL('../lqc-flow-production-readiness-058-'+stage+'/'+file,import.meta.url)));
const lower=x=>ethers.getAddress(x).toLowerCase();
const sha=x=>ethers.keccak256(ethers.toUtf8Bytes(JSON.stringify(x)));
const origin=new URL('../lqc-flow-production-readiness-057-x/portfolio.mjs',import.meta.url);
let source=readFileSync(origin,'utf8').replace(/from (['"])(\.\.?\/[^'"]+)\1/g,(_,q,p)=>'from '+JSON.stringify(new URL(p,origin).href));
source=source.replace("'REWARD_PENDING','RESERVATION'","'REWARD_PENDING','RESERVATION','DEBT_AMOUNT','MARGIN_AVAILABLE','MARGIN_LOCKED','POSITION_NOTIONAL','EARN_PRINCIPAL','EARN_ACCRUED','REDEEMED_RESERVE','LAUNCH_CONTRIBUTION','LAUNCH_ALLOCATION','REWARD_CONFIRMED','REWARD_RESERVED'");
const {portfolio:legacy}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const abi=ethers.AbiCoder.defaultAbiCoder(),slot=(k,n,t='address')=>ethers.keccak256(abi.encode([t,'uint256'],[k,n]));
export function archiveA(owner,sponsor){
    owner=lower(owner);
    const result=old('a','RESULT.json'),proofs=old('a','STATE-PROOFS.json'),evidence=old('a','PARLIA-EVIDENCE.json'),layout=old('a','LIVE-STORAGE-LAYOUTS.json');
    const scopes=[];
    for(const [domain,chain] of [['canonical',97],['source',31337]]){
        const history=evidence[domain],contracts=result.bindings[domain],final=result.product.confirmedSnapshots.find(x=>x.chain===chain);
        assert.equal(history.records.find(r=>r.Height===final.height).Hash,final.hash);
        assert.ok(result.finality[domain].finalized>=final.height);
        const address=name=>contracts[name].address;
        const rows=[],used=[];
        function add(name,location,holder,asset,kind,position,service,packed,unit='token-base'){
            const p=proofs.find(p=>p.chain===chain&&p.request.checkpoint.hash===final.hash&&lower(p.request.address)===lower(address(name))&&p.request.slot===location);
            assert.ok(p,name+' '+location);
            const checked=verifyHistoricalState(p.request);
            assert.equal(checked.status,'VERIFIED_INCLUSION');assert.equal(checked.codeHash,contracts[name].runtimeHash);
            assert.equal(String(checked.value),String(p.checked.value));used.push({address:p.request.address,slot:location});
            const amount=packed?unpack(checked.value,packed):checked.value;
            rows.push({owner,chain,genesis:history.checkpoint.hash,block:final.hash,holder,asset,kind,position,service,unit,amount:String(amount)});
        }
        if(chain===97){
            const holder=address('spot-account');
            for(const n of ['spot-asset','spot-quote'])add(n,slot(holder,layout.spotToken.slot),holder,address(n),'WALLET','wallet','Spot');
            add('quota',slot(owner,slot(address('spotPolicy'),layout.quota.obligations)),owner,ethers.ZeroAddress,'RESERVATION',address('spotPolicy'),'Gasless',{offset:8,bytes:24},'wei');
        }else{
            for(const [name,kind] of [['intent','WALLET'],['escrow','RESERVATION']]){
                const holder=address(name);add('token',slot(holder,layout.intentToken.slot),holder,address('token'),kind,kind==='WALLET'?'wallet':holder,'Intent/Solver');
            }
            const day=result.financial.canonicalQuota[0];
            add('product-cost-ledger',slot(day,slot(sponsor,layout.costLedger.slot),'uint256'),owner,ethers.ZeroAddress,'RESERVATION',address('gasRelay'),'Gasless',undefined,'wei');
        }
        const checkpoint=history.checkpoint.hash,lineage=history.records.find(r=>r.Height===499).Hash;
        scopes.push({phase:'a',chain,checkpoint,lineage,head:result.finality[domain].head,finalized:{height:final.height,hash:final.hash},positions:rows,proofCount:used.length,source:'ARCHIVED_EXACT_FINALIZED_PROOF',quotas:chain===97?[{owner,day:result.financial.canonicalQuota[0],count:result.financial.canonicalQuota[1],reservedWei:result.financial.canonicalQuota[2]}]:[]});
    }
    return scopes;
}
const pending=new Set(['REWARD_PENDING','REWARD_RESERVED','RESERVATION']);
const info=new Set(['DEBT_SHARES','SUPPLY_SHARES','POSITION_NOTIONAL']);
const liability=new Set(['DEBT_AMOUNT']);
const locked=new Set(['COLLATERAL','MARGIN_LOCKED','STAKE','PENDING_UNSTAKE','LAUNCH_CONTRIBUTION','REDEEMED_RESERVE']);
export function reconcile(owner,scopes){
    owner=lower(owner);
    // A chain ID and original checkpoint can share competing descendants.
    // All scopes for a single owner must select exactly one lineage per chain.
    const selected=new Map(),observations=[];
    for(const scope of scopes){
        const own=scope.positions.filter(row=>lower(row.owner)===owner);
        if(!own.length)continue;
        const prior=selected.get(scope.chain);
        if(prior&&prior.lineage!==scope.lineage)throw Error('CONFLICTING_CHAIN_LINEAGE');
        if(prior&&prior.finalized.hash!==scope.finalized.hash)throw Error('CONFLICTING_FINALIZED_SNAPSHOT');
        selected.set(scope.chain,scope);
        for(const row of own){
            assert.equal(row.chain,scope.chain);assert.equal(row.genesis,scope.checkpoint);assert.equal(row.block,scope.finalized.hash);
            observations.push(row);
        }
    }
    const custody=new Map(),claims=[];
    for(const row of observations){
        if(!['WALLET','REDEEMED_RESERVE'].includes(row.kind)){claims.push(row);continue;}
        const key=[row.chain,row.genesis,row.block,lower(row.holder),lower(row.asset),row.unit].join(':');
        const prior=custody.get(key);
        if(prior&&BigInt(prior.amount)!==BigInt(row.amount))throw Error('POSITION_EVIDENCE_CONFLICT');
        if(!prior||row.kind==='REDEEMED_RESERVE')custody.set(key,row);
    }
    const view=legacy(owner,[...custody.values(),...claims]);
    const tokens=new Map(),reservations=[],reference=[];
    for(const row of view.positions){
        const scope=selected.get(row.chain);
        row.lineage=scope.lineage;row.finality='LOCAL_INDEPENDENT_FINALITY';row.valuation='PRICE_EVIDENCE_UNAVAILABLE';
        row.id=sha([row.lineage,row.id]);row.available=row.kind==='WALLET';
        if(pending.has(row.kind)){row.available=false;reservations.push(row);continue;}
        if(info.has(row.kind)){row.available=false;reference.push(row);continue;}
        const key=[row.chain,row.lineage,row.asset,row.unit].join(':');
        const totals=tokens.get(key)??{chain:row.chain,lineage:row.lineage,asset:row.asset,unit:row.unit,assets:0n,liabilities:0n,available:0n,locked:0n,claims:0n};
        const amount=BigInt(row.amount);
        if(liability.has(row.kind))totals.liabilities+=amount;
        else{
            totals.assets+=amount;
            if(row.available)totals.available+=amount;
            else if(locked.has(row.kind))totals.locked+=amount;
            else totals.claims+=amount;
        }
        tokens.set(key,totals);
    }
    const exact=[...tokens.values()].map(t=>{
        assert.equal(t.assets,t.available+t.locked+t.claims);
        return {...t,net:t.assets-t.liabilities};
    });
    const totals=JSON.parse(JSON.stringify(exact,(_,v)=>typeof v==='bigint'?String(v):v));
    // No verified, fresh, common quote currency is present in the retained
    // snapshots. Do not turn the token amounts into a fiat valuation.
    return {...view,positions:view.positions,tokenTotals:totals,reservations,reference,valuation:{status:'PRICE_EVIDENCE_UNAVAILABLE',totalAssets:null,totalLiabilities:null,netAssets:null,available:null,locked:null,pending:null},scope:'ISOLATED_LINEAGE_PINNED',globalPortfolio:'HOLD_SEPARATE_DEPLOYMENTS'};
}
