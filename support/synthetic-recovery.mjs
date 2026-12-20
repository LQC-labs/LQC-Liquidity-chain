import {jsonBytes,onlyKeys,requireCheck,withApprovedInputs} from './execution-custody.mjs';

const mockName=/^mock-[a-z0-9-]{1,32}$/;
const allowedChains={'W5-02':[97],'W5-05':[97,31337]};
const mockString=x=>typeof x==='string'&&mockName.test(x);

function model(id,entry,entries){
    requireCheck(entries.size===1&&entries.get(entry)?.role==='recovery'&&entry.endsWith('.json'),
        'ONE_SYNTHETIC_RECOVERY_INPUT_REQUIRED');
    const raw=jsonBytes(entries.get(entry).bytes);
    requireCheck(onlyKeys(raw,['schema','scope','activeSession','sessions','checkpoints','requests'])
        &&raw.schema===1&&raw.scope==='synthetic-recovery'&&mockString(raw.activeSession)
        &&Array.isArray(raw.sessions)&&raw.sessions.length>0&&raw.sessions.length<=8
        &&Array.isArray(raw.checkpoints)&&raw.checkpoints.length>0&&raw.checkpoints.length<=16
        &&Array.isArray(raw.requests)&&raw.requests.length>0&&raw.requests.length<=32,'INVALID_SYNTHETIC_SESSIONS');
    const sessions=new Map(), checkpoints=new Map();
    for(const row of raw.sessions){
        requireCheck(onlyKeys(row,['id','account','generation'])&&mockString(row.id)&&mockString(row.account)
             &&Number.isSafeInteger(row.generation)&&row.generation>0&&!sessions.has(row.id),'INVALID_SYNTHETIC_SESSION');
        sessions.set(row.id,Object.freeze({...row}));
    }
    requireCheck(sessions.has(raw.activeSession),'ACTIVE_SYNTHETIC_SESSION_REQUIRED');
    for(const row of raw.checkpoints){
        requireCheck(onlyKeys(row,['id','account','generation','chain','state'])&&mockString(row.id)&&mockString(row.account)
             &&Number.isSafeInteger(row.generation)&&row.generation>0
             &&allowedChains[id].includes(row.chain)&&row.state==='HOLD'&&!checkpoints.has(row.id),'INVALID_SYNTHETIC_CHECKPOINT');
        checkpoints.set(row.id,Object.freeze({...row}));
    }
    const before=JSON.stringify([...checkpoints]);
    const outcomes=raw.requests.map(row=>{
        requireCheck(onlyKeys(row,['method','session','checkpoint','chain'])&&typeof row.method==='string'
            &&mockString(row.session)&&mockString(row.checkpoint)&&Number.isSafeInteger(row.chain),'INVALID_SYNTHETIC_REQUEST');
        const session=sessions.get(row.session),checkpoint=checkpoints.get(row.checkpoint);
        if(row.method==='sign'||row.method==='submit')return {status:'OPERATION_DENIED'};
        if(row.method!=='restore'&&row.method!=='mock-signature-response')return {status:'METHOD_DENIED'};
        if(row.session!==raw.activeSession||!session||!checkpoint||session.account!==checkpoint.account
            ||session.generation!==checkpoint.generation||row.chain!==checkpoint.chain)return {status:'SCOPE_DENIED'};
        if(row.method==='mock-signature-response')return {status:'MOCK_ONLY'};
        return {status:'RECOVERY_VIEW',state:checkpoint.state,chain:checkpoint.chain};
    });
    requireCheck(before===JSON.stringify([...checkpoints]),'RECOVERY_VIEW_MUTATED');
    return {id,scope:'synthetic-read-only',outcomes,checkpointStateUnchanged:true,
        signaturesGenerated:0,financialSubmissions:0,legacyRecoveryStarted:false,independentHost:false};
}

export function runSyntheticRecovery(id){
    requireCheck(Object.hasOwn(allowedChains,id)&&process.argv.length===3&&process.argv[2]==='--synthetic-recovery',
        'LEGACY_RECOVERY_AND_EXECUTION_HOLD');
    return withApprovedInputs({id,mode:'synthetic-recovery',reportName:'RECOVERY-REVIEW.json'},
        ({entry,entries})=>model(id,entry,entries));
}
