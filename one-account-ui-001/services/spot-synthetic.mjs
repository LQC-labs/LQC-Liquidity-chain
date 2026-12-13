import { currentAccount, getAccount } from '../account-model.mjs';
import { parseAmount } from '../../intent-solver-integration-001/intent-model.mjs';
import { reviewSpotRoutes } from '../../lqc-flow-production-readiness-003/route-review.mjs';

const $ = (id) => document.getElementById(id);
const i18n = window.LQCI18N;
const t = (key) => i18n.t(key);
const sdk = window.LQCRouterSDK;
const router = window.LQCSpotSmartRoute;
const adapters = router.createFixtures();
const chart = window.LQCSpotChart.mount(window.LQCSpotMarketFixture.createFixtureAdapter(), i18n);
const balances = getAccount(currentAccount()).spot;
const unit = 10n ** 18n;
const label = (asset) => asset === 'WBNB' ? asset : 't' + asset;
const quantity = (value, asset) => value == null ? '—' : i18n.amount(value, 18, label(asset));
const balance = (asset) => (balances[asset] ?? 0n) * unit;
const pairs = [['BNB', 'LQC'], ['WBNB', 'LQC'], ['LQC', 'BNB'], ['LQC', 'WBNB']];
const market = $('marketDialog'), tokens = $('tokenDialog'), review = $('tradeReviewDialog');
let from = 'BNB', to = 'LQC', interval = '1m', mode = 'buy', quote;

function basis() {
  const amount = parseAmount($('amountIn').value.trim());
  const slippage = Number($('slippageInput').value);
  if (amount === null || amount > balance(from) || slippage < 0.1 || slippage > 5 ||
      !Number.isFinite(slippage)) return null;
  const path = router.compare(adapters, {
    pair: from + ':' + to, amountIn: amount,
    maxGasNative: balance('BNB') - (from === 'BNB' ? amount : 0n),
  });
  if (!path?.chosen) return null;
  const costs = reviewSpotRoutes(path, slippage, sdk);
  const route = path.chosen;
  return { amount, slippage, route, cost: costs.routes.find(({ id }) => id === route.kind) };
}

const providers = (route) => route?.legs.map((leg) => leg.providerName).join(' + ') ?? '—';
function render() {
  if (review.open) review.close();
  quote = basis();
  const route = quote?.route;
  const routeKey = route?.kind === 'split' ? 'syntheticSplit' : 'syntheticSingle';
  const path = label(from) + ' → ' + label(to);
  for (const [side, asset] of [['In',from], ['Out',to]]) {
    $('token'+side+'Icon').textContent = label(asset);
    $('token'+side+'Label').textContent = label(asset);
    $('balance'+side).textContent = quantity(balance(asset),asset);
  }
  $('selectedPairName').textContent = label(from) + ' / ' + label(to);
  $('orderTitle').textContent = t(mode === 'swap' ? 'spotSwap' : mode === 'buy' ? 'buyLqc' : 'sellLqc');
  for (const [name,id] of [['buy','buyAction'],['sell','sellAction'],['swap','panelSwap']]) {
    $(id).setAttribute('aria-pressed',String(mode===name));
    $(id).classList.toggle('active',mode===name);
  }
  for (const button of document.querySelectorAll('[data-spot-mode]'))
    button.setAttribute('aria-pressed',String(button.dataset.spotMode===mode));
  $('amountOut').textContent = quantity(route?.receive,to);
  $('minimumReceived').textContent = quantity(quote ? sdk.minimumAmountOut(route.receive,quote.slippage) : null,to);
  $('tradeFee').textContent = quantity(route?.feeOut,to);
  $('estimatedGas').textContent = quantity(route?.gasNative,'BNB');
  $('selectedPath').textContent = path;
  $('selectedDex').textContent = providers(route);
  $('bestRouteHint').textContent = t(route ? routeKey : 'syntheticRouteWaiting');
  $('splitRatio').textContent = route ? t(routeKey) : '—';
  $('alternativeRoute').textContent = '—';
  $('routeStrategy').textContent = t('practiceTradeSource');
  $('proofStatus').textContent = '—';
  $('syntheticRouteDetails').hidden = !route;
  $('routeExpected').textContent = quantity(route?.receive,to);
  $('routeFeeIncluded').textContent = quantity(route?.feeOut,to);
  $('routeGasOutput').textContent = quantity(quote?.cost?.cost,to);
  $('routeNet').textContent = quantity(quote?.cost?.netAmountOut,to);
  $('statusText').textContent = t(quote ? 'practiceQuoteReady' :
    $('amountIn').value.trim() ? 'practiceQuoteUnavailable' : 'practiceAmountPrompt');
  $('reviewTrade').disabled = !quote;
  chart.select(from+':'+to,interval,label(from),label(to));
}

function select(nextFrom,nextTo,nextMode='swap') {
  [from,to,mode] = [nextFrom,nextTo,nextMode];
  render();
}
function showOrder() {
  $('orderPanel').hidden = false;
  $('orderPanel').scrollIntoView({block:'start'});
}
for (const [name, ids] of [['buy',['buyAction']], ['sell',['sellAction']], ['swap',['quickTrade','panelSwap']]]) {
  const choose = () => {
    if (name === 'buy') select('BNB','LQC',name);
    else if (name === 'sell') select('LQC','BNB',name);
    else select(from,to,name);
    showOrder();
  };
  for (const id of ids) $(id).onclick = choose;
  const button = document.querySelector('[data-spot-mode="'+name+'"]');
  if (button) button.onclick = choose;
}
$('openTrade').onclick = () => { $('orderPanel').hidden = false; };
$('closeOrder').onclick = () => { $('orderPanel').hidden = true; };
$('flipButton').onclick = () => select(to,from);
$('amountIn').oninput = $('slippageInput').oninput = render;
$('settingsButton').onclick = () => {
  const panel = $('settingsPanel');
  panel.hidden = !panel.hidden;
  $('settingsButton').setAttribute('aria-expanded',String(!panel.hidden));
};
for (const button of document.querySelectorAll('.slippage-option')) button.onclick = () => {
  $('slippageInput').value = button.dataset.value;
  for (const item of document.querySelectorAll('.slippage-option')) item.classList.toggle('active',item===button);
  render();
};
for (const button of document.querySelectorAll('[data-size-percent]')) {
  button.disabled = false;
  button.onclick = () => {
    const reserve = from === 'BNB' ? 660_000_000_000_000n : 0n;
    const available = balance(from) > reserve ? balance(from)-reserve : 0n;
    const atoms = available * BigInt(button.dataset.sizePercent) / 100n;
    $('amountIn').value = String(atoms/unit) + '.' + String(atoms%unit).padStart(18,'0');
    render();
  };
}
for (const button of document.querySelectorAll('[data-chart-interval]')) button.onclick = () => {
  interval = button.dataset.chartInterval;
  for (const item of document.querySelectorAll('[data-chart-interval]'))
    item.setAttribute('aria-pressed',String(item===button));
  render();
};
function options(dialog, input, list, clear, choices) {
  const paint = () => {
    const query = $(input).value.trim().toUpperCase();
    $(clear).hidden = !query;
    $(list).replaceChildren(...choices.filter(({ name }) => name.toUpperCase().includes(query)).map(({ name, action }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'token-option';
      button.textContent = name;
      button.onclick = () => { dialog.close(); action(); };
      return button;
    }));
  };
  $(input).value = '';
  $(input).oninput = paint;
  $(clear).onclick = () => { $(input).value = ''; paint(); };
  paint();
  dialog.showModal();
  $(input).focus();
}
const openMarkets = () => options(market,'pairSearch','pairResults','clearPairSearch',pairs.map(([a,b]) =>
  ({ name: label(a)+' / '+label(b), action: () => select(a,b) })));
$('openMarkets').onclick = $('openPairPicker').onclick = openMarkets;
for (const side of ['In','Out']) $('token'+side+'Button').onclick = () =>
  options(tokens,'tokenSearch','tokenList','clearTokenSearch',
    pairs.filter(([a,b]) => side === 'In' ? b===to : a===from).map(([a,b]) =>
      ({ name: label(side==='In'?a:b), action: () => select(a,b) })));
$('reviewTrade').onclick = () => {
  if (!quote) return;
  $('reviewTradeState').textContent = t('practiceCannotExecute');
  $('reviewPay').textContent = quantity(quote.amount,from);
  $('reviewReceive').textContent = quantity(quote.route.receive,to);
  $('reviewMinimum').textContent = $('minimumReceived').textContent;
  $('reviewFee').textContent = $('tradeFee').textContent;
  $('reviewGas').textContent = $('estimatedGas').textContent;
  $('reviewSlippage').textContent = i18n.number(quote.slippage/100,{style:'percent'});
  $('reviewRoute').textContent = providers(quote.route);
  review.showModal();
};
i18n.bindSelect($('languageSelect'));
window.addEventListener('lqc:localechange',render);
i18n.apply();
render();
