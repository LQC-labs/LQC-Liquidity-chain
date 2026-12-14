(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    require('./router-sdk.js');
    module.exports = factory(root.LQCRouterSDK);
  }
  else root.LQCSpotSmartRoute = factory(root.LQCRouterSDK);
})(globalThis, function (sdk) {
  'use strict';

  const bps = 10_000n;
  const unit = 10n ** 18n;
  const ceilDiv = (value,denominator)=>(value+denominator-1n)/denominator;
  const positive = value=>typeof value==='bigint' && value>0n;
  const nonnegative = value=>typeof value==='bigint' && value>=0n;

  // Each adapter quotes one leg in output-token units. Gas is per leg and separate
  // from amountOut. A fee already included in amountOut is informational only.
  function normalize(quote, request, provider) {
    if (!quote || quote.source!=='synthetic' || quote.pair!==request.pair ||
        quote.amountIn!==request.amountIn || quote.providerId!==provider.id ||
        !positive(quote.amountOut) || !positive(quote.capacity) || quote.capacity<request.amountIn ||
        !nonnegative(quote.feeOut) || !nonnegative(quote.gasOut) || !nonnegative(quote.gasNative) ||
        typeof quote.feeIncluded!=='boolean') return null;
    const deductedFee = quote.feeIncluded ? 0n : quote.feeOut;
    if (quote.amountOut <= deductedFee + quote.gasOut) return null;
    return {...quote,providerName:provider.name,receive:quote.amountOut-deductedFee,
      deductedFee,net:quote.amountOut-deductedFee-quote.gasOut};
  }

  function compare(adapters, request) {
    if (!positive(request?.amountIn) || typeof request.pair!=='string' ||
        new Set(adapters.map(adapter=>adapter.id)).size!==adapters.length) return null;
    const {amountIn}=request;
    const offer = (provider, size) => {
      if (!positive(size)) return null;
      const query={pair:request.pair,amountIn:size};
      try { return normalize(provider.quote(query),query,provider); }
      catch { return null; }
    };
    const plan = (kind, legs) => {
      const sum = key=>legs.reduce((total,leg)=>total+leg[key],0n);
      const receive=sum('receive'), gasOut=sum('gasOut');
      return {kind,legs,receive,gasOut,gasNative:sum('gasNative'),feeOut:sum('feeOut'),
        deductedFee:sum('deductedFee'),net:receive-gasOut};
    };
    const gasAllowed=route=>request.maxGasNative==null || (nonnegative(request.maxGasNative)&&route.gasNative<=request.maxGasNative);
    const singlePlans=adapters.map(adapter=>offer(adapter,amountIn))
      .filter(Boolean).map(leg=>plan('single',[leg])).filter(gasAllowed);
    const single=sdk.rankRouteQuotes(singlePlans.map(route=>({route,amountOut:route.receive,cost:route.gasOut})))
      .map(item=>item.route);
    const splits=[];
    for(let first=0;first<adapters.length;first++){
      for(let second=first+1;second<adapters.length;second++){
        const trySplit = a => {
          const legs=[offer(adapters[first],a),offer(adapters[second],amountIn-a)];
          if(legs.every(Boolean)){const route=plan('split',legs);if(gasAllowed(route))splits.push(route);}
        };
        const initialCount=splits.length;
        const grid=[25n,50n,75n].map(share=>amountIn*share/100n);
        grid.forEach(trySplit);
        // Explore capacity boundaries only when the fixed grid found no plan for this pair.
        if(request.capacityFallback===true && splits.length===initialCount){
          const probeSize=amountIn<unit/1000n?amountIn:unit/1000n;
          const firstCapacity=offer(adapters[first],probeSize)?.capacity;
          const secondCapacity=offer(adapters[second],probeSize)?.capacity;
          if(firstCapacity!==undefined && secondCapacity!==undefined){
            const edges=new Set([firstCapacity,amountIn-secondCapacity]);
            for(const a of edges){
              if(a>0n && a<amountIn && a<=firstCapacity && amountIn-a<=secondCapacity && !grid.includes(a))trySplit(a);
            }
          }
        }
      }
    }
    const bestSplit=splits.reduce((best,route)=>!best||route.net>best.net?route:best,null);
    const multiComplete=single.length>=2 && single.length===adapters.length;
    const bestSingle=single[0];
    const chosen=bestSplit && (!bestSingle || sdk.isSplitNetBetter(bestSingle.receive,bestSingle.gasOut,bestSplit.net))
      ? bestSplit : bestSingle;
    if(!chosen)return null;
    const alternative=(chosen.kind==='split'?single:[...single.slice(1),...splits])
      .reduce((best,route)=>!best||route.net>best.net?route:best,null);
    const comparablePlans=[...single,...splits];
    const verified=multiComplete && comparablePlans.every(route=>route.legs.every(leg=>leg.gasOut>0n&&leg.gasNative>0n));
    const allocation=sdk.summarizeSplit(chosen.legs.map(leg=>leg.providerName),chosen.legs.map(leg=>leg.amountIn),amountIn);
    return {chosen,alternative,bestSingle,bestSplit,verified,providerCount:single.length,allocation};
  }

  function createFixtures() {
    const providers=[
      {id:'pool-a',name:'Sample Pool A',feeIncluded:true,fee:25n,capacity:2n*unit,gas:260_000_000_000_000n,impact:520n},
      {id:'pool-b',name:'Sample Pool B',feeIncluded:false,fee:35n,capacity:17n*unit/10n,gas:330_000_000_000_000n,impact:360n}
    ];
    return providers.map(provider=>({
      id:provider.id,name:provider.name,
      quote({pair,amountIn}){
        const [from,to]=pair.split(':');
        if (!['BNB','WBNB','LQC'].includes(from)||!['BNB','WBNB','LQC'].includes(to)||from===to||
            (from!=='LQC'&&to!=='LQC')) return null;
        const reverse=from==='LQC';
        const capacity=reverse?provider.capacity*10n:provider.capacity;
        if(amountIn>capacity)return null;
        const ratio=reverse?[10000n,936n]:[936n,10000n];
        const raw=amountIn*ratio[0]/ratio[1];
        const priceImpact=ceilDiv(amountIn*provider.impact,capacity);
        const priced=raw*(bps-priceImpact)/bps;
        const feeOut=ceilDiv(priced*provider.fee,bps);
        const gasOut=reverse?provider.gas:ceilDiv(provider.gas*936n,10000n);
        return {source:'synthetic',pair,amountIn,providerId:provider.id,capacity,
          amountOut:provider.feeIncluded?priced-feeOut:priced,
          feeOut,feeIncluded:provider.feeIncluded,gasOut,gasNative:provider.gas};
      }
    }));
  }

  return {compare,createFixtures};
});
