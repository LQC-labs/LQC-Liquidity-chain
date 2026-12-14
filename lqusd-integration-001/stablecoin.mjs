import evidence from './evidence.mjs';

const copy={
  title:['LQUSD 통합 조회','LQUSD overview'],
  policy:['적격 준비자산으로 상환 의무를 1:1 뒷받침하는 설계입니다.','The design targets 1:1 backing of redemption obligations with eligible reserves.'],
  blocked:['실제 발행·상환 보류','Live issuance and redemption on hold'],
  actual:['실제 검증 상태','Live verification status'],
  actualPrice:['시장 가격 근거','Market price evidence'],
  reserveValuation:['준비자산 평가 근거','Reserve asset valuation evidence'],
  actualReserve:['실제 준비금 증명','Live reserve evidence'],
  actualSupply:['실제 발행량·유통량','Live issuance and circulation'],
  actualRedemption:['실제 상환 상태','Live redemption status'],
  unknown:['미검증','Unverified'],
  synthetic:['합성 회계 표본','Synthetic accounting fixture'],
  reserve:['적격 준비금 표본','Eligible sample reserves'],
  liabilities:['상환 의무 표본','Sample redemption liabilities'],
  unpaid:['소각 후 미지급 표본','Sample burned and unpaid'],
  requested:['신청 단계 표본 (건)','Sample claims requested'],
  issued:['발행량 표본','Sample issued'],
  outstanding:['소각 차감 후 공급량','Sample outstanding'],
  circulating:['유통량 표본','Sample circulating'],
  chain:['합성 체인','Synthetic chain'],
  syntheticUnit:['합성 USD 단위','synthetic USD units'],
  holdings:['LQUSD 잔액 · 합성 조회','LQUSD balance · Synthetic view'],
  gross:['보유량','Holdings'],available:['체인별 가용량','Available on chain'],
  subtotal:['통합 조회 소계','Combined viewing subtotal'],
  noFixture:['이 계정에 검증된 합성 잔액 표본이 없습니다.','No verified synthetic balance fixture for this account.'],
  separate:['조회 전용입니다. 체인 간 즉시 사용하거나 다른 Wallet 자산과 합산할 수 없습니다.','View only. Excluded from other Wallet assets and unavailable for cross-chain spending.'],
  separateFixtures:['계정 잔액과 준비금 대사는 서로 다른 합성 표본입니다.','Account balances and reserve reconciliation use separate synthetic fixtures.'],
  details:['LQUSD 상세 보기','View LQUSD details'],
  links:['제품별 연동 검토','Service integration review'],
  spot:['거래 기준자산 후보. 가격·경로·체결과 지급 증거를 대조합니다.','Candidate quote asset. Reconcile price, route, fill and payment evidence.'],
  futures:['격리 증거금·손익·정산 후보. 기존 위험 한도와 마크 가격 검증을 유지합니다.','Candidate isolated margin and settlement asset. Existing risk limits and mark validation apply.'],
  lending:['예치·대출·상환 자산 후보. 담보·부채의 보수적 가격과 LTV를 유지합니다.','Candidate supply, borrow and repay asset. Maintain conservative collateral and debt pricing and LTV.'],
  intent:['요청 자산과 기대 수령량 후보. 계정·경로·최소 수령량·만료를 결속합니다.','Candidate pay and receive asset. Bind account, route, minimum receipt and expiry.'],
  solver:['정산 자산 후보. 요청·Solver·단일 영수증과 잔액 델타를 대조합니다.','Candidate settlement asset. Reconcile request, solver, unique receipt and balance deltas.'],
  oracle:['독립 오라클의 120초 원천 유효성과 위험관리 기준을 유지합니다. 준비금 증명과 가격 관측은 별도입니다.','The independent oracle’s 120-second source validity and risk rules remain in place. Reserve proof and price observations are separate.'],
  evidence:['합성 정산 표본 검증 · 운영 보류','Synthetic settlement verified · Operations on hold'],
  sharedEvidence:['Intent–Solver 공통 정산 표본 · 운영 보류','Shared Intent–Solver settlement fixture · Operations on hold']
};

const $=id=>document.getElementById(id);
function node(tag,text,className){
  const value=document.createElement(tag);
  if(text!==undefined)value.textContent=text;
  if(className)value.className=className;
  return value;
}
function list(rows){
  const values=node('dl',undefined,'estimate');
  for(const [key,label,value] of rows){
    const row=node('div'),detail=node('dd',value);
    row.dataset.fact=key;
    detail.dir='auto';
    row.append(node('dt',label),detail);
    values.append(row);
  }
  return values;
}
function panel(title){
  const section=node('section',undefined,'futures-panel');
  section.append(node('h2',title));
  return section;
}

export function renderStablecoin(account,i18n){
  if(evidence.source!=='SYNTHETIC')throw new Error('Only synthetic evidence may enter this view');
  const t=key=>copy[key][i18n.getLocale()==='ko'?0:1];
  const format=(atoms,decimals,unit='LQUSD')=>i18n.amount(BigInt(atoms),decimals,unit);
  const wallet=evidence.wallet.account===account?evidence.wallet:null;

  for(const host of [$('walletStablecoin'),$('portfolioStablecoin')]){
    const summary=node('section',undefined,'lqusd-summary');
    const heading=node('div',undefined,'market-heading');
    const link=node('a',t('details'));
    link.href='#lqusd';
    heading.append(node('h3',t('holdings')),link);
    summary.append(heading,list([['subtotal',t('subtotal'),wallet?format(wallet.subtotal,wallet.decimals):t('noFixture')]]));
    summary.append(node('p',t('separate'),'muted'));
    host.replaceChildren(summary);
  }

  const intro=panel(t('title'));
  intro.classList.add('lqusd-intro');
  intro.append(node('p',t('policy'),'muted'),node('p',t('separateFixtures'),'muted'));
  const grid=node('div',undefined,'lqusd-grid');

  const actual=panel(t('actual'));
  const badge=node('p',t('blocked'),'lqusd-blocked');
  badge.dataset.status='blocked';
  actual.append(badge,list(['actualPrice','reserveValuation','actualReserve','actualSupply','actualRedemption'].map(key=>[key,t(key),t('unknown')])));

  const accounting=panel(t('synthetic')), backing=evidence.backing;
  accounting.append(list([
    ['syntheticReserve',t('reserve'),format(backing.reserve,backing.decimals,t('syntheticUnit'))],
    ['syntheticLiability',t('liabilities'),format(backing.liability,backing.decimals)],
    ['syntheticUnpaid',t('unpaid'),format(backing.unpaid,backing.decimals)],
    ['syntheticRequested',t('requested'),i18n.number(backing.requested)]
  ]));
  for(const row of backing.supplies){
    accounting.append(node('h3',t('chain')+' '+row.chainId),list(
      ['issued','outstanding','circulating'].map(key=>[key,t(key),format(row[key],row.decimals)])));
  }

  const balances=panel(t('holdings'));
  if(wallet){
    balances.append(list([['combined',t('subtotal'),format(wallet.subtotal,wallet.decimals)]]));
    for(const row of wallet.chains){
      balances.append(node('h3',t('chain')+' '+row.chain),list(
        ['gross','available'].map(key=>[key,t(key),format(row[key],row.decimals)])));
    }
  }else balances.append(node('p',t('noFixture'),'muted'));
  balances.append(node('p',t('separate'),'muted'));

  const services=panel(t('links'));
  const serviceRows=node('div',undefined,'lqusd-table');
  for(const [key,label,fixture] of [
    ['spot','Spot DEX','SPOT'],['futures','Futures','FUTURES'],['lending','Lending','LENDING'],
    ['intent','Intent','INTENT'],['solver','Solver','INTENT']
  ]){
    const item=node('div',undefined,'lqusd-service');
    item.dataset.serviceReview=key;
    item.append(node('strong',label),node('p',t(key)));
    if(evidence.settlementServices[fixture])item.append(node('p',t(fixture==='INTENT'?'sharedEvidence':'evidence')));
    serviceRows.append(item);
  }
  services.append(serviceRows,node('p',t('oracle'),'muted'));
  grid.append(actual,accounting,balances,services);
  $('lqusd').replaceChildren(intro,grid);
}
