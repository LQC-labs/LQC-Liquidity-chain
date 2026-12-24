(function () {
  'use strict';

  const dictionaries = Object.freeze({
    ko: Object.freeze({
      recoveryConfirmed: '관측된 영수증과 장부 기록이 일치합니다',
      recoveryFailed: '관측된 영수증에 실행 실패가 기록되어 있습니다',
      recoveryCancelled: '같은 nonce의 취소 거래 증거가 일치합니다',
      recoveryReplaced: '같은 nonce의 다른 거래 증거가 일치합니다',
      recoveryReplacementFailed: '관측된 대체 거래 영수증에 실행 실패가 기록되어 있습니다',
      recoveryPending: '거래 상태를 판단할 증거가 아직 부족합니다',
      recoverySubmissionUnknown: '제출 여부 미확인. 중복 제출을 차단합니다',
      recoverySearching: '일부 블록을 확인했습니다. 다음 구간을 확인할 수 있습니다',
      recoverySearchLimit: '검색 범위에서 일치하는 거래를 확인하지 못했습니다',
      recoveryInputMissing: '이전 기록에 거래 검색에 필요한 발신 정보가 없습니다',
      recoveryAnchorMissing: '이전 기록에 대체 거래 검색의 기준 블록이 없습니다',
      recoveryUnknownStatus: '복구 상태를 확인할 수 없습니다. 새 거래를 차단합니다',
      recoveryCheckAgain: '거래 상태 다시 확인',
      recoveryFinalityUnverified: '독립적인 체인 최종성 미검증',
      tradeDetails: "거래 상세 · 최적의 경로 선택",
      localPractice: "로컬 연습",
      chartIndicators: "차트 지표",
      preflightTitle: "Best Execution 후보 사전검증",
      preflightBadge: "BSC TESTNET · 읽기 전용",
      preflightAbout: "10 tLQC에 대해 공식 PancakeSwap V3 Quoter와 LQC Flow의 실행 가능 견적을 비교합니다.",
      preflightBefore: "확인 전",
      preflightMinimum: "최소 수령",
      preflightBlock: "조회 블록",
      preflightVerify: "1. 두 경로 읽기 전용 사전검증",
      preflightInitial: "토큰 승인·스왑·가스비가 발생하지 않습니다.",
      preflightChecking: "견적 및 사전검증 조건 확인 중입니다.",
      preflightDone: "조회 블록 기준 사전검증이 완료됐습니다. 이 견적은 해당 시점의 기록입니다.",
      preflightNoWallet: "TokenPocket DApp 브라우저에서 여세요.",
      preflightChain: "BSC Testnet(chain 97)이 아닙니다.",
      preflightSigner: "Signer 1 지갑으로 연결하세요.",
      preflightRouteCount: "Registry 경로 수가 2개가 아닙니다.",
      preflightRouteOrder: "Registry 경로 순서가 검토값과 다릅니다.",
      preflightAdapter: "등록된 실행 Adapter 상태가 다릅니다.",
      preflightPaused: "Router 실행이 일시중지 상태입니다.",
      preflightLimit: "남은 일일 한도가 10 tLQC보다 적습니다.",
      preflightNoBest: "고유한 양수 최적 후보를 결정하지 못했습니다.",
      preflightChainChanged: "네트워크가 변경되었습니다. BSC Testnet에서 다시 확인하세요.",
      backHome: '홈으로 돌아가기', connectWallet: '지갑 연결', favorite: '즐겨찾기', more: '더보기',
      marketChart: 'tLQC 테스트넷 시장 차트', price: '시장 가격', marketDataUnavailable: '시장 데이터를 확인할 수 없습니다.', quoteMissing: '견적 미확보', quoteExpiredDisplay: '견적이 만료됐습니다. 최신 견적을 다시 받아 주세요.', quoteWrongNetwork: '네트워크 불일치 · BSC Testnet으로 전환하세요.', quoteReady: '견적 준비 완료', marketCap: '시가총액', liquidity: '유동성', volume24h: '24시간 거래량', holders: '보유자',
      charts: '차트', info: '정보', data: '데이터', risk: '위험', routes: '경로', marketInfo: '시장 정보', marketSearch: '시장 검색', lpFee: 'LP 수수료', route: '경로', optimalPath: '최적 경로', chartIntervals: '차트 시간 단위', moreIntervals: '더보기⌄', chartType: '차트 유형', tradeSettings: '거래 설정',
      accountInfo: '계정 정보', myPositions: '내 포지션', topTraders: '상위 거래자', activities: '활동', lqcBalance: 'tLQC 잔액', unrealizedPnl: '미실현 손익', holdings: '보유 수량', network: '네트워크',
      buyLqc: 'tLQC 매수', sellLqc: 'tLQC 매도', closeOrder: '주문창 닫기', slippageTolerance: '슬리피지 허용 범위', customSlippage: '직접 입력 슬리피지', sendToken: '보내는 토큰', amountToSend: '보낼 수량', balance: '잔액', flipTokens: '토큰 순서 변경', receiveToken: '받는 토큰', estimatedAmount: '예상 수량',
      minimumReceived: '최소 수령량', dexFee: 'DEX 수수료', quoteIncluded: '견적 포함', estimatedGas: '예상 가스비', priceImpact: '가격 영향', selectedDex: '선택된 DEX', splitRatio: '분할 비율', alternativeRoute: '대체 경로', executionReady: '실행 준비', executionStrategy: '실행 전략', proofStatus: 'Best Execution Proof', proofId: 'Proof ID', proofPending: '견적 후 검증', proofVerified: '검증 완료 · {count}개 후보', proofUnavailable: '최소 Router 모드 · Proof 없음', proofFailed: 'Proof 검증 실패 · 거래 차단', comparePending: 'LQC Flow · PancakeSwap 비교 대기', singleRoute100: '단일 경로 100%', showAfterQuote: '견적 후 표시', checkPending: '확인 대기', singleQuoteFirst: '단일 경로 · 견적 우선', deploymentPending: '테스트넷 배포 주소를 연결하면 거래가 활성화됩니다.',
      testnetWarning: '테스트넷 MVP · 실제 자금을 보내지 마세요. 독립 보안감사 전에는 메인넷에서 사용할 수 없습니다.', deploymentState: '배포 대기', buy: '매수', sell: '매도', quickTrade: '빠른 거래', selectToken: '토큰 선택', searchToken: '토큰 이름·티커·주소 검색', verifiedToken: '검증됨', noTokensFound: '등록된 토큰을 찾을 수 없습니다.', close: '닫기', selectWallet: '지갑 선택', walletHelp: '기기에 설치되었거나 앱 내부에서 제공되는 비수탁형 지갑을 선택하세요.', language: '언어', korean: '한국어', english: 'English',
      walletNotFound: '설치된 비수탁형 지갑을 찾지 못했습니다. 지갑 앱 또는 브라우저 확장 프로그램을 확인하세요.', approveConnection: '지갑에서 연결을 승인해 주세요.', switchNetwork: '네트워크 전환', walletDetected: '지갑이 감지되었습니다. BSC 테스트넷으로 전환하면 바로 연결됩니다.', routerReady: '지갑 자동 연결 완료 · Router 2.0 준비됨', contractsPending: '지갑 연결 완료 · 테스트넷 컨트랙트 배포 대기 중', walletDisconnected: '지갑 연결이 해제되었습니다.', browserWallet: '브라우저 지갑', nonCustodialWallet: '비수탁형 지갑', contractsReady: '컨트랙트가 설정되었습니다. 지갑을 연결하세요.',
      singleRoute: '단일 경로', quoteChecking: '견적 확인 중', routeChecking: '경로 확인 중', executionChecking: '실행 조건 확인 중', noExtraRoute: '사용 가능한 추가 경로 없음', fallbackAvailable: '{name} · 자동 재견적 가능', splitStrategy: 'Router 2.0 · 가스 차감 후 원자적 분할', bestSingleStrategy: 'Router 2.0 · 가스 차감 후 단일 최적', oraclePendingStrategy: '가스 오라클 대기 · 안전 단일 경로', highImpact: '주의 · 가격영향 3% 이상', readyGasVerified: '준비 완료 · 가스 검증됨', limitedOraclePending: '제한적 준비 · 가스 오라클 대기', highImpactHelp: '가격영향이 높습니다. 수량을 줄이거나 대체 경로를 확인하세요.', preflightPassed: '거래 실행 전 점검을 통과했습니다.', noValidRoute: '유효한 경로 없음', noFallbackRoute: '대체 경로도 없음', unavailable: '실행 불가', liquidityUnavailable: '이 거래쌍의 유동성을 확인할 수 없습니다. 수량을 줄이거나 다른 토큰을 선택하세요.', enterAmount: '보낼 수량을 입력하세요.', approveToken: '{token} 사용 승인을 확인하세요.', approvalComplete: '승인 완료 · 최신 가격과 경로를 다시 확인합니다.', newApprovalRequired: '최적 경로 변경으로 새 실행 컨트랙트 승인이 필요합니다.', splitSubmitted: 'Router 2.0 분할 거래가 제출되었습니다.', tradeSubmitted: 'Router 2.0 거래가 제출되었습니다.', tradeComplete: '{side} 거래가 완료되었습니다.', pendingTransaction: '확인되지 않은 거래가 있습니다. 새 거래를 중단했습니다.', networkPendingTransaction: '지갑에 처리 중인 거래가 있습니다. 완료 또는 취소를 확인하기 전에는 새 거래를 만들 수 없습니다.', pendingCheckFailed: '보류 거래 상태를 확인하지 못했습니다. 안전을 위해 새 거래를 중단했습니다.', transactionStillPending: '거래 확인이 지연되고 있습니다. 중복 전송하지 말고 BscScan에서 상태를 확인하세요.', unpropagatedTransactionCleared: '네트워크에 전파되지 않은 이전 거래 기록을 정리했습니다. 최신 견적을 확인해 다시 시도하세요.', viewTransaction: 'BscScan에서 확인', insufficientMaxGas: 'MAX 거래에 필요한 tBNB 가스비가 부족합니다.', invalidAmount: '수량을 숫자로 정확하게 입력하세요. 음수·지수표기·과도한 소수 자릿수는 사용할 수 없습니다.', invalidSlippage: '슬리피지는 0.1%에서 5% 사이로 입력하세요.', incompatibleNativeTokens: 'BNB와 WBNB는 동시에 선택할 수 없습니다.',
      reviewAndRetry: '상태 확인 후 다시 시도', refreshQuote: '최신 견적 다시 받기', switchNetworkAction: 'BSC 테스트넷으로 전환', retryAction: '다시 시도', addTestGasAction: 'tBNB 준비 안내', refreshingExpiredQuote: '견적이 바뀌어 최신 가격을 자동으로 다시 확인합니다.', error_STALE_QUOTE: '표시된 견적이 만료되었거나 거래 조건이 변경되었습니다. 최신 견적을 확인한 뒤 다시 실행하세요.',
      simulatingTrade: '거래 실행 가능성을 사전 점검하고 있습니다.', simulationPassed: '사전 시뮬레이션 통과 · 지갑 서명을 준비합니다.', error_SIMULATION_FAILED: '사전 시뮬레이션에서 거래 실패가 예상되어 제출을 중단했습니다. 최신 견적과 잔액·승인 상태를 확인하세요.',
      error_USER_REJECTED: '지갑의 서명 또는 제출 요청을 거절했습니다. 다시 시도하려면 최신 견적을 확인하세요.', error_INSUFFICIENT_GAS: '거래를 실행할 BNB 가스비가 부족합니다. 소량의 tBNB를 준비한 뒤 다시 시도하세요.', error_PRICE_MOVED: '가격이 변해 최소 수령 조건을 충족하지 못했습니다. 새 견적을 받은 뒤 슬리피지를 확인하고 재시도하세요.', error_NO_ROUTE: '현재 실행 가능한 유동성 경로가 없습니다. 수량을 줄이거나 다른 거래쌍을 선택하세요.', error_RISK_BLOCKED: 'LQC 위험관리 정책이 이 거래를 차단했습니다. 거래 한도와 토큰·DEX 활성 상태를 확인하세요.', error_APPROVAL_REQUIRED: '토큰 사용 승인이 완료되지 않았습니다. 승인 거래를 완료한 뒤 Swap을 다시 실행하세요.', error_ROUTE_CHANGED: '승인 중 최적 거래 경로가 다시 변경되었습니다. 최신 견적을 확인한 뒤 Swap을 다시 실행하세요.', error_NETWORK_ERROR: 'BSC 테스트넷 연결을 확인할 수 없습니다. 지갑 네트워크를 BSC Testnet으로 전환하세요.', error_UNKNOWN: '거래를 실행하지 못했습니다. 최신 견적과 지갑 상태를 확인한 뒤 다시 시도하세요.'
    }),
    en: Object.freeze({
      recoveryConfirmed: 'Observed receipt matches the ledger',
      recoveryFailed: 'Observed receipt records an execution failure',
      recoveryCancelled: 'Evidence matches a cancellation for the same nonce',
      recoveryReplaced: 'Evidence matches a different transaction for the same nonce',
      recoveryReplacementFailed: 'Observed replacement receipt records an execution failure',
      recoveryPending: 'More evidence is needed to determine the transaction status',
      recoverySubmissionUnknown: 'Submission status is unknown. Duplicate submissions are blocked',
      recoverySearching: 'Some blocks were checked. The next range can be reviewed',
      recoverySearchLimit: 'No matching transaction was found within the search range',
      recoveryInputMissing: 'The older record lacks sender information needed for the search',
      recoveryAnchorMissing: 'The older record lacks the reference block needed to search for a replacement',
      recoveryUnknownStatus: 'Recovery status could not be determined. New trades are blocked',
      recoveryCheckAgain: 'Check transaction status again',
      recoveryFinalityUnverified: 'Independent chain finality unverified',
      tradeDetails: "Trade Details · Best Route Selection",
      localPractice: "Practice",
      chartIndicators: "Chart indicators",
      preflightTitle: "Best Execution preflight",
      preflightBadge: "BSC TESTNET · Read only",
      preflightAbout: "Compare executable quotes for 10 tLQC from the official PancakeSwap V3 Quoter and LQC Flow.",
      preflightBefore: "Awaiting check",
      preflightMinimum: "Minimum received",
      preflightBlock: "Query block",
      preflightVerify: "1. Check both routes (read only)",
      preflightInitial: "No token approval, swap, or gas fee is incurred.",
      preflightChecking: "Checking quotes and preflight conditions.",
      preflightDone: "Preflight completed at the query block. The quote reflects that point in time.",
      preflightNoWallet: "Open this page in the TokenPocket DApp browser.",
      preflightChain: "Connect to BSC Testnet (chain 97).",
      preflightSigner: "Connect with the Signer 1 wallet.",
      preflightRouteCount: "The registry does not contain exactly two routes.",
      preflightRouteOrder: "The registry route order differs from the reviewed order.",
      preflightAdapter: "The registered execution adapter state differs from the reviewed state.",
      preflightPaused: "Router execution is paused.",
      preflightLimit: "The remaining daily limit is below 10 tLQC.",
      preflightNoBest: "No unique positive best quote could be determined.",
      preflightChainChanged: "The network changed. Check again on BSC Testnet.",
      backHome: 'Back to home', connectWallet: 'Connect wallet', favorite: 'Favorite', more: 'More',
      marketChart: 'tLQC testnet market chart', price: 'Market price', marketDataUnavailable: 'Market data is unavailable.', quoteMissing: 'No quote available', quoteExpiredDisplay: 'Quote expired. Refresh to get a new quote.', quoteWrongNetwork: 'Network mismatch. Switch to BSC Testnet.', quoteReady: 'Quote ready', marketCap: 'Market cap', liquidity: 'Liquidity', volume24h: '24h volume', holders: 'Holders',
      charts: 'Charts', info: 'Info', data: 'Data', risk: 'Risk', routes: 'Routes', marketInfo: 'Market information', marketSearch: 'Search market', lpFee: 'LP Fee', route: 'Route', optimalPath: 'Optimal Path', chartIntervals: 'Chart intervals', moreIntervals: 'More⌄', chartType: 'Chart type', tradeSettings: 'Trade settings',
      accountInfo: 'Account information', myPositions: 'My positions', topTraders: 'Top traders', activities: 'Activities', lqcBalance: 'tLQC balance', unrealizedPnl: 'Unrealized PnL', holdings: 'Holdings', network: 'Network',
      buyLqc: 'Buy tLQC', sellLqc: 'Sell tLQC', closeOrder: 'Close order panel', slippageTolerance: 'Slippage tolerance', customSlippage: 'Custom slippage', sendToken: 'You pay', amountToSend: 'Amount to send', balance: 'Balance', flipTokens: 'Switch tokens', receiveToken: 'You receive', estimatedAmount: 'Estimated amount',
      minimumReceived: 'Minimum received', dexFee: 'DEX fee', quoteIncluded: 'Included in quote', estimatedGas: 'Estimated gas', priceImpact: 'Price impact', selectedDex: 'Selected DEX', splitRatio: 'Split ratio', alternativeRoute: 'Alternative route', executionReady: 'Execution readiness', executionStrategy: 'Execution strategy', proofStatus: 'Best Execution Proof', proofId: 'Proof ID', proofPending: 'Verify after quote', proofVerified: 'Verified · {count} candidates', proofUnavailable: 'Minimal Router mode · no proof', proofFailed: 'Proof verification failed · trade blocked', comparePending: 'Waiting to compare LQC Flow · PancakeSwap', singleRoute100: 'Single route 100%', showAfterQuote: 'Shown after quote', checkPending: 'Waiting for checks', singleQuoteFirst: 'Single route · quote first', deploymentPending: 'Trading activates after testnet deployment addresses are connected.',
      testnetWarning: 'Testnet MVP · Do not send real funds. Mainnet use is disabled until an independent security audit.', deploymentState: 'Awaiting deployment', buy: 'Buy', sell: 'Sell', quickTrade: 'Quick trade', selectToken: 'Select token', searchToken: 'Search name, symbol, or address', verifiedToken: 'Verified', noTokensFound: 'No listed tokens found.', close: 'Close', selectWallet: 'Select wallet', walletHelp: 'Choose a non-custodial wallet installed on this device or provided by the host app.', language: 'Language', korean: '한국어', english: 'English',
      walletNotFound: 'No installed non-custodial wallet was found. Check your wallet app or browser extension.', approveConnection: 'Approve the connection in your wallet.', switchNetwork: 'Switch network', walletDetected: 'Wallet detected. Switch to BSC Testnet to connect.', routerReady: 'Wallet connected · Router 2.0 ready', contractsPending: 'Wallet connected · waiting for testnet contracts', walletDisconnected: 'Wallet disconnected.', browserWallet: 'Browser wallet', nonCustodialWallet: 'Non-custodial wallet', contractsReady: 'Contracts configured. Connect your wallet.',
      singleRoute: 'Single route', quoteChecking: 'Checking quotes', routeChecking: 'Checking routes', executionChecking: 'Checking execution conditions', noExtraRoute: 'No additional route available', fallbackAvailable: '{name} · automatic requote available', splitStrategy: 'Router 2.0 · atomic split after gas', bestSingleStrategy: 'Router 2.0 · best single route after gas', oraclePendingStrategy: 'Gas oracle pending · safe single route', highImpact: 'Caution · price impact is at least 3%', readyGasVerified: 'Ready · gas verified', limitedOraclePending: 'Limited readiness · gas oracle pending', highImpactHelp: 'Price impact is high. Reduce the amount or review the alternative route.', preflightPassed: 'Pre-trade checks passed.', noValidRoute: 'No valid route', noFallbackRoute: 'No fallback route', unavailable: 'Unavailable', liquidityUnavailable: 'Liquidity for this pair could not be confirmed. Reduce the amount or select another token.', enterAmount: 'Enter an amount to send.', approveToken: 'Confirm {token} spending approval.', approvalComplete: 'Approval complete · refreshing price and route.', newApprovalRequired: 'The optimal route changed and requires approval for a new execution contract.', splitSubmitted: 'Router 2.0 split trade submitted.', tradeSubmitted: 'Router 2.0 trade submitted.', tradeComplete: '{side} trade completed.', pendingTransaction: 'An unconfirmed transaction exists. A new transaction was blocked.', networkPendingTransaction: 'The wallet has a pending transaction. New trades are blocked until it is confirmed or cancelled.', pendingCheckFailed: 'Pending transaction status could not be verified. A new trade was blocked for safety.', transactionStillPending: 'Transaction confirmation is delayed. Do not resubmit; check its status on BscScan.', unpropagatedTransactionCleared: 'The previous transaction was not propagated and its stale record was cleared. Refresh the quote and try again.', viewTransaction: 'View on BscScan', insufficientMaxGas: 'Not enough tBNB is available to reserve gas for a MAX trade.', invalidAmount: 'Enter an exact numeric amount. Negative values, exponent notation, and excess decimal places are not allowed.', invalidSlippage: 'Enter slippage between 0.1% and 5%.', incompatibleNativeTokens: 'BNB and WBNB cannot be selected together.',
      reviewAndRetry: 'Review status and retry', refreshQuote: 'Refresh quote', switchNetworkAction: 'Switch to BSC Testnet', retryAction: 'Try again', addTestGasAction: 'How to add tBNB', refreshingExpiredQuote: 'The quote changed. Refreshing the latest price automatically.', error_STALE_QUOTE: 'The displayed quote expired or the trade changed. Review the latest quote and submit again.',
      simulatingTrade: 'Simulating the trade before submission.', simulationPassed: 'Simulation passed · preparing wallet signature.', error_SIMULATION_FAILED: 'The preflight simulation predicts failure, so the trade was not submitted. Check the latest quote, balance, and approval.',
      error_USER_REJECTED: 'The wallet request to sign or submit was rejected. Review the latest quote before trying again.', error_INSUFFICIENT_GAS: 'Not enough BNB for transaction gas. Add a small amount of tBNB and try again.', error_PRICE_MOVED: 'The price moved below the minimum received. Refresh the quote, review slippage, and try again.', error_NO_ROUTE: 'No executable liquidity route is available. Reduce the amount or select another pair.', error_RISK_BLOCKED: 'LQC risk controls blocked this trade. Check trade limits and token/DEX availability.', error_APPROVAL_REQUIRED: 'Token approval is incomplete. Complete approval and submit the swap again.', error_ROUTE_CHANGED: 'The optimal route changed during approval. Review the latest quote and submit again.', error_NETWORK_ERROR: 'BSC Testnet could not be reached. Switch your wallet to BSC Testnet.', error_UNKNOWN: 'The trade could not be executed. Check the latest quote and wallet status, then try again.'
    })
  });

  const storageKey = 'lqc-flow-locale';
  const supported = Object.keys(dictionaries);
  const normalize = value => supported.includes(String(value || '').toLowerCase().split('-')[0]) ? String(value).toLowerCase().split('-')[0] : 'ko';
  let locale = 'ko';
  try {
    locale = normalize(localStorage.getItem(storageKey));
  } catch {
    // Use Korean when preference storage is unavailable.
  }
  const t = (key, values = {}) => String(dictionaries[locale][key] || dictionaries.ko[key] || key).replace(/\{(\w+)\}/g, (_, name) => values[name] ?? `{${name}}`);
  function apply(root = document) {
    document.documentElement.lang = locale;
    root.querySelectorAll('[data-i18n]').forEach(node => { node.textContent = t(node.dataset.i18n); });
    root.querySelectorAll('[data-i18n-aria]').forEach(node => { node.setAttribute('aria-label', t(node.dataset.i18nAria)); });
    root.querySelectorAll('[data-i18n-placeholder]').forEach(node => { node.setAttribute('placeholder', t(node.dataset.i18nPlaceholder)); });
    root.querySelectorAll('[data-i18n-title]').forEach(node => { node.setAttribute('title', t(node.dataset.i18nTitle)); });
  }
  function setLocale(next) {
    locale = normalize(next);
    try {
      localStorage.setItem(storageKey, locale);
    } catch {
      // Keep the selection for this page.
    }
    apply();
    window.dispatchEvent(new CustomEvent('lqc:localechange', { detail: { locale } }));
  }
  window.LQCI18N = Object.freeze({ t, apply, setLocale, getLocale: () => locale, supported: Object.freeze([...supported]) });
})();
