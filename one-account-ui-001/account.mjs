import {renderStablecoin} from '../lqusd-integration-001/stablecoin.mjs';
import {accounts,currentAccount,initialLedger,uniqueEntries} from './account-model.mjs';

import {rewardRecordsFor,rewardTotals} from './reward-model.mjs';

const i18n=window.LQCI18N;
const $=id=>document.getElementById(id);
const copy={
  synthetic:['합성 계정','Synthetic account'],
  local:['로컬 합성 데이터 · 실제 계정이나 자산과 연결되지 않습니다.','Local synthetic data · No live accounts or assets'],
  account:['공통 계정','Common account'],
  spot:['현물','Spot'],futures:['Futures','Futures'],lending:['Lending','Lending'],
  available:['서비스 가용 잔액','Available within service'],
  supplied:['예치 자산','Supplied assets'],margin:['예약 증거금','Reserved margin'],
  collateral:['잠긴 담보','Posted collateral'],debt:['미상환 부채','Outstanding debt'],
  walletNote:['각 서비스 안에서 사용할 수 있는 합성 잔액입니다. 서비스 간 이동 가능 잔액이나 실제 자산으로 간주하지 않습니다.','Synthetic balances available within each service. They are not transferable across services or real assets.'],
  portfolioNote:['서비스별 가용 잔액·예치·증거금·담보·부채를 별도로 표시합니다. 미확정 보상과 합성 지급 이력은 잔액 집계에서 제외됩니다.','Available balances, supply, margin, collateral and debt are separate. Unconfirmed rewards and synthetic payout history are excluded.'],
  rewards:['Creator 보상 상태 · 합성','Creator reward status · Synthetic'],creatorLink:['Creator 내역 보기','View Creator history'],
  rewardsNote:['보상 기록은 아래에 별도로 표시됩니다. 이 금액은 Wallet이나 Portfolio 자산에 합산되지 않으며 향후 지급을 보장하지 않습니다.','Reward records are shown separately. These amounts are excluded from Wallet and Portfolio assets and do not guarantee future payment.'],
  expected:['예정액 · 미확정','Expected · Unconfirmed'],confirmed:['확정액 · 미지급','Confirmed · Unpaid'],paid:['지급 완료액 · 합성','Paid · Synthetic'],
  valuation:['평가 합계','Valuation totals'],
  totalAssets:['총자산','Total assets'],totalDebt:['총부채','Total liabilities'],netAssets:['순자산','Net assets'],
  unconfirmed:['미확인','Unconfirmed'],
  valuationNote:['모든 잔액을 동일 통화로 평가할 적격 가격 근거가 없습니다. 아래에서 자산과 부채를 종목별로 확인할 수 있습니다.','Qualified prices in a common currency are unavailable for the full ledger. Asset and liability amounts are listed by token below.'],
  noRows:['표시할 합성 잔액이 없습니다.','No synthetic balances to show.']
};
const t=key=>copy[key][i18n.getLocale()==='ko'?0:1];
const routes={spot:'spot',futures:'futures',lending:'lending',launchpad:'workspace',creator:'workspace',space:'workspace'};
const views=['wallet','portfolio','lqusd',...Object.keys(routes)];
const ledgers=new Map(Object.keys(accounts).map(id=>[id,initialLedger(id)]));
const frames=new Map();
let account=currentAccount(),activeView='wallet';
const node=(tag,value)=>{
  const item=document.createElement(tag);
  if(value!==undefined)item.textContent=value;
  return item;
};

function balanceCard(label,rows) {
  const card=node('article'), facts=node('dl');
  facts.className='estimate';
  card.append(node('h3',label),facts);
  for(const row of rows){
    const line=node('div'), amount=node('dd',i18n.amount(row.amount,row.decimals,row.asset));
    line.dataset.balance=row.id;
    amount.dir='auto';
    line.append(node('dt',row.asset),amount);
    facts.append(line);
  }
  if(!rows.length)facts.append(node('p',t('noRows')));
  return card;
}

function renderBalances() {
  renderStablecoin(account,i18n);
  const entries=uniqueEntries(Object.values(ledgers.get(account)));
  $('walletRows').replaceChildren(...['spot','futures','lending'].map(service=>
    balanceCard(t(service),entries.filter(row=>row.service===service&&row.bucket==='available'))));
  $('rewardRows').replaceChildren(...Object.entries(rewardTotals(rewardRecordsFor(account))).map(([status,amount])=>{
    const row=node('div');
    row.dataset.reward=status;
    row.append(node('dt',t(status)),node('dd',i18n.number(amount)+' tLQC'));
    return row;
  }));
  const groups=['available','supplied','margin','collateral','debt'];
  $('portfolioRows').replaceChildren(...groups.map(group=>{
    const card=balanceCard(t(group),entries.filter(row=>row.bucket===group));
    card.dataset.bucket=group;
    for(const row of card.querySelectorAll('[data-balance]')){
      const item=entries.find(entry=>entry.id===row.dataset.balance);
      row.querySelector('dt').textContent=t(item.service)+' · '+item.asset;
    }
    return card;
  }));
}

function syncFrame(iframe) {
  const child=iframe.contentWindow;
  if(!child?.LQCI18N)return;
  child.document.documentElement.dataset.spotTheme=document.documentElement.dataset.spotTheme;
  if(child.document.querySelector('#languageSelect')?.value!==$('languageSelect').value)
    child.LQCI18N.setLocale($('languageSelect').value);
}

function selectWorkspaceView({iframe,route,view}) {
  if(route!=='workspace')return;
  const child=iframe.contentWindow;
  if(!child?.location.pathname.endsWith('/workspace.html')||child.location.hash==='#'+view)return;
  child.history.replaceState(child.history.state,'','#'+view);
  child.dispatchEvent(new child.Event('hashchange'));
}

function frameFor(view) {
  const route=routes[view],key=account+':'+route;
  let entry=frames.get(key);
  if(!entry){
    const iframe=node('iframe');
    iframe.sandbox='allow-scripts allow-same-origin allow-forms';
    iframe.title=accounts[account].label+' · '+view;
    iframe.dataset.account=account;
    iframe.dataset.service=route;
    entry={iframe,account,route,view};
    frames.set(key,entry);
    iframe.addEventListener('load',()=>{
      selectWorkspaceView(entry);
      syncFrame(iframe);
      iframe.contentDocument?.addEventListener('click',event=>{
        const target=event.target.closest('[data-account-view]');
        if(!target)return;
        event.preventDefault();
        location.hash=target.dataset.accountView;
      });
    });
    const page='services/'+route+'.html';
    iframe.src=page+'?account='+account+(route==='workspace'?'#'+view:'');
    $('workspace').append(iframe);
  }else{
    entry.view=view;
    selectWorkspaceView(entry);
  }
  return entry.iframe;
}

function updateAccountUrl() {
  const url=new URL(location.href);
  if(url.searchParams.get('account')===account)return;
  url.searchParams.set('account',account);
  history.replaceState(history.state,'',url);
}

function showView() {
  updateAccountUrl();
  const requested=location.hash.slice(1);
  activeView=views.includes(requested)?requested:'wallet';
  for(const key of ['wallet','portfolio','lqusd'])$(key).hidden=key!==activeView;
  $('workspace').hidden=!routes[activeView];
  for(const {iframe} of frames.values())iframe.hidden=true;
  if(routes[activeView]){
    const iframe=frameFor(activeView);
    iframe.hidden=false;
    iframe.title=accounts[account].label+' · '+activeView;
    syncFrame(iframe);
  }
  for(const link of $('services').querySelectorAll('[data-view]')){
    if(link.dataset.view===activeView)link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  renderBalances();
}

window.addEventListener('message',event=>{
  const message=event.data;
  if(event.origin!==location.origin||message?.type!=='lqc-demo-ledger'||!Array.isArray(message.rows))return;
  const source=[...frames.values()].find(entry=>entry.iframe.contentWindow===event.source);
  if(!source||source.route!==message.service||!['futures','lending'].includes(source.route))return;
  const ledger=ledgers.get(source.account);
  const expected=ledger[source.route];
  if(message.rows.length!==expected.length||!expected.every(row=>message.rows.some(next=>
    next?.id===row.id&&next.service===row.service&&next.bucket===row.bucket&&next.asset===row.asset&&
    next.decimals===row.decimals&&typeof next.amount==='bigint'&&next.amount>=0n)))return;
  ledger[source.route]=message.rows;
  if(source.account===account)renderBalances();
});

function applyLocale() {
  i18n.apply();
  for(const item of document.querySelectorAll('[data-copy]')){
    item.textContent=t(item.dataset.copy);
    if(i18n.isPreview())item.lang='en';
    else item.removeAttribute('lang');
  }
  for(const {iframe} of frames.values())syncFrame(iframe);
  renderBalances();
}
$('accountSelect').replaceChildren(...Object.entries(accounts).map(([id,profile])=>new Option(profile.label,id)));
$('accountSelect').value=account;
$('accountSelect').onchange=event=>{
  if(!Object.hasOwn(accounts,event.target.value))return;
  account=event.target.value;
  showView();
};
i18n.bindSelect($('languageSelect'));
window.addEventListener('lqc:localechange',applyLocale);
window.addEventListener('hashchange',showView);
new MutationObserver(()=>{for(const {iframe} of frames.values())syncFrame(iframe);})
  .observe(document.documentElement,{attributes:true,attributeFilter:['data-spot-theme']});
applyLocale();
showView();
