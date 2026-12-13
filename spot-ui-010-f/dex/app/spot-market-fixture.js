(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../../../spot-ui-010-b/dex/app/spot-market-data.js'));
  else root.LQCSpotMarketFixture = factory(root.LQCSpotMarketData);
})(globalThis, function (data) {
  'use strict';

  // Fixed synthetic trades. These are neither estimates nor observations from a provider.
  const start = Date.UTC(2025, 8, 12, 12);
  const minute = 60_000;
  const day = 1440 * minute;
  const closes = [
    911,916,912,919,921,917,914,905,902,907,911,908,
    913,916,923,926,922,918,913,910,915,920,928,931,
    926,930,934,937,929,925,929,924,922,917,911,915,
    919,912,916,920,923,922,927,931,926,930,933,936
  ];
  const sizes = [2.4,1.2,3.3,2.1,4.8,1.5,2.8,3.7,2.2,1.7,4,2.6];
  const archive = [
    [2024,9,4,742],[2024,10,3,760],[2024,11,5,741],[2024,12,9,778],
    [2025,1,6,789],[2025,2,10,811],[2025,3,3,794],[2025,4,7,826],
    [2025,5,5,814],[2025,6,2,838],[2025,7,7,854],[2025,8,4,875],
    [2025,8,11,881],[2025,8,18,898],[2025,8,25,884],[2025,9,1,909],
    [2025,9,2,904],[2025,9,3,912],[2025,9,4,895],[2025,9,5,900],
    [2025,9,6,915],[2025,9,7,920],[2025,9,8,907],[2025,9,9,916],
    [2025,9,10,924],[2025,9,11,902]
  ];
  const hours = [903,898,904,906,909,903,899,906,913,909,902,907,911,908,912,915,913,910,905,911,913,909,910,911];
  const archiveTrades = archive.map(([year,month,date,price],i)=>({time:Date.UTC(year,month-1,date,10),price:price/10000,amount:sizes[i%sizes.length]}));
  const hourlyTrades = hours.map((price,i)=>({time:start-day+i*60*minute,price:price/10000,amount:sizes[i%sizes.length]}));
  const recentTrades = closes.flatMap((price,i)=>[
    {time:start+i*minute+5000,price:(closes[i-1]??909)/10000,amount:sizes[i%sizes.length]},
    {time:start+i*minute+22000,price:(price+(i%2===0?3:-3))/10000,amount:sizes[(i+3)%sizes.length]},
    {time:start+i*minute+50000,price:price/10000,amount:sizes[(i+5)%sizes.length]}
  ]);
  const updateTrade = {time:start+47*minute+57_000,price:0.0939,amount:2.7};
  const history = {'1m':48*minute,'3m':48*minute,'5m':60*minute,'15m':6*60*minute,'1h':24*60*minute,'1d':35*day,'1w':16*7*day,'1M':430*day};

  function frameFor(query, revision) {
    const {pair,interval} = query;
    const asOf = start+48*minute-1;
    const direct = pair === 'BNB:LQC' || pair === 'WBNB:LQC';
    const reverse = pair === 'LQC:BNB' || pair === 'LQC:WBNB';
    let trades = direct || reverse ? [...archiveTrades,...hourlyTrades,...recentTrades] : [];
    if (revision && trades.length) trades.push(updateTrade);
    trades = trades.filter(trade=>trade.time>=asOf-history[interval]);
    // Inverse charts use inverse price and actual quote amount from the same fixture trade.
    if (reverse) trades = trades.map(trade=>({...trade,price:1/trade.price,amount:trade.amount*trade.price}));
    return {pair,interval,kind:'synthetic',source:'spot-fixture-v1',asOf,revision,bars:data.aggregateTrades(trades,interval)};
  }

  function createFixtureAdapter({updateAfterMs=3600}={}) {
    return {
      async load(query) { return frameFor(query,0); },
      subscribe(query,{signal},receive) {
        const timer=setTimeout(()=>{
          if (!signal.aborted) {
            const frame=frameFor(query,1);
            receive({type:'rows',frame:{...frame,bars:frame.bars.slice(-1)}});
          }
        },updateAfterMs);
        return ()=>clearTimeout(timer);
      }
    };
  }

  return {createFixtureAdapter,frameFor};
});
