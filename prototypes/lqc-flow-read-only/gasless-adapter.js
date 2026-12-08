(function (root) {
  "use strict";
  const MAX_RAW=2n**256n-1n;
  const MAX_AGE=120;
  const scopes={
    chain:value=>typeof value==="string" && /^synthetic-chain-[a-z0-9]+$/.test(value),
    token:value=>typeof value==="string" && /^[A-Za-z][A-Za-z0-9]*$/.test(value),
    decimals:value=>Number.isInteger(value) && value>=0 && value<=36,
    account:value=>typeof value==="string" && /^account-[a-z]+$/.test(value),
    service:value=>["dex","lending","futures","lqusd"].includes(value),
    ledger:value=>typeof value==="string" && /^[a-z][a-z0-9-]{0,63}$/.test(value)
  };
  const keys=Object.keys(scopes);
  const verifiedScope=record=>keys.every(key=>scopes[key](record?.[key]));
  const feeKey=(record,id)=>JSON.stringify([...keys.map(key=>record[key]),id]);
  const order=["unknown","mismatch","paused","stale","expired","limit","unavailable"];
  const time=value=>Number.isSafeInteger(value) && value>=0;
  const raw=value=>typeof value==="string" && /^(0|[1-9]\d{0,77})$/.test(value) && BigInt(value)<=MAX_RAW?BigInt(value):null;

  function ownData(record,key){
    if(record===null || typeof record!=="object")return undefined;
    const descriptor=Object.getOwnPropertyDescriptor(record,key);
    return descriptor && Object.hasOwn(descriptor,"value")?descriptor.value:undefined;
  }

  function dataRecord(record,fields){
    const snapshot=Object.create(null);
    if(!Array.isArray(record))for(const key of fields)snapshot[key]=ownData(record,key);
    return snapshot;
  }

  function feeRecords(source){
    if(!Array.isArray(source))return null;
    const length=ownData(source,"length");
    const indexes=Object.getOwnPropertyNames(source).filter(key=>{
      const index=Number(key);
      return Number.isInteger(index) && index>=0 && index<length && String(index)===key;
    });
    const lines=indexes.map(key=>dataRecord(ownData(source,key),[...keys,"id","units"]));
    // Missing array entries must keep the aggregate incomplete, without allocating to the source length.
    if(indexes.length!==length)lines.push(null);
    return lines;
  }

  function adapt(input){
    const data=dataRecord(input,[...keys,"scope","now","accountStatus","eligible","quote","provider","policy","feeLines"]);
    if(data?.scope!=="synthetic-gasless-ui")throw Error("Synthetic fixture required");
    const warnings=new Set();
    function scopeRelation(record){
      let unknown=false, foreign=false;
      for(const key of keys){
        const target=data[key], value=record?.[key];
        if(!scopes[key](target)||!scopes[key](value)){
          warnings.add("unknown");unknown=true;
        }else if(target!==value){
          warnings.add("mismatch");foreign=true;
        }
      }
      return foreign?"FOREIGN":unknown?"UNKNOWN":"MATCH";
    }
    function readAmount(value){
      const result=raw(value);
      if(result===null)warnings.add("unknown");
      return result;
    }

    const quote=dataRecord(data.quote,[...keys,"issuedAt","expiresAt","priceAge"]);
    const provider=dataRecord(data.provider,[...keys,"type","status"]);
    const policy=dataRecord(data.policy,[...keys,"perOperation","remaining","validUntil"]);
    const lines=feeRecords(data.feeLines);
    const quoteBound=scopeRelation(quote)==="MATCH";
    const providerBound=scopeRelation(provider)==="MATCH";
    const policyBound=scopeRelation(policy)==="MATCH";
    const providerType=["relay","paymaster"].includes(provider?.type)?provider.type:null;
    const providerStatus=["available","paused","unavailable"].includes(provider?.status)?provider.status:null;
    const accountStatus=["active","inactive"].includes(data.accountStatus)?data.accountStatus:null;
    const eligible=typeof data.eligible==="boolean"?data.eligible:null;
    if(providerType===null||providerStatus===null||accountStatus===null||eligible===null)warnings.add("unknown");
    if(providerBound && providerStatus==="paused")warnings.add("paused");
    if((providerBound && providerStatus==="unavailable")||accountStatus==="inactive"||eligible===false)warnings.add("unavailable");

    if(!time(data.now)||!time(quote?.issuedAt)||!time(quote?.expiresAt)||
       !time(policy?.validUntil)||!time(quote?.priceAge))warnings.add("unknown");
    if(time(data.now)&&time(quote?.issuedAt)&&quote.issuedAt>data.now)warnings.add("unknown");
    if(time(quote?.issuedAt)&&time(quote?.expiresAt)&&quote.expiresAt<=quote.issuedAt)warnings.add("unknown");
    if(time(quote?.priceAge)&&quoteBound&&quote.priceAge>MAX_AGE)warnings.add("stale");
    if(time(data.now)&&((quoteBound&&time(quote?.expiresAt)&&data.now>=quote.expiresAt)||
                       (policyBound&&time(policy?.validUntil)&&data.now>=policy.validUntil)))warnings.add("expired");

    const max=readAmount(policy?.perOperation), remaining=readAmount(policy?.remaining);
    const seen=new Map(), disputed=new Set();
    const selectedScopeKnown=verifiedScope(data);
    let complete=lines!==null&&lines.length>0;
    if(!complete)warnings.add("unknown");
    if(lines!==null)for(const line of lines){
      const relation=scopeRelation(line), amount=readAmount(line?.units);
      const validId=typeof line?.id==="string"&&/^[a-z][a-z0-9-]{0,63}$/.test(line.id);
      if(!validId)warnings.add("unknown");
      const key=validId&&relation==="MATCH"?feeKey(line,line.id):null;
      if(amount===null||key===null){
        // A known foreign identity cannot contest this scope. Unknown identities still can.
        if(selectedScopeKnown&&validId&&relation!=="FOREIGN")disputed.add(feeKey(data,line.id));
        complete=false;
        continue;
      }
      if(seen.has(key)&&seen.get(key)!==amount){
        warnings.add("mismatch");disputed.add(key);complete=false;
      }else seen.set(key,amount);
    }
    // Nonnegative verified fees with uncontested IDs establish a lower bound, not a display total.
    let lowerBound=0n;
    for(const [id,amount] of seen)if(!disputed.has(id))lowerBound+=amount;
    let network=complete?lowerBound:null;
    if(network!==null && network>MAX_RAW){warnings.add("unknown");network=null;}
    const allowance=policyBound&&max!==null&&remaining!==null?(max<remaining?max:remaining):null;
    // Either bound in a scoped policy can prove an excess; both are needed for the displayed allowance.
    const knownLimit=policyBound?(allowance??max??remaining):null;
    if(quoteBound&&knownLimit!==null&&lowerBound>knownLimit)warnings.add("limit");
    const risk=order.filter(key=>warnings.has(key));
    // Resolve the payer only for a defensible estimate; recovery requires a new verified quote.
    const uncertain=risk.some(key=>["unknown","mismatch","stale","expired"].includes(key));
    const covered=risk.length===0;
    return {account:data.account,service:data.service,network:quoteBound?network:null,allowance,max:policyBound?max:null,
      remaining:policyBound?remaining:null,decimals:data.decimals,token:data.token,accountStatus,eligible,
      providerType:providerBound?providerType:null,providerStatus:providerBound?providerStatus:null,
      payer:uncertain?null:covered?(network===0n?"none":"sponsor"):"user",
      user:uncertain?null:covered?0n:network,warnings:covered?["eligible"]:risk,walletDelta:0n};
  }
  const MAX_INPUT = 65536;
  const MAX_DEPTH = 8;
  const MAX_ROWS = 256;
  const TOKEN = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|[{}\[\]:,]/y;
  const WS = /[ \t\r\n]*/y;
  const FIELD_TYPES = {
    ...Object.fromEntries(keys.map(key => [key, key === "decimals" ? "number" : "string"])),
    scope: "string", now: "number", accountStatus: "string", eligible: "boolean",
    issuedAt: "number", expiresAt: "number", priceAge: "number", type: "string", status: "string",
    perOperation: "string", remaining: "string", validUntil: "number", id: "string", units: "string"
  };
  const fields = names => Object.fromEntries(names.map(name => [name, FIELD_TYPES[name]]));
  const schemas = {
    root: fields([...keys, "scope", "now", "accountStatus", "eligible"]),
    quote: fields([...keys, "issuedAt", "expiresAt", "priceAge"]),
    provider: fields([...keys, "type", "status"]),
    policy: fields([...keys, "perOperation", "remaining", "validUntil"]),
    fee: fields([...keys, "id", "units"])
  };
  Object.assign(schemas.root, { quote: schemas.quote, provider: schemas.provider, policy: schemas.policy, feeLines: [schemas.fee] });

  // Validate the wire representation before JSON.parse can discard duplicate keys or round integers.
  function parseWire(input) {
    if (typeof input !== "string" || input.length > MAX_INPUT) return null;
    let offset = 0;
    function next() {
      WS.lastIndex = offset;
      WS.exec(input);
      TOKEN.lastIndex = WS.lastIndex;
      const match = TOKEN.exec(input);
      offset = match ? TOKEN.lastIndex : WS.lastIndex;
      return match?.[0];
    }
    function value(token, depth) {
      if (!token || depth > MAX_DEPTH) throw Error("Invalid JSON structure");
      if (token === "{") {
        const names = new Set();
        let name = next();
        if (name === "}") return;
        while (true) {
          if (!name?.startsWith('"')) throw Error("Invalid key");
          const key = JSON.parse(name);
          if (names.has(key) || next() !== ":") throw Error("Invalid or duplicate key");
          names.add(key);
          value(next(), depth + 1);
          const separator = next();
          if (separator === "}") return;
          if (separator !== ",") throw Error("Invalid separator");
          name = next();
        }
      }
      if (token === "[") {
        let item = next();
        let count = 0;
        if (item === "]") return;
        while (true) {
          if (++count > MAX_ROWS) throw Error("Too many items");
          value(item, depth + 1);
          const separator = next();
          if (separator === "]") return;
          if (separator !== ",") throw Error("Invalid separator");
          item = next();
        }
      }
      if (token.startsWith('"') || ["true", "false", "null"].includes(token)) return;
      if (!/^-?(?:0|[1-9][0-9]{0,15})$/.test(token) || !Number.isSafeInteger(Number(token)) || token === "-0")
        throw Error("Invalid integer encoding");
    }
    try {
      value(next(), 0);
      if (next() !== undefined || offset !== input.length) return null;
      return JSON.parse(input);
    } catch {
      return null;
    }
  }

  function project(value, schema) {
    if (typeof schema === "string") return typeof value === schema ? value : null;
    if (Array.isArray(schema)) return Array.isArray(value) ? value.map(item => project(item, schema[0])) : null;
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    const record = Object.create(null);
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(schema, key)) return null;
      record[key] = project(value[key], schema[key]);
    }
    return record;
  }

  function fromJSON(input) {
    const data = project(parseWire(input), schemas.root);
    return data?.scope === "synthetic-gasless-ui" ? data : null;
  }

  const selectionSchema = fields([...keys, "now"]);

  function sameScope(selection, candidate) {
    return verifiedScope(selection) && verifiedScope(candidate) &&
      keys.every(key => selection[key] === candidate[key]);
  }

  function matchesEvidence(selection, evidence) {
    if (!sameScope(selection, evidence) || !time(selection.now) || selection.now !== evidence.now) return false;
    const { quote, policy, provider } = evidence;
    if (![quote, policy, provider].every(record => sameScope(selection, record))) return false;
    return time(quote.issuedAt) && time(quote.expiresAt) && time(policy.validUntil) &&
      quote.issuedAt <= selection.now && selection.now < quote.expiresAt && selection.now < policy.validUntil;
  }

  function adaptJSON(input, independentEvidence, trustedSelectionJSON) {
    const data = fromJSON(input);
    const result = data ? adapt(data) : null;
    if (result && !result.warnings.some(key => key === "unknown" || key === "mismatch")) return result;
    const reference = project(parseWire(trustedSelectionJSON), selectionSchema);
    const selection = trustedSelectionJSON === undefined ? data : reference;
    const evidenceData = fromJSON(independentEvidence);
    // Only matching, current evidence may contribute warnings. A parsed primary
    // snapshot must also agree; an opaque rejected input cannot supply identity.
    const evidence = matchesEvidence(selection, evidenceData) &&
      (!data || (sameScope(selection, data) && selection.now === data.now)) ? adapt(evidenceData) : null;
    const warnings = order.filter(key =>
      (!result && key === "unknown") || result?.warnings.includes(key) || evidence?.warnings.includes(key)
    );
    if (result) return { ...result, network: null, user: null, payer: null, eligible: null, warnings };
    return {
      account: null, service: null, network: null, allowance: null, max: null, remaining: null,
      decimals: null, token: null, accountStatus: null, eligible: null, providerType: null, providerStatus: null,
      payer: null, user: null, warnings,
      walletDelta: 0n
    };
  }
  function createSession() {
    let current = null;
    function end() { current = null; }

    function begin(service, account) {
      end();
      if (!scopes.service(service) || !["account-a", "account-b"].includes(account)) return null;

      const selection = {
        service, account, chain: "synthetic-chain-97", token: "tBNB", decimals: 18,
        ledger: "synthetic-network-fee", now: 1200
      };
      const reference = JSON.stringify(selection);
      // The request identity stays in this closure. Neither JSON input can name it.
      const request = {};
      current = request;
      let evidence;
      let received = false;

      return Object.freeze({
        accept(input) {
          if (current !== request || received || !matchesEvidence(selection, fromJSON(input))) return false;
          received = true;
          evidence = input;
          return true;
        },
        evaluate(input) {
          if (current !== request) return adaptJSON(undefined);
          const data = fromJSON(input);
          if (data && (!sameScope(selection, data) || data.now !== selection.now)) return adaptJSON(undefined);
          return adaptJSON(input, evidence, reference);
        }
      });
    }
    return Object.freeze({ begin, end });
  }

  // The stateless interface cannot consume externally supplied references or evidence.
  const api = Object.freeze({ adapt: input => adaptJSON(input), createSession });
  if(typeof module==="object")module.exports=api;
  else root.LQC_GASLESS_ADAPTER=api;
})(globalThis);
