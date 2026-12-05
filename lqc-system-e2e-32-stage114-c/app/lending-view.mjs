export const lendingCopy = {
  testnetScope:["이 화면은 기존 테스트넷 시장용입니다. 운영 시장과 신규 배포는 승인 대기 상태입니다.","This view uses an existing testnet market. Production markets and new deployments remain blocked."],
  loading:["테스트넷 구성 조회 중","Loading testnet configuration"],
  marketPosition:["시장과 내 포지션","Market and my position"], supplied:["예치 청구액","Supply claim"],
  liquidity:["시장 가용 유동성","Available market liquidity"], collateral:["예치 담보","Posted collateral"],
  outstanding:["대출 잔액","Outstanding debt"], borrowable:["차입 가능액","Available to borrow"],
  borrowApr:["차입 APR · 조회값","Borrow APR · observed"], supplyApr:["공급 APR · 조회값","Supply APR · observed"],
  earnEstimate:["7일 단순 예상 공급 이자","Simple estimated supply interest · 7 days"],
  transactions:["거래","Transactions"], action:["작업","Action"], approveDebt:["대출 토큰 승인","Approve debt token"],
  supply:["유동성 예치","Supply liquidity"], withdraw:["부분 회수","Withdraw partially"],withdrawAll:["전액 회수","Withdraw all"],
  approveCollateral:["담보 토큰 승인","Approve collateral token"],deposit:["담보 추가","Add collateral"],release:["담보 회수","Release collateral"],
  borrow:["차입","Borrow"],repay:["부분 상환","Repay partially"],repayAll:["전액 상환","Repay in full"],
  amount:["수량 또는 전액 상환 한도","Amount or full repayment cap"],ledger:["검증된 누적 장부","Verified cumulative ledger"],
  scanLedger:["다음 장부 구간 확인","Check next ledger range"],recoveryHash:["복구용 거래 해시","Recovery transaction hash"],
  unknown:["미확보","Unavailable"],oracleUnavailable:["Oracle 미확보","Oracle unavailable"],
  noDebt:["부채 없음","No debt"], noCollateral:["담보 없음","No collateral"],
  connectTestnet:["기존 BSC97 테스트넷 구성 확인 · 지갑을 연결해 조회하세요.","Existing BSC97 testnet configuration found · connect a wallet to read it."],
  noWallet:["기존 BSC97 테스트넷 구성 확인 · 호환 지갑 필요","Existing BSC97 testnet configuration found · compatible wallet required"],
  configUnavailable:["테스트넷 구성 미확보","Testnet configuration unavailable"],
  configBlocked:["테스트넷 구성 차단","Testnet configuration blocked"],
  readTestnet:["BSC97 테스트넷 조회 완료","BSC97 testnet read complete"],
  readOracleMissing:["BSC97 테스트넷 조회 · Oracle 미확보. 신규 차입 및 부채가 있는 담보 회수 제한.","BSC97 testnet read · Oracle unavailable. New borrowing and collateral release with debt are restricted."],
  walletRejected:["지갑에서 요청을 거부했습니다.","Wallet request rejected."],
  requestError:["조회 또는 거래 검토에 실패했습니다.","Read or transaction review failed."],
  refreshWallet:["지갑·네트워크 상태가 변경됐습니다. 다시 조회하세요.","Wallet or network changed. Refresh to read again."],
};

export function isLendingActionDisabled(state, action) {
  return !state || (!state.risk && (action==="borrow" || (action==="release" && state.debt!==0n)));
}

export function lendingMetrics(state, t, fmt) {
  const unknown=t("unknown");
  const ids=["supplied","liquidity","collateral","outstanding","borrowable","ltv","health","borrowApr","supplyApr","estimate"];
  if(!state) return Object.fromEntries(ids.map(id=>[id,unknown]));
  const {market,risk}=state;
  const debt=value=>value==null?unknown:fmt(value,market.debtDecimals);
  const rate=value=>value==null?unknown:fmt(value*31536000n*10000n/10n**27n,2)+"%";
  return {
    supplied:debt(state.claim),liquidity:debt(state.cash),
    collateral:state.collateral==null?unknown:fmt(state.collateral,market.collateralDecimals),
    outstanding:debt(state.debt),
    borrowable:risk?debt(state.borrowable):t("oracleUnavailable"),
    ltv:!risk?t("oracleUnavailable"):risk.collateralValue>0n?fmt(risk.debtValue*10000n/risk.collateralValue,2)+"%":t("noCollateral"),
    health:state.debt===0n?t("noDebt"):risk?.healthFactor!=null?fmt(risk.healthFactor,18):t("oracleUnavailable"),
    borrowApr:rate(state.borrowRate),supplyApr:rate(state.supplyRate),
    estimate:state.claim==null||state.supplyRate==null?unknown:debt(state.claim*state.supplyRate*604800n/10n**27n)
  };
}
