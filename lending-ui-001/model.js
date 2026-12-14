const UNIT = 1_000_000n;
const BPS = 10_000n;
const YEAR_DAYS = 365n;

const markets = [
  {id:'wbnb-usdt', collateral:'WBNB', asset:'USDT', price:550n, optimal:8000n, base:200n, slope1:600n, slope2:2400n, reserve:1000n, maxLtv:5000n, threshold:7000n, cash:65000n, poolDebt:35000n, collateralBalance:12n, locked:2n, deposit:1200n, debt:300n},
  {id:'weth-usdc', collateral:'WETH', asset:'USDC', price:2600n, optimal:7500n, base:150n, slope1:450n, slope2:2800n, reserve:1200n, maxLtv:4500n, threshold:6500n, cash:84000n, poolDebt:56000n, collateralBalance:5n, locked:1n, deposit:750n, debt:400n}
];

export const MARKET_LIST = Object.freeze(markets.map(Object.freeze));
export const scale = value => value * UNIT;

export function createState(market) {
  return {
    wallet:scale(10000n), collateralWallet:scale(market.collateralBalance),
    supplied:scale(market.deposit), collateral:scale(market.locked), debt:scale(market.debt),
    cash:scale(market.cash), poolDebt:scale(market.poolDebt), poolSupply:scale(market.cash+market.poolDebt),
    earned:0n, interest:0n, days:0
  };
}

export function amountFromInput(input) {
  if (!/^\d{1,12}(?:\.\d{1,6})?$/.test(input)) return null;
  const [whole, fraction=''] = input.split('.');
  const amount = scale(BigInt(whole))+BigInt(fraction.padEnd(6,'0'));
  return amount > 0n ? amount : null;
}

export function rates(market,state) {
  const grossLiquidity = state.cash+state.poolDebt;
  const utilization = grossLiquidity === 0n ? 0n : state.poolDebt*BPS/grossLiquidity;
  const borrow = utilization <= market.optimal
    ? market.base+market.slope1*utilization/market.optimal
    : market.base+market.slope1+market.slope2*(utilization-market.optimal)/(BPS-market.optimal);
  return {utilization,borrow,supply:borrow*utilization*(BPS-market.reserve)/(BPS*BPS)};
}

export function risk(market,state) {
  const collateralValue = state.collateral*market.price;
  const debtLimit = collateralValue*market.maxLtv/BPS;
  return {
    collateralValue, debtLimit, liquidatable:state.debt > 0n && collateralValue*market.threshold <= state.debt*BPS,
    headroom:debtLimit > state.debt ? debtLimit-state.debt : 0n,
    health:state.debt === 0n ? null : collateralValue*market.threshold/state.debt
  };
}

export function preview(market,state,action,amount) {
  const next = {...state};
  if (amount === null || amount <= 0n) return {error:'invalid'};
  switch(action) {
    case 'supply':
      if (amount > state.wallet) return {error:'balance'};
      next.wallet-=amount; next.supplied+=amount; next.cash+=amount; next.poolSupply+=amount;
      break;
    case 'withdraw':
      if (amount > state.supplied) return {error:'supplied'};
      if (amount > state.cash) return {error:'liquidity'};
      next.wallet+=amount; next.supplied-=amount; next.cash-=amount; next.poolSupply-=amount;
      break;
    case 'depositCollateral':
      if (amount > state.collateralWallet) return {error:'balance'};
      next.collateralWallet-=amount; next.collateral+=amount;
      break;
    case 'withdrawCollateral':
      if (amount > state.collateral) return {error:'collateral'};
      next.collateralWallet+=amount; next.collateral-=amount;
      if (risk(market,next).debtLimit < next.debt) return {error:'ltv'};
      break;
    case 'borrow':
      if (amount > state.cash) return {error:'liquidity'};
      if (amount > risk(market,state).headroom) return {error:'ltv'};
      next.wallet+=amount; next.debt+=amount; next.cash-=amount; next.poolDebt+=amount;
      break;
    case 'repay':
      if (amount > state.debt) return {error:'debt'};
      if (amount > state.wallet) return {error:'balance'};
      next.wallet-=amount; next.debt-=amount; next.cash+=amount; next.poolDebt-=amount;
      break;
    default:
      return {error:'invalid'};
  }
  return {next};
}

// Apply a single explicit 30-day simple-interest snapshot using synthetic APR.
export function advance(market,state) {
  const apr = rates(market,state);
  const interest = (value,rate) => value*rate*30n/(BPS*YEAR_DAYS);
  const earned = interest(state.supplied,apr.supply);
  const owed = interest(state.debt,apr.borrow);
  return {...state,days:state.days+30,
    supplied:state.supplied+earned, debt:state.debt+owed,
    earned:state.earned+earned, interest:state.interest+owed,
    poolSupply:state.poolSupply+interest(state.poolSupply,apr.supply),
    poolDebt:state.poolDebt+interest(state.poolDebt,apr.borrow)
  };
}
