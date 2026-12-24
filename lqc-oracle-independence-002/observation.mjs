import {rehearse} from '../lqc-oracle-independence-001/rehearsal.mjs';

const validText = value => typeof value==='string' && /^[A-Za-z0-9._-]{1,64}$/.test(value);
const saneScale = value => Number.isInteger(value)&&value>=0&&value<=18;
const millis = value => Number.isSafeInteger(value)&&value>0;
const validAsset = value => typeof value==='string'&&/^[A-Z][A-Z0-9]{1,15}$/.test(value);

function normalizedInteger(raw,fromScale,toScale) {
  if(typeof raw!=='string'||!/^(0|[1-9]\d{0,77})$/.test(raw))throw new Error('INVALID_ATOMIC_AMOUNT');
  let amount=BigInt(raw);
  const difference=toScale-fromScale;
  const factor=10n**BigInt(Math.abs(difference));
  if(difference<0){
    if(amount%factor!==0n)throw new Error('NORMALIZATION_WOULD_ROUND');
    amount/=factor;
  }else amount*=factor;
  if(amount>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('LEGACY_GUARD_PRECISION_LIMIT');
  return Number(amount);
}

export function normalizeObservation(row,config) {
  if(!row||row.version!==1||row.kind!=='synthetic'||!validText(row.sourceId)||!validText(row.configVersion))
    throw new Error('INVALID_OBSERVATION_IDENTITY');
  const source=config.manifest.get(row.sourceId);
  if(!source||source.configVersion!==row.configVersion)
    throw new Error('UNKNOWN_SOURCE_CONFIGURATION');
  if(!validAsset(config.base)||!validAsset(config.quote)||config.base===config.quote||
    row.base!==config.base||row.quote!==config.quote)throw new Error('MARKET_UNIT_MISMATCH');
  if(!saneScale(row.scale)||!saneScale(config.scale))throw new Error('INVALID_SCALE');
  if(!millis(row.publishedAtMs)||!millis(row.receivedAtMs)||!millis(config.now)||
    row.publishedAtMs>row.receivedAtMs||row.receivedAtMs>config.now)
    throw new Error('INVALID_OBSERVATION_TIME');
  if(row.confidence?.measure!=='absolute-half-width')throw new Error('INCOMPATIBLE_CONFIDENCE');
  const price=normalizedInteger(row.priceAtoms,row.scale,config.scale);
  if(price===0)throw new Error('INVALID_PRICE');
  return {
    id:row.sourceId,market:config.base+'/'+config.quote,scale:config.scale,
    price,confidence:normalizedInteger(row.confidence.atoms,row.scale,config.scale),
    timestamp:row.publishedAtMs
  };
}

// Unknown or invalid observations stop this rehearsal rather than silently giving a malformed source a vote.
export function aggregateSynthetic(config,observations) {
  return rehearse({
    market:config.base+'/'+config.quote,
    scale:config.scale,now:config.now,manifest:config.manifest,maxConfidenceBps:config.maxConfidenceBps,
    observations:observations.map(row=>normalizeObservation(row,config))
  });
}
