(function (root) {
  "use strict";
  const candidates=["eligible","unavailable","limit","expired","paused","unknown","stale","mismatch","compound","zero"];
  const services=["dex","lending","futures","lqusd"];
  const accounts=["account-a","account-b"];

  function create(service, scenario, account) {
    if(!services.includes(service) || !accounts.includes(account) || !candidates.includes(scenario))
      throw Error("Unknown synthetic selection");
    const scope={chain:"synthetic-chain-97",token:"tBNB",decimals:18,account,service,ledger:"synthetic-network-fee"};
    const now=1200;
    const costs={dex:["1800000000000000","200000000000000"],lending:["2300000000000000","300000000000000"],
      futures:["3200000000000000","400000000000000"],lqusd:["1400000000000000","250000000000000"]};
    const [execution,priority]=costs[service];
    const fee={id:"execution",...scope,units:scenario==="zero"?"0":execution};
    const snapshot={
      scope:"synthetic-gasless-ui",...scope,now,accountStatus:account==="account-a"?"active":"inactive",
      eligible:account==="account-a" && service!=="lqusd",
      provider:{type:service==="lending"?"relay":"paymaster",status:"available",...scope},
      quote:{...scope,issuedAt:1160,expiresAt:1300,priceAge:23},
      feeLines:[fee,{...fee},{id:"priority",...scope,units:scenario==="zero"?"0":priority}],
      policy:{...scope,perOperation:"3000000000000000",remaining:"9000000000000000",validUntil:1320}
    };
    if(scenario==="unavailable")snapshot.eligible=false;
    if(scenario==="limit")snapshot.policy.remaining="100000000000000";
    if(scenario==="expired")snapshot.quote.expiresAt=now;
    if(scenario==="paused")snapshot.provider.status="paused";
    if(scenario==="unknown")snapshot.feeLines=null;
    if(scenario==="stale")snapshot.quote.priceAge=121;
    if(scenario==="mismatch")snapshot.quote.chain="synthetic-chain-other";
    if(scenario==="compound"){
      snapshot.feeLines[0].units="invalid";
      snapshot.feeLines[2].token="OTHER";
      snapshot.policy.validUntil=now;
      snapshot.provider.status="paused";
      snapshot.quote.priceAge=121;
    }
    return snapshot;
  }

  const createJSON=(service,scenario,account)=>JSON.stringify(create(service,scenario,account));
  function selectionJSON(service,scenario,account) {
    const {chain,token,decimals,ledger,now}=create(service,scenario,account);
    return JSON.stringify({chain,token,decimals,account,service,ledger,now});
  }
  const api={create,createJSON,selectionJSON,candidates,services,accounts};
  if(typeof module==="object")module.exports=api;
  else root.LQC_GASLESS_FIXTURES=api;
})(globalThis);
