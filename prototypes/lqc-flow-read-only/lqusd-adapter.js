(function (root) {
  "use strict";
  const USD_MICROS = 1000000n;
  const MAX_AGE = 120;
  const DEPEG_LIMIT = 10000n; // 0.01 USD, inclusive at the illustrative boundary.
  const fallback = /^[a-z][a-z0-9:-]{0,63}$/;

  function unsigned(value) {
    return typeof value === "string" && /^(0|[1-9][0-9]{0,77})$/.test(value) && BigInt(value)<2n**256n ? BigInt(value) : null;
  }
  function wallet(holdings, price, tokenScale) {
    if (tokenScale===null || !Array.isArray(holdings)) return {units:null, cents:null, duplicates:null};
    const custody = new Map();
    let duplicates = 0;
    for (const entry of holdings) {
      const units = unsigned(entry?.units);
      if (typeof entry?.custody !== "string" || !fallback.test(entry.custody) || units===null)
        return {units:null, cents:null, duplicates:null};
      if (custody.has(entry.custody)) {
        if (custody.get(entry.custody)!==units) return {units:null, cents:null, duplicates:null};
        duplicates++;
      } else {
        custody.set(entry.custody,units);
      }
    }
    const units = [...custody.values()].reduce((sum, next)=>sum+next,0n);
    const currencyScale = tokenScale*USD_MICROS/100n;
    return {units,cents:price===null?null:(units*price+currencyScale/2n)/currencyScale,duplicates};
  }
  const hasText = value => typeof value==="string" && value.length>0;
  const bindingChecks = {
    chainId:value=>typeof value==="string" && /^synthetic-chain-[a-z0-9]{1,32}$/.test(value),
    token:hasText,
    decimals:value=>value===6 || value===18,
    ledger:hasText,
    at:value=>typeof value==="string" && Number.isFinite(Date.parse(value))
  };
  const bindingFields = Object.keys(bindingChecks);
  function completeBinding(record) {
    return bindingFields.every(key=>bindingChecks[key](record?.[key]));
  }
  function bindingMismatch(a,b) {
    return bindingFields.some(key=>bindingChecks[key](a?.[key]) &&
      bindingChecks[key](b?.[key]) && a[key]!==b[key]);
  }
  function issuanceValid(data) {
    const snapshot=data.issuanceSnapshot;
    return completeBinding(snapshot) && snapshot.token==="LQUSD" &&
      snapshot.ledger==="synthetic-consolidated-lqusd" && snapshot.at===data.asOf;
  }
  function redemptionBinding(data) {
    const issuance=data.issuanceSnapshot, redemption=data.redemptionSnapshot;
    if (bindingMismatch(issuance,redemption) || bindingMismatch(issuance,{
      at:data.asOf,token:"LQUSD",ledger:"synthetic-consolidated-lqusd"
    })) return "redemptionMismatch";
    return issuanceValid(data) && completeBinding(redemption) ? "verified" : "unknown";
  }
  function pendingRedemption(data,outstanding) {
    const unavailable = {units:null, status:"unknown"};
    const inconsistent = {units:null, status:"redemptionMismatch"};
    const redemption = data.redemptionSnapshot;
    const binding=redemptionBinding(data);
    let mismatch=binding==="redemptionMismatch";
    let canSum=binding==="verified" && outstanding!==null;
    let pending=null;
    if (Object.hasOwn(data,"redemptionRequests")) {
      const requests = new Map();
      if (!Array.isArray(data.redemptionRequests)) canSum=false;
      else for (const request of data.redemptionRequests) {
        const units = unsigned(request?.units);
        // Preserve independently verifiable warnings even when another field or row blocks aggregation.
        const incompatible=bindingMismatch(request,redemption) || bindingMismatch(request,data.issuanceSnapshot);
        if (incompatible) mismatch=true;
        if (incompatible || !completeBinding(request) || !completeBinding(redemption) ||
            typeof request.id!=="string" || !fallback.test(request.id)) {
          canSum=false;
          continue;
        }
        const state=["pending","completed","cancelled"].includes(request.state)?request.state:null;
        if (units===null || state===null) canSum=false;
        const previous=requests.get(request.id);
        if (previous && ((previous.units!==null && units!==null && previous.units!==units) ||
            (previous.state!==null && state!==null && previous.state!==state))) mismatch=true;
        requests.set(request.id,{units:previous?.units??units,state:previous?.state??state});
      }
      if (canSum && !mismatch) {
        pending=0n;
        for (const request of requests.values()) if (request.state==="pending") pending+=request.units;
        if (data.pending!=null) {
          const aggregate=unsigned(data.pending);
          if (aggregate===null) canSum=false;
          else if (aggregate!==pending) mismatch=true;
        }
      }
    } else if (canSum && redemption.basis==="verified-unique-pending") {
      pending=unsigned(data.pending);
    }
    // pending is only set from a verified queue or an explicitly verified aggregate.
    // Its limit check remains conclusive even if the redundant summary blocks display.
    const exceedsIssuance=pending!==null && pending>outstanding;
    if (mismatch || exceedsIssuance) return inconsistent;
    if (!canSum || pending===null) return unavailable;
    return {units:pending,status:"verified"};
  }
  function adapt(data) {
    if (data?.scope !== "synthetic-lqusd-ui") throw new Error("Synthetic fixture required");
    const reserve = unsigned(data.reserveUsdCents);
    const decimals = issuanceValid(data)?data.issuanceSnapshot.decimals:null;
    const tokenScale = decimals===null?null:10n**BigInt(decimals);
    const outstanding = tokenScale===null?null:unsigned(data.outstanding);
    const issuedCirculation = unsigned(data.circulating);
    const circulating = outstanding!==null && issuedCirculation!==null && issuedCirculation<=outstanding ? issuedCirculation : null;
    const ratioBps = reserve!==null && outstanding!==null && outstanding!==0n
      ? reserve*tokenScale*100n/outstanding : null;
    const queue = pendingRedemption(data,outstanding);
    const settled = redemptionBinding(data)==="verified"?unsigned(data.settled):null;
    const redemption = ["open","paused"].includes(data.redemption) ? data.redemption : null;
    const rawPrice = unsigned(data.quote?.usdMicros);
    const age = Number.isSafeInteger(data.quote?.ageSeconds) && data.quote.ageSeconds>=0 ? data.quote.ageSeconds : null;
    const price = rawPrice!==null && rawPrice>0n && age!==null ? rawPrice : null;
    const delayed = price!==null && age>MAX_AGE;
    const distance = price===null?null:(price>=USD_MICROS?price-USD_MICROS:USD_MICROS-price);
    const flags = [];
    if (reserve===null || outstanding===null || circulating===null || ratioBps===null ||
        queue.units===null || settled===null || redemption===null || price===null) flags.push("unknown");
    if (reserve!==null && outstanding!==null && reserve*tokenScale<outstanding*100n) flags.push("shortage");
    if (delayed) flags.push("delayed");
    if (!delayed && distance!==null && distance>=DEPEG_LIMIT) flags.push("depeg");
    if (redemption==="paused") flags.push("paused");
    if (queue.status==="redemptionMismatch") flags.push(queue.status);
    return {asOf:data.asOf,decimals,reserve,outstanding,circulating,ratioBps,pending:queue.units,settled,redemption,redemptionIntegrity:queue.status,price,age,
      flags:flags.length?flags:["normal"],wallet:wallet(data.holdings,delayed?null:price,tokenScale),
      services:Object.fromEntries(["dex","lending","futures","solver"].map(id=>[id,tokenScale===null?null:unsigned(data.services?.[id]?.units)]))};
  }
  if (typeof module==="object") module.exports={adapt};
  else root.LQC_USD_ADAPTER={adapt};
})(globalThis);
