import {dataStatus,validityAt} from '../lqc-flow-production-readiness-004/data-status.mjs';

const domains=new Set(['price','liquidity','quote','wallet','history']);
const kinds=new Set(['archived-testnet','synthetic','live-on-hold']);

// An adapter implements read(domain, now) and returns observation metadata plus a read-only payload.
// Switching the local registry never changes a production provider or starts a live connection.
export function createReadRegistry(adapters, initialId) {
  const sources=new Map();
  for(const entry of adapters){
    if(typeof entry.id!=='string'||!entry.id.trim()||sources.has(entry.id)||
        typeof entry.version!=='string'||!entry.version.trim()||!kinds.has(entry.kind)||
        typeof entry.read!=='function')throw new Error('INVALID_READ_ADAPTER');
    sources.set(entry.id,Object.freeze({...entry}));
  }
  let active, generation=0;
  function select(id) {
    if(!sources.has(id))throw new Error('UNKNOWN_READ_ADAPTER');
    if(active!==sources.get(id)){active=sources.get(id);generation++;}
  }
  select(initialId);

  return {select,async read(domain,now){
    if(!domains.has(domain)||!Number.isSafeInteger(now)||now<=0)throw new Error('INVALID_READ_REQUEST');
    const adapter=active;
    const revision=generation;
    const envelope=(status,reason,record=null,payload=null)=>Object.freeze({
      domain,adapter:adapter.id,version:adapter.version,kind:adapter.kind,
      connection:reason==='adapter-read-failed'||reason==='adapter-changed'?'disconnected':record?.connection??(adapter.kind==='archived-testnet'?'archive-only':
        adapter.kind==='synthetic'?'local-only':'on-hold'),
      status,reason,metadata:record,payload:payload===null?null:Object.freeze({...payload})
    });
    if(adapter.kind==='live-on-hold')return envelope('disconnected','live-read-on-hold');
    let row;
    try {
      row=await adapter.read(domain,now);
    } catch {
      return envelope('disconnected',revision===generation?'adapter-read-failed':'adapter-changed');
    }
    if(revision!==generation)return envelope('disconnected','adapter-changed');
    if(!row)return envelope('unverified','no-evidence');
    let record;
    try {
      record=dataStatus({...row,id:domain,kind:adapter.kind});
      if(record.observedAt!==null&&record.observedAt>now)return envelope('unverified','future-observation');
    } catch {
      return envelope('unverified','invalid-observation');
    }
    // Oracle's explicit result preserves its inclusive 120-second boundary.
    if(row.expired??(validityAt(record,now)==='expired')){
      return envelope('expired',null,record,row.payload??null);
    }
    return row.payload==null
      ? envelope('unverified',row.reason??'no-evidence',record)
      : envelope('available',null,record,row.payload);
  }};
}
