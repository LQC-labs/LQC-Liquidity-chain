import {MARKET_LIST, createState} from '../lending-ui-001/model.js';

export const accounts = Object.freeze({
  alpha:Object.freeze({label:'Demo 01',spot:Object.freeze({BNB:2n,WBNB:1n,LQC:20n}),margin:100000,lendingScale:1n}),
  beta:Object.freeze({label:'Demo 02',spot:Object.freeze({BNB:5n,WBNB:3n,LQC:50n}),margin:25000,lendingScale:2n})
});

export const getAccount = id => Object.hasOwn(accounts,id) ? accounts[id] : accounts.alpha;
export const currentAccount = () => {
  const id = new URLSearchParams(location.search).get('account');
  return Object.hasOwn(accounts,id)?id:'alpha';
};

export function lendingStates(id) {
  const factor=getAccount(id).lendingScale;
  return new Map(MARKET_LIST.map(market=>{
    const state=createState(market);
    for(const key of ['wallet','collateralWallet','supplied','collateral','debt'])state[key]*=factor;
    return [market.id,state];
  }));
}

const entry = (id,service,bucket,asset,amount,decimals) => ({id,service,bucket,asset,amount,decimals});
export function spotEntries(id) {
  return Object.entries(getAccount(id).spot).map(([asset,value])=>
    entry('spot:'+asset,'spot','available',asset==='WBNB'?asset:'t'+asset,value*10n**18n,18));
}
export function futuresEntries(snapshot) {
  const atoms = value=>BigInt(Math.round(value*1e8));
  return [
    entry('futures:cash','futures','available','USDT',atoms(snapshot.availableBalance),8),
    entry('futures:margin','futures','margin','USDT',atoms(snapshot.totalReserved),8)
  ];
}
export function lendingEntries(states) {
  return MARKET_LIST.flatMap(market=>{
    const s=states.get(market.id), row=(key,bucket,asset)=>entry(market.id+':'+key,'lending',bucket,asset,s[key],6);
    return [row('wallet','available',market.asset),row('collateralWallet','available',market.collateral),
      row('supplied','supplied',market.asset),row('collateral','collateral',market.collateral),row('debt','debt',market.asset)];
  });
}
export function initialLedger(id) {
  return {
    spot:spotEntries(id),
    futures:futuresEntries({availableBalance:getAccount(id).margin,totalReserved:0}),
    lending:lendingEntries(lendingStates(id))
  };
}

// Product snapshots replace the service view rather than adding another copy of its balances.
export function uniqueEntries(snapshots) {
  const positions=new Map();
  for(const row of snapshots.flat()){
    const key=row.service+':'+row.id;
    const previous=positions.get(key);
    if(previous&&(previous.amount!==row.amount||previous.asset!==row.asset||
      previous.bucket!==row.bucket||previous.decimals!==row.decimals)) throw new Error('Conflicting synthetic balance');
    positions.set(key,row);
  }
  return [...positions.values()];
}

export function publish(service,rows) {
  if(window.parent!==window)window.parent.postMessage({type:'lqc-demo-ledger',service,rows},location.origin);
}
