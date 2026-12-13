import {currentAccount,lendingStates,lendingEntries,publish} from '../account-model.mjs';
import {MARKET_LIST,amountFromInput,rates,risk,preview,advance} from '../../lending-ui-001/model.js';

const copy = {
  simulation:['합성 거래 모드','Simulated mode'], title:['예치·대출','Lending'], local:['로컬 합성 데이터 · 실제 자금 이동 없음','Local synthetic data · No real funds'],
  spot:['현물','Spot'], futures:['선물','Futures'], account:['내 계정','My account'], markets:['대출 시장','Lending markets'],
  aprNote:['연이율(APR) · 합성','APR · Synthetic'], health:['헬스 팩터','Health factor'], manage:['자산 관리','Manage assets'],
  supply:['예치','Supply'], borrow:['대출','Borrow'], repay:['상환','Repay'], withdraw:['출금','Withdraw'],
  kind:['자산 유형','Asset type'], liquidity:['시장 유동성','Market liquidity'], collateral:['담보','Collateral'],
  amount:['수량','Amount'], max:['최대','Max'], review:['합성 작업 검토','Review simulation'], confirm:['합성 반영','Apply simulation'], close:['닫기','Close'],
  interest:['이자','Interest'], interestNote:['현재 합성 APR 기준 30일 단리 예시','30-day simple interest at the current synthetic APR'],
  advance:['합성 30일 진행','Advance 30 simulated days'], supplyApr:['예치 APR','Supply APR'], borrowApr:['대출 APR','Borrow APR'],
  utilization:['이용률','Utilization'], cash:['가용 유동성','Available liquidity'], supplied:['유동성 예치 잔액','Supplied liquidity'],
  wallet:['사용 가능 (합성)','Available (synthetic)'], collateralValue:['담보 평가액 (합성)','Collateral value (synthetic)'],
  debt:['미상환 대출','Outstanding debt'], collateralWallet:['미예치 담보 자산','Unposted collateral asset'],
  ltv:['최대 LTV','Maximum LTV'], threshold:['청산 기준 LTV','Liquidation threshold'], headroom:['담보 기준 추가 대출 한도','Borrow headroom from collateral'],
  noDebt:['미상환 대출 없음','No outstanding debt'], healthy:['담보 한도 이내','Within collateral limit'],
  limit:['담보 한도 초과','Above collateral limit'], liquidatable:['청산 기준 도달','Liquidation threshold reached'],
  allowed:['최대 처리 수량','Maximum amount'], action:['작업','Action'], afterSupply:['반영 후 예치','Supply after'],
  afterDebt:['반영 후 대출','Debt after'], afterCollateral:['반영 후 담보','Collateral after'], afterHealth:['반영 후 헬스 팩터','Health factor after'],
  earned:['누적 예치 이자','Cumulative supply interest'], owed:['누적 대출 이자','Cumulative borrow interest'],
  repayAll:['전액 상환 검토','Review full repayment'], afterWallet:['반영 후 가용 잔액','Available balance after'],
  days:['경과일 (합성)','Simulated days'], done:['합성 계정에 반영했습니다.','Applied to the simulated account.'],
  invalid:['양수를 소수점 6자리 이내로 입력하세요.','Enter a positive amount with up to 6 decimals.'],
  balance:['합성 가용 잔액이 부족합니다.','Insufficient simulated balance.'], suppliedError:['예치 잔액보다 많이 출금할 수 없습니다.','Amount exceeds your supplied balance.'],
  collateralError:['보유 담보보다 많이 출금할 수 없습니다.','Amount exceeds your posted collateral.'],
  debtError:['미상환 대출보다 많이 상환할 수 없습니다.','Amount exceeds outstanding debt.'],
  cashError:['시장 가용 유동성이 부족합니다.','Insufficient market liquidity.'], ltvError:['대출 또는 담보 출금 후 최대 LTV를 초과합니다.','The action would exceed maximum LTV.']
};

const $ = id => document.getElementById(id);
const i18n = window.LQCI18N;
const t = key => copy[key][i18n.getLocale()==='ko'?0:1];
const states = lendingStates(currentAccount());
const dialog = $('reviewDialog'), amountInput = $('amount');
const errors = {invalid:'invalid',balance:'balance',supplied:'suppliedError',collateral:'collateralError',debt:'debtError',liquidity:'cashError',ltv:'ltvError'};
let market = MARKET_LIST[0], action = 'supply', reviewed, notice;
const state = () => states.get(market.id);
const min = (a,b) => a<b?a:b;
const fmt = (value,unit) => i18n.amount(value,6,unit);
const percent = bps => i18n.number(Number(bps)/10000,{style:'percent',maximumFractionDigits:2});
const health = value => value===null?'—':i18n.number(Number(value)/10000,{maximumFractionDigits:2});
const transaction = () => $('assetKind').value==='collateral' && (action==='supply'||action==='withdraw')
  ? action==='supply'?'depositCollateral':'withdrawCollateral'
  : action;
const unit = () => ['depositCollateral','withdrawCollateral'].includes(transaction())?market.collateral:market.asset;

function make(tag,text) {
  const node = document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  return node;
}

function fields(root, rows) {
  root.replaceChildren(...rows.map(([key,value])=>{
    const entry=make('div'), detail=make('dd',value);
    detail.dir='auto';
    entry.append(make('dt',t(key)),detail);
    return entry;
  }));
}

function maxAmount() {
  const s=state(), accountRisk=risk(market,s);
  switch(transaction()){
    case 'supply': return s.wallet;
    case 'withdraw': return min(s.supplied,s.cash);
    case 'depositCollateral': return s.collateralWallet;
    case 'withdrawCollateral': {
      const divisor=market.price*market.maxLtv;
      const required=(s.debt*10000n+divisor-1n)/divisor;
      return s.collateral>required?s.collateral-required:0n;
    }
    case 'borrow': return min(accountRisk.headroom,s.cash);
    case 'repay': return min(s.debt,s.wallet);
  }
}

function showNotice(key,error=false) {
  notice=key?{key,error}:undefined;
  $('notice').textContent=key?t(key):'';
  $('notice').dataset.error=String(error);
}

function renderMarkets() {
  $('markets').replaceChildren(...MARKET_LIST.map(item=>{
    const button=make('button'), title=make('strong',item.collateral+' / '+item.asset), details=make('dl');
    const metrics=rates(item,states.get(item.id));
    button.type='button';
    button.dataset.market=item.id;
    button.setAttribute('aria-pressed',String(item===market));
    title.className='market-card-title';
    title.dir='ltr';
    details.className='market-card-rates';
    fields(details,[['supplyApr',percent(metrics.supply)],['borrowApr',percent(metrics.borrow)],['utilization',percent(metrics.utilization)]]);
    button.append(title,details);
    return button;
  }));
}

function renderAccount() {
  const s=state(), status=risk(market,s);
  $('accountMarket').textContent=$('actionMarket').textContent=market.collateral+' / '+market.asset;
  fields($('accountFacts'),[
    ['supplied',fmt(s.supplied,market.asset)],['debt',fmt(s.debt,market.asset)],
    ['collateral',fmt(s.collateral,market.collateral)],['collateralValue',fmt(status.collateralValue,market.asset)]
  ]);
  const stateKey=status.health===null?'noDebt':status.liquidatable?'liquidatable':s.debt>status.debtLimit?'limit':'healthy';
  $('healthInfo').textContent=t(stateKey);
  $('healthInfo').dataset.risk=stateKey;
  $('healthValue').textContent=health(status.health);
  fields($('riskFacts'),[['ltv',percent(market.maxLtv)],['threshold',percent(market.threshold)],['headroom',fmt(status.headroom,market.asset)]]);
  fields($('interestFacts'),[
    ['earned',fmt(s.earned,market.asset)],['owed',fmt(s.interest,market.asset)],['days',i18n.number(s.days)]
  ]);
}

function renderAction() {
  const s=state();
  $('assetChoice').hidden=!['supply','withdraw'].includes(action);
  $('unit').textContent=unit();
  $('repayAll').hidden=action!=='repay';
  $('repayAll').disabled=s.debt===0n;
  fields($('actionFacts'),[
    ['wallet',fmt(s.wallet,market.asset)],['collateralWallet',fmt(s.collateralWallet,market.collateral)],
    ['cash',fmt(s.cash,market.asset)],['allowed',fmt(maxAmount(),unit())]
  ]);
}

function render() {
  publish('lending',lendingEntries(states));
  renderMarkets();
  renderAccount();
  renderAction();
}

function renderReview() {
  const {next,amount,asset,isCollateral}=reviewed;
  fields($('reviewFacts'),[
    ['action',t(action)+(isCollateral?' · '+t('collateral'):'')],['amount',fmt(amount,asset)],
    ['afterSupply',fmt(next.supplied,market.asset)],['afterDebt',fmt(next.debt,market.asset)],
    ['afterCollateral',fmt(next.collateral,market.collateral)],['afterWallet',fmt(next.wallet,market.asset)],['afterHealth',health(risk(market,next).health)]
  ]);
}

function applyLocale() {
  i18n.apply();
  for(const element of document.querySelectorAll('[data-copy]')){
    element.textContent=t(element.dataset.copy);
    if(i18n.isPreview())element.lang='en';
    else element.removeAttribute('lang');
  }
  for(const element of document.querySelectorAll('[data-copy-aria]'))element.setAttribute('aria-label',t(element.dataset.copyAria));
  render();
  if(notice)showNotice(notice.key,notice.error);
  if(dialog.open&&reviewed)renderReview();
}

$('markets').addEventListener('click',event=>{
  const selected=event.target.closest('[data-market]');
  if(!selected)return;
  market=MARKET_LIST.find(item=>item.id===selected.dataset.market);
  amountInput.value='';
  showNotice();
  render();
  document.querySelector('[data-market="'+market.id+'"]').focus();
});

for(const button of document.querySelectorAll('[data-action]'))button.onclick=()=>{
  action=button.dataset.action;
  $('assetKind').value='liquidity';
  for(const tab of document.querySelectorAll('[data-action]'))tab.setAttribute('aria-pressed',String(tab===button));
  amountInput.value='';
  showNotice();
  renderAction();
};

$('assetKind').onchange=()=>{
  amountInput.value='';
  showNotice();
  renderAction();
};
amountInput.oninput=()=>showNotice();
$('max').onclick=()=>{
  const value=maxAmount(), whole=value/1000000n;
  const fraction=(value%1000000n).toString().padStart(6,'0').replace(/0+$/,'');
  amountInput.value=fraction?whole+'.'+fraction:String(whole);
  showNotice();
};
$('actionForm').onsubmit=event=>{
  event.preventDefault();
  openReview(amountFromInput(amountInput.value));
};
$('repayAll').onclick=()=>openReview(state().debt);
function openReview(amount){
  const kind=transaction();
  const result=preview(market,state(),kind,amount);
  if(result.error)return showNotice(errors[result.error],true);
  reviewed={next:result.next,amount,asset:unit(),isCollateral:kind.endsWith('Collateral')};
  renderReview();
  dialog.showModal();
  $('dismiss').focus();
}
$('dismiss').onclick=()=>dialog.close();
dialog.onclose=()=>{if(!dialog.open)reviewed=undefined;};
$('confirm').onclick=()=>{
  if(!reviewed)return;
  states.set(market.id,reviewed.next);
  reviewed=undefined;
  dialog.close();
  amountInput.value='';
  render();
  showNotice('done');
};
$('advance').onclick=()=>{
  states.set(market.id,advance(market,state()));
  render();
};

i18n.bindSelect($('languageSelect'));
window.addEventListener('lqc:localechange',applyLocale);
applyLocale();
