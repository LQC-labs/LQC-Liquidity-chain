(function(root){
  "use strict";
  const states=["EXPECTED","CONFIRMED","PAID","UNKNOWN"];
  const ids=["rewardId","originKey","allocationId","recipientId","roleId","projectId","assetId"];
  const receipt=[...ids,"revision","state","units","evidenceRef"];
  const same=(a,b,keys)=>keys.every(k=>a?.[k]===b?.[k]);
  const key=r=>JSON.stringify([r.originKey,r.allocationId]);
  const uint=value=>typeof value==="string"&&/^(0|[1-9]\d{0,77})$/.test(value)&&BigInt(value)<2n**256n;
  function unique(items,field){
    const map=new Map(),duplicates=new Set();
    for(const item of items){
      if(map.has(item[field]))duplicates.add(item[field]);
      else map.set(item[field],item);
    }
    for(const id of duplicates)map.delete(id);
    return map;
  }
  function decimal(raw,decimals){
    const text=raw.toString().padStart(decimals+1,"0");
    const fractional=decimals?text.slice(-decimals).replace(/0+$/,""):"";
    return (decimals?text.slice(0,-decimals):text)+(fractional?"."+fractional:"");
  }
  function approvedAllocation(row,context){
    const source=context.sources.get(row.originKey);
    const token=context.tokens.get(row.assetId);
    const allocation=unique(source?.allocations??[],"allocationId").get(row.allocationId);
    return !!source && context.projects.has(row.projectId) && !!token &&
      Number.isInteger(token.decimals) && token.decimals>=0 && token.decimals<=36 &&
      source.projectId===row.projectId && source.assetId===row.assetId &&
      !!allocation && same(allocation,row,["allocationId","recipientId","roleId"]) &&
      ["creator","spaceOperator"].includes(row.roleId);
  }
  function identityConflict(group,context,reason){
    // Allocation ownership can support a generic notice even when no receipt can support details.
    const scoped=group.filter(row=>row.recipientId===context.recipient && approvedAllocation(row,context));
    const agreed=(rows,field)=>rows.length&&rows.every(row=>row[field]===rows[0][field])?rows[0][field]:null;
    const details=scoped.filter(row=>same(row,context.evidence.get(row.evidenceRef),receipt));
    return {rewardId:group[0].rewardId,originKey:agreed(scoped,"originKey"),projectId:agreed(details,"projectId"),
      roleId:agreed(details,"roleId"),assetId:agreed(scoped,"assetId"),recipientId:agreed(scoped,"recipientId"),
      state:"UNKNOWN",units:null,reason};
  }

  function choose(group,context){
    const sorted=[...group].sort((a,b)=>a.revision-b.revision);
    const latest=sorted.at(-1);
    const unknown=reason=>({...latest,state:"UNKNOWN",units:null,reason});
    let previous=null;
    for(const row of sorted){
      if(previous && previous.revision===row.revision){
        if(!same(previous,row,receipt))return unknown("conflict");
        continue;
      }
      if(row.state==="UNKNOWN")return unknown("unverified");
      if(!Number.isSafeInteger(row.revision)||row.revision<1||!states.includes(row.state)||!uint(row.units)||
          !same(row,context.evidence.get(row.evidenceRef),receipt))return unknown("evidence");
      if(previous){
        const step=states.indexOf(row.state)-states.indexOf(previous.state);
        if(step<0||step>1||(previous.state!=="EXPECTED"&&previous.units!==row.units))return unknown("transition");
      }else if(row.state==="PAID")return unknown("transition");
      previous=row;
    }
    if(!approvedAllocation(latest,context))return unknown("identity");
    if(latest.state!=="EXPECTED"&&!uint(context.sources.get(latest.originKey).capUnits))return unknown("cap");
    return {...latest,units:BigInt(latest.units),reason:null};
  }

  function adapt(data){
    if(data.scope!=="synthetic-ui-design-only")throw Error("Synthetic fixture required");
    const context={projects:unique(data.projects,"projectId"),tokens:unique(data.tokens,"assetId"),
      sources:unique(data.sources,"originKey"),evidence:unique(data.evidence,"evidenceRef"),recipient:data.recipientScope};
    const groups=new Map();
    for(const row of data.rewardRecords){
      if(!groups.has(row.rewardId))groups.set(row.rewardId,[]);
      groups.get(row.rewardId).push(row);
    }
    const projected=new Set();
    const rows=[...groups.keys()].sort().map(id=>{
      const group=groups.get(id);
      if(group.some(raw=>!same(raw,group[0],ids))){
        const notice=identityConflict(group,context,"identity");
        projected.add(notice);
        return notice;
      }
      return choose(group,context);
    });
    const allocations=new Map(),conflicts=new Set();
    // Index every revision, not just the selected row: a conflicting identity must not release a key for reuse.
    for(const raw of data.rewardRecords){
      if(!allocations.has(key(raw)))allocations.set(key(raw),new Set());
      allocations.get(key(raw)).add(raw.rewardId);
    }
    for(const values of allocations.values())if(values.size>1)for(const id of values)conflicts.add(id);
    const block=(row,reason)=>Object.assign(row,{state:"UNKNOWN",units:null,reason});
    const heldOrigins=new Set();
    for(const row of rows){
      const group=groups.get(row.rewardId);
      const clashes=projected.has(row);
      const duplicate=conflicts.has(row.rewardId);
      if(clashes||duplicate)for(const raw of group)heldOrigins.add(raw.originKey);
      if(duplicate)block(row,"duplicate");
    }

    const bySource=new Map();
    for(const row of rows){
      if(!bySource.has(row.originKey))bySource.set(row.originKey,[]);
      bySource.get(row.originKey).push(row);
    }
    for(const [origin,group] of bySource){
      const financial=group.filter(row=>row.state==="CONFIRMED"||row.state==="PAID");
      const cap=context.sources.get(origin)?.capUnits;
      if(!financial.length)continue;
      if(heldOrigins.has(origin)||group.some(row=>row.state==="UNKNOWN"))for(const row of financial)block(row,"scope");
      else if(financial.reduce((sum,row)=>sum+row.units,0n)>BigInt(cap))for(const row of financial)block(row,"cap");
    }
    const scoped=rows.filter(row=>row.recipientId===data.recipientScope &&
      (projected.has(row) || approvedAllocation(row,context)));
    // Keep the asset key for subtotal withholding; strip attribution and receipt details from the display model.
    const displayRows=scoped.map(row=>row.state==="UNKNOWN"
      ? {rewardId:row.rewardId,state:"UNKNOWN",assetId:row.assetId,units:null}
      : row);
    return {rows:displayRows,totals:totals(scoped),portfolioDelta:0n,tokens:context.tokens};
  }
  function totals(rows){
    const sums=new Map();
    for(const row of rows){
      const key=JSON.stringify([row.state,row.assetId]);
      sums.set(key,row.units===null?null:(sums.get(key)??0n)+row.units);
    }
    // A known subtotal is withheld where unknown evidence could change the asset-level balance.
    for(const row of rows)if(row.state==="UNKNOWN")for(const state of ["CONFIRMED","PAID"]){
      const key=JSON.stringify([state,row.assetId]);
      if(sums.has(key))sums.set(key,null);
    }
    return [...sums].map(([key,units])=>{
      const [state,assetId]=JSON.parse(key);
      return {state,assetId,units};
    });
  }
  const api=Object.freeze({adapt,decimal,totals});
  if(typeof module==="object")module.exports=api;
  else root.LQC_REWARDS=api;
})(globalThis);
