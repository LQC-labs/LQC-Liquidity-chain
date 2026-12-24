import {validateOracleSources} from '../dex/app/futures/oracle-guard.js';

const MAX_AGE_MS = 120_000;
const MAX_SKEW_MS = 30_000;
const DEVIATION_RATIO = 0.05;
const MIN_SOURCES = 3;
const BPS = 10_000n;

// Synthetic validation harness. Source metadata is supplied by a fixed test manifest.
export function rehearse({market,scale,now,manifest,observations,maxConfidenceBps}) {
  if(!market||!Number.isSafeInteger(scale)||scale<0||scale>8||
    !Number.isSafeInteger(now)||now<=0||
    !Number.isInteger(maxConfidenceBps)||maxConfidenceBps<=0||maxConfidenceBps>500) {
    throw new Error('INVALID_REHEARSAL_CONFIG');
  }

  const seen = new Set();
  const roots = new Set();
  const rejected = [];
  const eligible = [];
  for (const row of observations) {
    if(!row?.id||seen.has(row.id))throw new Error('DUPLICATE_OR_INVALID_SOURCE_ID');
    seen.add(row.id);
    const source = manifest.get(row.id);
    if(!source||!Array.isArray(source.roots)||!source.roots.length||
      source.roots.some(root=>typeof root!=='string'||!root.trim())||
      new Set(source.roots).size!==source.roots.length) {
      rejected.push({id:row.id,reason:'UNVERIFIED_LINEAGE'});
      continue;
    }
    if(row.market!==market||row.scale!==scale||
      !Number.isSafeInteger(row.price)||row.price<=0||
      !Number.isSafeInteger(row.timestamp)||row.timestamp<=0||row.timestamp>now) {
      rejected.push({id:row.id,reason:'INVALID_OBSERVATION'});
      continue;
    }
    if(now-row.timestamp>MAX_AGE_MS){
      rejected.push({id:row.id,reason:'STALE_SOURCE'});
      continue;
    }
    if(!Number.isSafeInteger(row.confidence)||row.confidence<0||
      BigInt(row.confidence)*BPS>BigInt(row.price)*BigInt(maxConfidenceBps)){
      rejected.push({id:row.id,reason:'CONFIDENCE_UNAVAILABLE_OR_WIDE'});
      continue;
    }
    if(source.roots.some(root=>roots.has(root)))throw new Error('CORRELATED_SOURCE_LINEAGE');
    for(const root of source.roots)roots.add(root);
    eligible.push(row);
  }

  // Keep the existing median/outlier guard and fail closed when agreement is insufficient.
  // The rehearsal spread ceiling is 500 bps; no production pricing policy is updated here.
  const result = validateOracleSources(eligible,{
    now,maxAgeMs:MAX_AGE_MS,maxDeviationRatio:DEVIATION_RATIO,
    maxSourceSpreadRatio:DEVIATION_RATIO,minSources:MIN_SOURCES,productionMode:true
  });
  const timestamps = result.accepted.map(row=>row.timestamp);
  const oldest = Math.min(...timestamps);
  if(Math.max(...timestamps)-oldest>MAX_SKEW_MS)throw new Error('SOURCE_TIMESTAMP_SKEW');
  // The refresh clock never extends the validity of an accepted source observation.
  return {
    kind:'synthetic',market,scale,
    price:result.price,observedAt:oldest,expiresAt:oldest+MAX_AGE_MS,
    accepted:result.accepted.map(row=>row.id),
    rejected:[...rejected,...eligible.filter(row=>!result.accepted.some(source=>source.id===row.id))
      .map(row=>({id:row.id,reason:'OUTLIER'}))]
  };
}
