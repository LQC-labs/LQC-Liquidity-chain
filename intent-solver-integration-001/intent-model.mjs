const UNIT = 10n**18n;
const tradeUnits = new Set(['BNB','LQC','WBNB']);
const quoteLifetimes = new Set([15,30,60]);
const slippages = new Set([0.1,0.5,1]);
const examples = new Set(['missing','complete']);

export function parseAmount(input) {
  if(typeof input!=='string'||!/^\d{1,10}(?:\.\d{1,18})?$/.test(input))return null;
  const [whole,fraction='']=input.split('.');
  const atoms=BigInt(whole)*UNIT+BigInt(fraction.padEnd(18,'0'));
  return atoms>0n?atoms:null;
}

export function reviewIntent({input,from,to,slippage,seconds,scenario,available,now},sdk,router) {
  const amount=parseAmount(input);
  if(amount===null||typeof available!=='bigint'||amount>available||!tradeUnits.has(from)||!tradeUnits.has(to)||
    from===to||!(from==='LQC'||to==='LQC')||!slippages.has(slippage)||
    !quoteLifetimes.has(seconds)||!examples.has(scenario)||!Number.isSafeInteger(now)||now<0||
    !Number.isSafeInteger(now+seconds*1000)){
    throw new Error('INVALID_INTENT_TERMS');
  }
  const result=router.compare(router.createFixtures(),{pair:from+':'+to,amountIn:amount});
  if(!result)throw new Error('NO_SAMPLE_ROUTE');

  const routes=[result.bestSingle,result.bestSplit].filter(Boolean).map(route=>{
    // The missing fixture models absent split-wide cost evidence, even if its individual legs have examples.
    const costComplete=scenario==='complete'||route.kind==='single';
    const minimum=sdk.minimumAmountOut(route.receive,slippage);
    if(minimum<=0n)throw new Error('INVALID_INTENT_TERMS');
    return {
      kind:route.kind, expected:route.receive, minimum, feeOut:route.feeOut,
      gasNative:costComplete?route.gasNative:null,
      costOut:costComplete?route.gasOut:null,
      legs:sdk.summarizeSplit(route.legs.map(leg=>leg.providerName),route.legs.map(leg=>leg.amountIn),amount)
        .map((leg,index)=>({...leg,feeOut:route.legs[index].feeOut,feeIncluded:route.legs[index].feeIncluded}))
    };
  });

  let leader=null;
  if(result.verified&&routes.length===2&&routes.every(route=>route.costOut!==null)){
    const ranking=sdk.rankRouteQuotes(routes.map(route=>({route,amountOut:route.expected,cost:route.costOut})));
    if(ranking.length===2&&ranking[0].netAmountOut>ranking[1].netAmountOut)leader=ranking[0].route.kind;
  }

  return {kind:'synthetic',status:'review',route:null,reason:null,
    from,to,amount,slippage,scenario,expiresAt:now+seconds*1000,routes,leader};
}

export function advanceIntent(snapshot,action,now,routeKind) {
  const legal=snapshot?.status==='review'?['queue']:snapshot?.status==='pending'?['fail','complete']:[];
  if(!legal.includes(action)||!Number.isSafeInteger(now)||now<0)throw new Error('INVALID_INTENT_TRANSITION');
  if(now>=snapshot.expiresAt)return {...snapshot,status:'failed',reason:'expired'};
  if(action==='queue'){
    if(!snapshot.routes.some(route=>route.kind===routeKind))throw new Error('ROUTE_REQUIRED');
    return {...snapshot,status:'pending',route:routeKind};
  }
  if(action==='fail')return {...snapshot,status:'failed',reason:'fixtureFailure'};
  const route=snapshot.routes.find(item=>item.kind===snapshot.route);
  // A sample with missing cost evidence may be inspected but cannot end in synthetic acceptance.
  if(!route||route.costOut===null)return {...snapshot,status:'failed',reason:'missingCost'};
  return {...snapshot,status:'completed'};
}
