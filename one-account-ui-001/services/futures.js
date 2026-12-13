import {currentAccount,getAccount,futuresEntries,publish} from '../account-model.mjs';
import { listActiveFuturesMarkets, normalizeFuturesSymbol } from '../../dex/app/futures/markets.js';
import { demoMarketData } from '../../dex/app/futures/market-data-adapter.js';
import { buildDemoOrder } from '../../dex/app/futures/order-engine.js';
import { createDemoMarginAccount } from '../../dex/app/futures/account-engine.js';
import { createDemoPositionBook } from '../../dex/app/futures/position-book.js';
import { markDemoPosition } from '../../dex/app/futures/position-engine.js';

const copy = {
  simulation:['합성 거래 모드','Simulated trading'],
  futures:['무기한 선물','Perpetual futures'], localOnly:['로컬 합성 데이터 · 실제 주문 및 자금 이동 없음','Local synthetic data · No real orders or funds'],
  markets:['시장','Markets'], order:['주문','Order'], activity:['포지션·내역','Positions & orders'],
  perpetual:['무기한 · 합성','Perpetual · Synthetic'], mark:['합성 마크 가격','Synthetic mark price'],
  change:['표본 변동','Sample change'], marketMax:['최대 레버리지','Max leverage'], intervals:['차트 주기','Chart intervals'],
  chart:['합성 캔들 및 거래량','Synthetic candlesticks and volume'], direction:['방향','Side'], orderType:['주문 유형','Order type'],
  marketOrder:['시장가','Market'], limitOrder:['지정가','Limit'], quantity:['수량','Quantity'], limitPrice:['지정가 (USDT)','Limit price (USDT)'],
  leverage:['레버리지','Leverage'], marginMode:['증거금 모드','Margin mode'], isolated:['격리','Isolated'],
  balance:['사용 가능 (합성)','Available (synthetic)'], notional:['명목 가치','Notional'], initialMargin:['예상 초기 증거금','Est. initial margin'],
  review:['합성 주문 검토','Review simulated order'], positions:['포지션','Positions'], orders:['미체결 주문','Open orders'],
  history:['주문 내역','Order history'], risk:['합성 검토는 수수료·펀딩·슬리피지를 포함하지 않습니다. 지정가는 로컬에서 대기 및 취소만 지원합니다.','Simulation excludes fees, funding and slippage. Limit orders can be queued and canceled locally.'],
  search:['시장 검색','Search markets'], close:['닫기','Close'], confirm:['합성 주문 만들기','Create simulated order'],
  noMarkets:['일치하는 시장이 없습니다.','No matching markets.'], noPositions:['합성 포지션이 없습니다.','No simulated positions.'],
  noOrders:['대기 중인 합성 주문이 없습니다.','No queued simulated orders.'], noHistory:['합성 주문 내역이 없습니다.','No simulated order history.'],
  entry:['평균 진입가','Average entry'], pnl:['미실현 손익','Unrealized P&L'], collateral:['격리 증거금','Isolated margin'],
  price:['가격','Price'], time:['시간','Time'], status:['상태','Status'], cancel:['합성 주문 취소','Cancel simulated order'],
  closePosition:['합성 포지션 종료','Close simulated position'], confirmClose:['합성 전량 종료','Close entire simulated position'],
  realized:['실현 손익','Realized P&L'], closed:['합성 종료','Simulated close'],
  filled:['합성 체결','Simulated fill'], queued:['합성 대기','Simulated queued'], canceled:['합성 취소','Simulated canceled'],
  invalidQuantity:['수량을 시장의 최소 단위에 맞게 입력하세요.','Enter a positive quantity aligned to the market step.'],
  invalidPrice:['지정가를 시장 호가 단위에 맞게 입력하세요.','Enter a positive limit price aligned to the market tick.'],
  invalidOrder:['주문 값 또는 사용 가능 증거금을 확인하세요.','Check the order values and available margin.'],
  insufficient:['사용 가능한 합성 증거금이 부족합니다.','Insufficient simulated margin.']
};

const $ = id => document.getElementById(id);
const i18n = window.LQCI18N;
const t = key => copy[key][i18n.getLocale() === 'ko' ? 0 : 1];
const markets = listActiveFuturesMarkets();
const account = createDemoMarginAccount(getAccount(currentAccount()).margin);
const book = createDemoPositionBook();
const pending = new Map();
const history = [];
const chart = $('chart');
const search = $('marketSearch');
const picker = $('marketPicker');
const review = $('orderReview');
const closeReview = $('closeReview');
let closing;
const steps = {'1m':1,'5m':5,'15m':15,'1h':60};
const seedTime = Date.UTC(2026,11,11,10);
let market = markets[0], interval = '5m', side = 'LONG', reviewed, notice;
const mark = symbol => demoMarketData.getMarkPrice(symbol);
const money = value => fmt(value || 0) + ' USDT';
const fmt = value => i18n.number(value,{maximumFractionDigits:8});

function node(tag, text) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
}

function svg(tag, attrs, text) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key,value] of Object.entries(attrs)) element.setAttribute(key,value);
  if (text !== undefined) element.textContent = text;
  return element;
}

function chartBars() {
  const minute = 60_000, count = 40*steps['1h'];
  const basePrice = i => 0.95+i*0.000019+0.018*Math.sin(i/280)+0.008*Math.sin(i/49)+0.003*Math.sin(i/3.1);
  const scale = mark(market.symbol)/basePrice(count-1);
  const first = count-40*steps[interval];
  const trades = [];
  for(let i=first;i<count;i++){
    const start = seedTime+(i-count)*minute;
    const open = basePrice(Math.max(0,i-1)), close = basePrice(i);
    const prices = [open,Math.max(open,close)*1.002,Math.min(open,close)*0.998,close];
    for(const [j,price] of prices.entries()) trades.push({time:start+j*10_000,price:price*scale,amount:16+(i*17+j*9)%66});
  }
  return LQCSpotMarketData.aggregateTrades(trades,interval);
}

function drawChart() {
  const bars = chartBars();
  const width = Math.max(260,Math.round(chart.clientWidth));
  const plot = width-72, height = 232, volumeBase = 298;
  const high = Math.max(...bars.map(bar=>bar.high)), low = Math.min(...bars.map(bar=>bar.low));
  const maxVolume = Math.max(...bars.map(bar=>bar.volume));
  const y = value => 10+(high-value)/(high-low)*height;
  const spacing = plot/bars.length;
  chart.setAttribute('viewBox',`0 0 ${width} 330`);
  const elements = [];
  for (let i=0;i<=4;i++) {
    const value = high-(high-low)*i/4;
    elements.push(svg('line',{x1:0,x2:plot,y1:y(value),y2:y(value),class:'grid-line'}));
    elements.push(svg('text',{x:plot+6,y:y(value)+4},i18n.number(value,{maximumSignificantDigits:market.base==='LQC'?5:6})));
  }
  for (const [i,bar] of bars.entries()) {
    const x = (i+.5)*spacing, type = bar.close>=bar.open?'candle-up':'candle-down';
    const half = Math.max(1,spacing*.27), vol = bar.volume/maxVolume*40;
    elements.push(svg('line',{x1:x,x2:x,y1:y(bar.high),y2:y(bar.low),class:type}));
    elements.push(svg('rect',{x:x-half,y:Math.min(y(bar.open),y(bar.close)),width:half*2,height:Math.max(1,Math.abs(y(bar.open)-y(bar.close))),class:type}));
    elements.push(svg('rect',{x:x-half,y:volumeBase-vol,width:half*2,height:vol,class:type+' candle-volume'}));
  }
  for (const index of [0,12,24,36]) {
    elements.push(svg('text',{x:index*spacing,y:320},i18n.date(bars[index].time,{hour:'2-digit',minute:'2-digit',timeZone:'UTC',hourCycle:'h23'})));
  }
  chart.replaceChildren(...elements);
  const delta = (bars.at(-1).close-bars[0].open)/bars[0].open;
  $('change').textContent = i18n.number(delta,{style:'percent',maximumFractionDigits:2,signDisplay:'exceptZero'});
  $('chartSummary').textContent = `${interval} · UTC · OHLCV`;
}

function renderMarkets() {
  const query = normalizeFuturesSymbol(search.value);
  const matching = markets.filter(row=>row.symbol.includes(query));
  $('markets').replaceChildren(...matching.map(row=>{
    const button = node('button');
    button.type = 'button';
    button.dataset.symbol = row.symbol;
    button.setAttribute('aria-pressed',String(row===market));
    button.append(node('strong',row.base+' / '+row.quote),node('span',fmt(mark(row.symbol))));
    button.onclick = () => { selectMarket(row); picker.close(); };
    return button;
  }));
  if (!matching.length) $('markets').append(node('p',t('noMarkets')));
}

function fields(container, pairs) {
  container.replaceChildren(...pairs.map(([key,value])=>{
    const item = node('div'), term = node('dt',t(key)), detail = node('dd',value);
    detail.dir = 'auto';
    item.append(term,detail);
    return item;
  }));
}

function selectMarket(next) {
  market = next;
  $('marketName').textContent = market.base+' / '+market.quote;
  $('mark').textContent = fmt(mark(market.symbol));
  $('marketMax').textContent = market.maxLeverage+'×';
  $('quantityUnit').textContent = market.base;
  $('quantity').min = $('quantity').step = String(market.stepSize);
  $('quantity').value = market.stepSize < 1 ? String(market.stepSize*100) : '100';
  const price = Number((Math.round(mark(market.symbol)/market.tickSize)*market.tickSize).toFixed(8));
  $('price').min = $('price').step = String(market.tickSize);
  $('price').value = String(price);
  $('leverage').max = String(market.maxLeverage);
  $('leverage').value = String(Math.min(Number($('leverage').value),market.maxLeverage));
  updateOrder();
  drawChart();
}

function getOrder() {
  return buildDemoOrder({symbol:market.symbol,side,type:$('orderType').value,
    markPrice:mark(market.symbol),price:$('price').value,quantity:$('quantity').value,leverage:$('leverage').value});
}

function displayNotice(key) {
  notice = key;
  $('notice').textContent = key ? t(key) : '';
}

function orderError(error) {
  if (/QUANTITY/.test(error.message)) return 'invalidQuantity';
  if (/PRICE|TICK/.test(error.message)) return 'invalidPrice';
  return 'invalidOrder';
}

function updateOrder() {
  $('priceRow').hidden = $('orderType').value !== 'LIMIT';
  $('leverageValue').textContent = $('leverage').value+'×';
  $('balance').textContent = money(account.available());
  try {
    const order = getOrder();
    $('notional').textContent = money(order.notional);
    $('margin').textContent = money(order.initialMargin);
  } catch {
    $('notional').textContent = $('margin').textContent = '—';
  }
  displayNotice();
}

function renderReview() {
  fields($('reviewFacts'),[
    ['markets',reviewed.symbol],['direction',reviewed.side],['orderType',t(reviewed.type==='LIMIT'?'limitOrder':'marketOrder')],
    ['quantity',fmt(reviewed.quantity)],['price',money(reviewed.referencePrice)],['leverage',reviewed.leverage+'×'],
    ['notional',money(reviewed.notional)],['initialMargin',money(reviewed.initialMargin)],['marginMode',t('isolated')]
  ]);
}

function renderRows(id, rows, empty, makeRow) {
  const target = $(id);
  target.replaceChildren(...rows.map(makeRow));
  if (!rows.length) target.append(node('p',t(empty)));
}

function record(order, status, pnl = null) {
  history.unshift({order,status,time:Date.now(),pnl});
  history.splice(50);
}

function renderActivity() {
  publish('futures',futuresEntries(account.snapshot()));
  renderRows('positions',book.list(),'noPositions',position=>{
    const marked = markDemoPosition(position,mark(position.symbol));
    const row = node('div'), details = node('dl'), button = node('button',t('closePosition'));
    row.className = 'activity-row pending-row';
    details.className = 'activity-row';
    button.type = 'button';
    button.onclick = () => {
      closing = marked;
      renderCloseReview();
      closeReview.showModal();
    };
    fields(details,[['markets',marked.symbol],['direction',marked.side+' · '+marked.leverage+'×'],['quantity',fmt(marked.quantity)],
      ['entry',money(marked.entryPrice)],['mark',money(marked.markPrice)],['collateral',money(marked.collateral)],['pnl',money(marked.unrealizedPnl)]]);
    row.append(details,button);
    return row;
  });
  renderRows('orders',[...pending.values()],'noOrders',order=>{
    const row = node('div'), details = node('dl'), button = node('button',t('cancel'));
    row.className = 'activity-row';
    row.classList.add('pending-row');
    details.className = 'activity-row';
    fields(details,[['markets',order.symbol],['direction',order.side],['quantity',fmt(order.quantity)],
      ['price',money(order.price)],['initialMargin',money(order.initialMargin)]]);
    button.type = 'button';
    button.onclick = () => {
      account.release(order.initialMargin,0,'ISOLATED');
      pending.delete(order.id);
      record(order,'canceled');
      updateOrder();
      renderActivity();
      const next = $('orders').querySelector('button') ?? document.querySelector('[data-tab="orders"]');
      next.focus();
    };
    row.append(details,button);
    return row;
  });
  renderRows('history',history,'noHistory',({order,status,time,pnl})=>{
    const row = node('dl');
    row.className = 'activity-row';
    fields(row,[['time',i18n.date(time,{hour:'2-digit',minute:'2-digit',second:'2-digit'})],['markets',order.symbol],
      ['direction',order.side],['quantity',fmt(order.quantity)],['price',money(order.referencePrice)],['status',t(status)],['realized',pnl===null?'—':money(pnl)]]);
    return row;
  });
}

function renderCloseReview() {
  fields($('closeFacts'),[
    ['markets',closing.symbol],['direction',closing.side],['quantity',fmt(closing.quantity)],
    ['mark',money(closing.markPrice)],['collateral',money(closing.collateral)],['realized',money(closing.unrealizedPnl)]
  ]);
}

function applyLocale() {
  i18n.apply();
  const fallback = i18n.isPreview();
  for (const element of document.querySelectorAll('[data-copy]')) {
    element.textContent = t(element.dataset.copy);
    if (fallback) element.lang = 'en';
    else element.removeAttribute('lang');
  }
  for (const element of document.querySelectorAll('[data-copy-aria]')) element.setAttribute('aria-label',t(element.dataset.copyAria));
  renderMarkets();
  $('mark').textContent = fmt(mark(market.symbol));
  const previousNotice = notice;
  updateOrder();
  displayNotice(previousNotice);
  renderActivity();
  drawChart();
  if (review.open && reviewed) renderReview();
  if (closeReview.open && closing) renderCloseReview();
}

$('showMarkets').onclick = () => {
  search.value = '';
  renderMarkets();
  picker.showModal();
  search.focus();
};
search.oninput = renderMarkets;
for (const button of document.querySelectorAll('[data-dismiss]')) button.onclick = () => button.closest('dialog').close();
for (const button of document.querySelectorAll('[data-interval]')) button.onclick = () => {
  interval = button.dataset.interval;
  for (const option of document.querySelectorAll('[data-interval]')) option.setAttribute('aria-pressed',String(option===button));
  drawChart();
};
for (const button of document.querySelectorAll('[data-side]')) button.onclick = () => {
  side = button.dataset.side;
  for (const option of document.querySelectorAll('[data-side]')) option.setAttribute('aria-pressed',String(option===button));
  updateOrder();
};
for (const button of document.querySelectorAll('[data-tab]')) button.onclick = () => {
  for (const tab of document.querySelectorAll('[data-tab]')) {
    tab.setAttribute('aria-pressed',String(tab===button));
    $(tab.dataset.tab).hidden = tab!==button;
  }
};

$('orderForm').oninput = updateOrder;
$('orderForm').onsubmit = event => {
  event.preventDefault();
  try {
    reviewed = getOrder();
    if (reviewed.initialMargin>account.available()) return displayNotice('insufficient');
    renderReview();
    review.showModal();
  } catch (error) { displayNotice(orderError(error)); }
};
review.onclose = () => { if (!review.open) reviewed = undefined; };
$('confirm').onclick = () => {
  if (!reviewed) return;
  const order = reviewed;
  reviewed = undefined;
  if (order.initialMargin > account.available()) {
    review.close();
    displayNotice('insufficient');
    return;
  }
  account.reserve(order.initialMargin,'ISOLATED');
  try {
    if (order.type === 'LIMIT') {
      pending.set(order.id,order);
      record(order,'queued');
    } else {
      book.add({symbol:order.symbol,side:order.side,quantity:order.quantity,entryPrice:order.referencePrice,
        leverage:order.leverage,collateral:order.initialMargin,marginMode:'ISOLATED'});
      record(order,'filled');
    }
  } catch {
    account.release(order.initialMargin,0,'ISOLATED');
    review.close();
    displayNotice('invalidOrder');
    return;
  }
  review.close();
  updateOrder();
  renderActivity();
  displayNotice(order.type === 'LIMIT' ? 'queued' : 'filled');
};

closeReview.onclose = () => { if (!closeReview.open) closing = undefined; };
$('confirmClose').onclick = () => {
  if (!closing) return;
  const {symbol,side,marginMode,collateral,quantity,markPrice,unrealizedPnl} = closing;
  closing = undefined;
  try {
    account.release(collateral,unrealizedPnl,marginMode);
  } catch {
    closeReview.close();
    displayNotice('invalidOrder');
    return;
  }
  book.remove({symbol,side,marginMode});
  record({symbol,side,quantity,referencePrice:markPrice},'closed',unrealizedPnl);
  closeReview.close();
  updateOrder();
  renderActivity();
  displayNotice('closed');
  document.querySelector('[data-tab="positions"]').focus();
};

i18n.bindSelect($('languageSelect'));
window.addEventListener('lqc:localechange',applyLocale);
selectMarket(market);
applyLocale();
new ResizeObserver(drawChart).observe(chart);
