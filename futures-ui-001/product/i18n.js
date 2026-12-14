(function () {
  'use strict';

  const dictionaries = Object.freeze({
    ko: Object.freeze({
      localeInputHelp: '수량과 슬리피지는 0–9와 소수점(.)으로 입력하세요.',
      walletSynthetic: '합성 자산·거래 내역 · 실제 금융 활동 없음',
      walletTotal: '총자산 가치 (예시 USD)',
      walletAvailable: '사용 가능 잔액',
      walletActivity: '거래 내역',
      walletSearchHint: '이름 또는 티커',
      walletAll: '전체',
      walletType: '거래 유형',
      walletStatus: '거래 상태',
      wallet_completed: '완료',
      wallet_pending: '대기',
      wallet_failed: '실패',
      walletDetail: '거래 상세',
      walletDate: '거래일',
      walletSent: '입력 수량',
      walletReceived: '수령량',
      walletTradeFee: '거래 수수료',
      walletProviders: '유동성 제공자',
      walletTradeAsset: '{asset} 현물 거래',
      walletSwap: '스왑',
      walletGas: '가스비',
      walletLocalMode: '합성 거래 모드',

      syntheticRouteWinner: "합성 비교 · {count}개 DEX",
      syntheticAlternative: "{name} · 순수령 {amount}",
      syntheticSingle: "합성 단일 경로",
      syntheticSplit: "합성 분할 경로",
      routeExpected: "예상 수령량",
      routeFeeIncluded: "수령량에 반영된 수수료",
      routeGasOutput: "가스비 (수령 토큰 환산)",
      routeNet: "가스비 반영 순수령량",
      routeComparisonNote: "합성 비교입니다. 실제 DEX나 실행 가능한 견적과 연결되지 않습니다.",
      syntheticRouteWaiting: "합성 경로 비교 대기",
      practiceTradeMode: "예시 견적",
      practiceTradeSource: "합성 잔액·견적",
      availableTradeBalance: "사용 가능 잔액",
      sizePercentages: "잔액 비율",
      reviewTradeTitle: "거래 검토",
      practiceCannotExecute: "합성 견적 · 거래 실행 불가",
      reviewReady: "테스트넷 견적 · 최종 실행 전 재확인",
      reviewInvalidated: "견적이 변경되었습니다. 닫고 다시 검토하세요.",
      practiceQuoteReady: "합성 견적 준비 완료 · 실제 거래 실행 불가",
      practiceAmountPrompt: "합성 견적을 보려면 수량을 입력하세요.",
      practiceQuoteUnavailable: "사용 가능 예시 잔액 또는 거래 조건을 확인하세요.",
      availableRouteTitle: "현재 이용 가능한 경로",
      verifiedBestRouteTitle: "최적의 경로",
      singleRouteWaiting: "단일 Router · 견적 대기",
      singleRouteQuoted: "단일 Router · 견적 확인",
      routeAwaitingComparison: "비교 검증 전 · 견적 대기",
      routeQuoteReady: "경로 견적 확인",
      routeComparisonVerified: "비용 반영 · {count}개 DEX 비교",
      routeProvider: "경로 제공자",
      singleRouterQuotePending: "단일 Router · 견적 대기",
      syntheticChartSource: "합성 예시 · 실시간 아님",
      marketDataSource: "시장 데이터",
      chartState_loading: "차트 불러오는 중",
      chartState_ready: "차트 표시 중",
      chartState_empty: "표시할 차트 데이터가 없습니다.",
      chartState_delayed: "갱신 지연 · 마지막 데이터",
      chartState_failed: "연결 실패",
      chartControls: "차트 조작",
      chartPanLeft: "이전 캔들",
      chartPanRight: "이후 캔들",
      chartZoomOut: "차트 축소",
      chartZoomIn: "차트 확대",
      chartReset: "최신",
      costRouteKind: "경로 형태",
      costSingle: "단일 경로",
      costSplit: "분할 경로",
      costRawOutput: "DEX 견적 반환량",
      costStatus: "전체 비용 비교",
      costReady: "가스·환산·별도 비용 근거 확인",
      missingGas: "전체 경로 가스 근거 부족",
      missingConversion: "가스 환산 근거 부족",
      missingCharges: "별도 비용 근거 부족 또는 중복",
      costExtras: "별도 경로 비용",
      costNetAfterAll: "전체 비용 반영 순수령량",
      costExceedsOutput: "비용이 견적 수령량을 초과합니다",
      splitUnavailable: "분할 경로 견적 자료 없음",
      splitPending: "분할 경로 검증 보류",
      splitVerified: "분할 경로 비용 검증 완료",
      walletModeTitle: "Wallet 데이터",
      walletAssetValuation: "총자산 가치",
      walletSyntheticMode: "합성 예시",
      walletReadMode: "공개 주소 · 읽기 전용",
      walletPublicAddress: "공개 주소",
      walletRealSource: "Alchemy · BSC 테스트넷 · 공개 주소 조회",
      walletFixture: "오프라인 Wallet 검증 예시 · 실제 자산 아님",
      walletReadPending: "로컬 조회 결과 확인 중",
      walletReadMissing: "검증된 공개 주소 조회 결과가 없습니다.",
      walletReadReady: "지정 블록 잔액 확인",
      walletUnverified: "미확인",
      walletTokenUnit: "소수 자릿수 {count}자리",
      walletHistoryUnverified: "확인된 거래 내역 자료가 없습니다.",
      walletHistoryScoped: "지정한 영수증만 확인한 내역입니다.",
      walletReceipt: "거래 영수증",
      walletTransfer: "토큰 전송 기록",
      walletTxHash: "거래 해시",
      walletSender: "보낸 주소",
      walletReceiver: "받는 주소",
      walletTransferIn: "들어온 수량",
      walletTransferOut: "나간 수량",
      walletTransferSelf: "같은 주소 내 전송",
      walletReceiptSuccess: "영수증 성공",
      walletReceiptFailed: "영수증 실패",
      walletTransferUnknown: "확인된 참여 토큰 전송 없음",
      pinnedTitle: "동일 블록 견적 비교",
      pinnedLoad: "로컬 견적 확인",
      pinnedInitial: "실제 테스트넷 견적 대기",
      pinnedLoading: "견적 자료 확인 중",
      pinnedMissing: "검증 가능한 견적 자료가 없습니다.",
      pinnedOffline: "오프라인 모의 비교",
      pinnedTestnet: "Alchemy · BSC 테스트넷 · 읽기 전용",
      pinnedEvidence: "비용을 포함한 비교 근거가 부족합니다.",
      pinnedExpired: "유효기간이 지난 고정 블록 견적입니다.",
      pinnedTie: "예상 순수령량이 동일합니다.",
      pinnedFixtureLeader: "모의 비교 · 예상 순수령량 1위",
      pinnedBlock: "기준 블록",
      pinnedInput: "입력",
      pinnedObserved: "조회 시각",
      pinnedExpiry: "유효기간",
      pinnedFeeIncluded: "수령량에 반영됨",
      pinnedFeeSeparate: "별도 차감",
      pinnedFees: "DEX 수수료",
      pinnedImpact: "가격 영향 (소액 견적 기준)",
      pinnedGas: "가스비 (WBNB 환산)",
      pinnedUnknown: "미확인",
      pinnedLeader: "비교 우위",
      pinnedOther: "대체 경로",
      pinnedAmounts: "수령량 합계",
      pinnedFixtureNote: "시험용 값 · 실제 견적 아님",
      pinnedReadOnly: "고정 블록 비교용 · 거래 주문에 반영하지 않습니다.",
      refreshTitle: "시장 데이터 갱신",
      refreshBucketPrice: "최근 구간 체결가",
      refreshStart: "로컬 갱신 확인",
      refreshStop: "확인 중지",
      refreshCompleted: "조회 완료 시각",
      refresh_pending: "갱신 검증 대기",
      refresh_current: "갱신 정상",
      refresh_delayed: "갱신 지연",
      refresh_error: "연결 오류",
      refresh_no_trades: "거래 없음",
      refresh_data_insufficient: "데이터 부족",
      refresh_complete: "완전 집계",
      refresh_partial_aggregation: "부분 집계",
      refreshFixture: "오프라인 갱신 시험",
      refreshVerified: "BSC 테스트넷 · 검증 데이터",
      refreshCheckpoint: "확인 블록 {block}",
      chartDataMode: "차트 데이터 모드",
      syntheticMode: "합성 예시",
      historicalMode: "과거 실제 체결",
      historicalPrice: "체결가",
      historicalSampleVolume: "표본 거래량",
      historicalReceived: "수령량",
      historicalTotalVolume: "전체 거래량",
      historicalUnknown: "수집 범위 미확인",
      historicalTradeTime: "체결 시각 (UTC)",
      historicalVerificationTime: "검증 시각 (UTC)",
      historicalSourceLabel: "출처",
      historicalSource: "BSC 테스트넷 · 과거 실제 체결",
      historicalPartial: "부분 집계 · 체결 1건",
      historicalUnavailable: "검증된 체결 데이터를 불러올 수 없습니다.",
      historicalReset: "체결 위치",
      historicalChartLabel: "과거 체결 가격 점",
      historicalPanLeft: "이전 시간 범위",
      historicalPanRight: "이후 시간 범위",
      historicalKeyboardHelp: "좌우 화살표로 시간 범위를 이동하고 더하기와 빼기로 확대·축소합니다.",
      historicalOutside: "현재 시간 범위에 표본 체결이 없습니다.",
      historicalSourceDetail: "Flow · 블록 {block} · Alchemy",
      candleOpen: "시가",
      candleHigh: "고가",
      candleLow: "저가",
      candleClose: "종가",
      candleVolume: "거래량",
      chartKeyboardHelp: "좌우 화살표로 캔들을 확인하고 Shift와 좌우 화살표로 이동합니다. 더하기와 빼기로 확대·축소합니다.",
      alignedVolume: "캔들과 동일 시간축의 거래량",
      volumeUnit: "거래량 단위",
      asOfUtc: "데이터 기준 시각 (UTC)",
      previousCandleChange: "직전 봉 종가 대비",
      selectPair: "거래쌍 선택",
      spotSwap: "Swap",
      sampleVolume: "예시 거래량 (tLQC)",
      marketDetails: "시장 통계 및 정보",
      marketDetailsUnavailable: "이 거래쌍의 예시 통계는 제공되지 않습니다.",
      intervalUnavailable: "이 주기의 예시 차트는 제공되지 않습니다. 1분 예시를 선택하세요.",
      pairChartUnavailable: "이 거래쌍의 예시 차트는 제공되지 않습니다.",
      interval1m: "1분",
      interval3m: "3분",
      interval5m: "5분",
      interval15m: "15분",
      interval1h: "1시간",
      interval1d: "일봉",
      interval1w: "주봉",
      interval1M: "월봉",
      spotMarket: "현물 거래",
      spotNavigation: "현물 거래 탐색",
      darkTheme: "다크 모드",
      tradeDirection: "거래 방향",
      sampleCandles: "현물 캔들 차트",
      routeDetails: "거래 경로 상세",
      marketsSection: "시장",
      tradeSection: "거래",
      walletSection: "지갑",
      homeIntro: "BSC 테스트넷에서 거래쌍을 찾고 토큰 교환을 연습해 보세요.",
      marketsIntro: "토큰 이름이나 기호로 검색하고 거래쌍을 선택하세요.",
      tradeIntro: "보낼 수량을 입력해 예상 수령량과 수수료를 확인하세요.",
      walletIntro: "지갑을 연결해 토큰 잔액과 이 브라우저에서 완료한 최근 교환 내역을 확인하세요.",
      searchPair: "거래쌍 검색",
      resetSearch: "검색 초기화",
      noSearchMatches: "검색 결과가 없습니다. 검색어를 바꾸거나 검색을 초기화하세요.",
      noPairs: "등록된 거래쌍이 없습니다.",
      tradeRiskHelp: "가격이 바뀌어 최소 수령량을 충족하지 못하면 교환이 실패할 수 있습니다. 네트워크 수수료는 별도로 지불하며, 거래가 실패해도 발생할 수 있습니다.",
      walletAssets: "보유 자산",
      walletHistory: "교환 내역",
      walletConnectPrompt: "잔액과 교환 내역을 보려면 지갑을 연결하세요.",
      assetsLoading: "자산을 불러오는 중입니다.",
      assetsReadFailed: "일부 또는 전체 잔액을 불러오지 못했습니다. 다시 시도해 주세요.",
      noAssets: "잔액이 있는 토큰이 없습니다.",
      historyReadFailed: "이 브라우저의 교환 내역을 불러오지 못했습니다.",
      historyWriteFailed: "완료한 교환을 이 브라우저에 저장하지 못했습니다.",
      noHistory: "이 브라우저에서 완료한 교환이 없습니다.",
      quoteTestnetReady: "테스트넷 견적을 확인했습니다.",
      minimalRouter: "LQC 최소 라우터",
      minimalTestnetMode: "테스트넷 최소 모드",
      singleRouter: "단일 라우터",
      localPractice: "로컬 연습",
      swapTokens: "토큰 교환",
      quoteReadFailed: "견적을 불러오지 못했습니다. 잠시 후 다시 시도하세요.",
      backHome: '홈으로 돌아가기', connectWallet: '지갑 연결', favorite: '즐겨찾기', more: '더보기',
      marketChart: '현물 시장 차트', price: '테스트넷 예시 데이터 · 실시간 아님', marketCap: '시가총액', liquidity: '유동성', volume24h: '24시간 거래량', holders: '보유자',
      charts: '차트', info: '정보', data: '데이터', risk: '위험', routes: '경로', marketInfo: '시장 정보', marketSearch: '시장 검색', lpFee: 'LP 수수료', route: '경로', optimalPath: '최적 경로', chartIntervals: '차트 시간 단위', moreIntervals: '더보기⌄', chartType: '차트 유형', tradeSettings: '거래 설정',
      accountInfo: '계정 정보', myPositions: '내 포지션', topTraders: '상위 거래자', activities: '활동', lqcBalance: 'tLQC 잔액', unrealizedPnl: '미실현 손익', holdings: '보유 수량', network: '네트워크',
      buyLqc: 'tLQC 매수', sellLqc: 'tLQC 매도', closeOrder: '주문창 닫기', slippageTolerance: '슬리피지 허용 범위', customSlippage: '직접 입력 슬리피지', sendToken: '보내는 토큰', amountToSend: '보낼 수량', balance: '잔액', flipTokens: '토큰 순서 변경', receiveToken: '받는 토큰', estimatedAmount: '예상 수량',
      minimumReceived: '최소 수령량', dexFee: 'DEX 수수료', quoteIncluded: '견적 포함', estimatedGas: '예상 가스비', priceImpact: '가격 영향', selectedDex: '선택된 DEX', splitRatio: '분할 비율', alternativeRoute: '대체 경로', executionReady: '실행 준비', executionStrategy: '실행 전략', proofStatus: 'Best Execution Proof', proofId: 'Proof ID', proofPending: '견적 후 검증', proofVerified: '검증 완료 · {count}개 후보', proofUnavailable: '최소 Router 모드 · Proof 없음', proofFailed: 'Proof 검증 실패 · 거래 차단', comparePending: 'LQC Flow · PancakeSwap 비교 대기', singleRoute100: '단일 경로 100%', showAfterQuote: '견적 후 표시', checkPending: '확인 대기', singleQuoteFirst: '단일 경로 · 견적 우선', deploymentPending: '테스트넷 배포 주소를 연결하면 거래가 활성화됩니다.',
      testnetWarning: '테스트넷 MVP · 실제 자금을 보내지 마세요. 독립 보안감사 전에는 메인넷에서 사용할 수 없습니다.', deploymentState: '배포 대기', buy: '매수', sell: '매도', quickTrade: '빠른 거래', selectToken: '토큰 선택', searchToken: '토큰 이름·티커·주소 검색', verifiedToken: '검증됨', noTokensFound: '등록된 토큰을 찾을 수 없습니다.', close: '닫기', selectWallet: '지갑 선택', walletHelp: '기기에 설치되었거나 앱 내부에서 제공되는 비수탁형 지갑을 선택하세요.', language: '언어', korean: '한국어', english: 'English',
      walletNotFound: '설치된 비수탁형 지갑을 찾지 못했습니다. 지갑 앱 또는 브라우저 확장 프로그램을 확인하세요.', approveConnection: '지갑에서 연결을 승인해 주세요.', switchNetwork: '네트워크 전환', walletDetected: '지갑이 감지되었습니다. BSC 테스트넷으로 전환하면 바로 연결됩니다.', routerReady: '지갑 자동 연결 완료 · Router 2.0 준비됨', contractsPending: '지갑 연결 완료 · 테스트넷 컨트랙트 배포 대기 중', walletDisconnected: '지갑 연결이 해제되었습니다.', browserWallet: '브라우저 지갑', nonCustodialWallet: '비수탁형 지갑', contractsReady: '컨트랙트가 설정되었습니다. 지갑을 연결하세요.',
      singleRoute: '단일 경로', quoteChecking: '견적 확인 중', routeChecking: '경로 확인 중', executionChecking: '실행 조건 확인 중', noExtraRoute: '사용 가능한 추가 경로 없음', fallbackAvailable: '{name} · 자동 재견적 가능', splitStrategy: 'Router 2.0 · 가스 차감 후 원자적 분할', bestSingleStrategy: 'Router 2.0 · 가스 차감 후 단일 최적', oraclePendingStrategy: '가스 오라클 대기 · 안전 단일 경로', highImpact: '주의 · 가격영향 3% 이상', readyGasVerified: '준비 완료 · 가스 검증됨', limitedOraclePending: '제한적 준비 · 가스 오라클 대기', highImpactHelp: '가격영향이 높습니다. 수량을 줄이거나 대체 경로를 확인하세요.', preflightPassed: '거래 실행 전 점검을 통과했습니다.', noValidRoute: '유효한 경로 없음', noFallbackRoute: '대체 경로도 없음', unavailable: '실행 불가', liquidityUnavailable: '이 거래쌍의 유동성을 확인할 수 없습니다. 수량을 줄이거나 다른 토큰을 선택하세요.', enterAmount: '보낼 수량을 입력하세요.', approveToken: '{token} 사용 승인을 확인하세요.', approvalComplete: '승인 완료 · 최신 가격과 경로를 다시 확인합니다.', newApprovalRequired: '최적 경로 변경으로 새 실행 컨트랙트 승인이 필요합니다.', splitSubmitted: 'Router 2.0 분할 거래가 제출되었습니다.', tradeSubmitted: 'Router 2.0 거래가 제출되었습니다.', tradeComplete: '{side} 거래가 완료되었습니다.', pendingTransaction: '확인되지 않은 거래가 있습니다. 새 거래를 중단했습니다.', networkPendingTransaction: '지갑에 처리 중인 거래가 있습니다. 완료 또는 취소를 확인하기 전에는 새 거래를 만들 수 없습니다.', pendingCheckFailed: '보류 거래 상태를 확인하지 못했습니다. 안전을 위해 새 거래를 중단했습니다.', transactionStillPending: '거래 확인이 지연되고 있습니다. 중복 전송하지 말고 BscScan에서 상태를 확인하세요.', unpropagatedTransactionCleared: '네트워크에 전파되지 않은 이전 거래 기록을 정리했습니다. 최신 견적을 확인해 다시 시도하세요.', viewTransaction: 'BscScan에서 확인', insufficientMaxGas: 'MAX 거래에 필요한 tBNB 가스비가 부족합니다.', invalidAmount: '수량을 숫자로 정확하게 입력하세요. 음수·지수표기·과도한 소수 자릿수는 사용할 수 없습니다.', invalidSlippage: '슬리피지는 0.1%에서 5% 사이로 입력하세요.', incompatibleNativeTokens: 'BNB와 WBNB는 동시에 선택할 수 없습니다.',
      reviewAndRetry: '상태 확인 후 다시 시도', refreshQuote: '최신 견적 다시 받기', switchNetworkAction: 'BSC 테스트넷으로 전환', retryAction: '다시 시도', addTestGasAction: 'tBNB 준비 안내', refreshingExpiredQuote: '견적이 바뀌어 최신 가격을 자동으로 다시 확인합니다.', error_STALE_QUOTE: '표시된 견적이 만료되었거나 거래 조건이 변경되었습니다. 최신 견적을 확인한 뒤 다시 실행하세요.',
      simulatingTrade: '거래 실행 가능성을 사전 점검하고 있습니다.', simulationPassed: '사전 시뮬레이션 통과 · 지갑 서명을 준비합니다.', error_SIMULATION_FAILED: '사전 시뮬레이션에서 거래 실패가 예상되어 제출을 중단했습니다. 최신 견적과 잔액·승인 상태를 확인하세요.',
      error_USER_REJECTED: '지갑에서 거래가 취소되었습니다. 원하시면 견적을 다시 확인한 뒤 재시도하세요.', error_INSUFFICIENT_GAS: '거래를 실행할 BNB 가스비가 부족합니다. 소량의 tBNB를 준비한 뒤 다시 시도하세요.', error_PRICE_MOVED: '가격이 변해 최소 수령 조건을 충족하지 못했습니다. 새 견적을 받은 뒤 슬리피지를 확인하고 재시도하세요.', error_NO_ROUTE: '현재 실행 가능한 유동성 경로가 없습니다. 수량을 줄이거나 다른 거래쌍을 선택하세요.', error_RISK_BLOCKED: 'LQC 위험관리 정책이 이 거래를 차단했습니다. 거래 한도와 토큰·DEX 활성 상태를 확인하세요.', error_APPROVAL_REQUIRED: '토큰 사용 승인이 완료되지 않았습니다. 승인 거래를 완료한 뒤 Swap을 다시 실행하세요.', error_ROUTE_CHANGED: '승인 중 최적 거래 경로가 다시 변경되었습니다. 최신 견적을 확인한 뒤 Swap을 다시 실행하세요.', error_NETWORK_ERROR: 'BSC 테스트넷 연결을 확인할 수 없습니다. 지갑 네트워크를 BSC Testnet으로 전환하세요.', error_UNKNOWN: '거래를 실행하지 못했습니다. 최신 견적과 지갑 상태를 확인한 뒤 다시 시도하세요.'
    }),
    en: Object.freeze({
      localeInputHelp: 'Use digits 0–9 and a decimal point (.) for amounts and slippage.',
      walletSynthetic: 'Synthetic assets and history · No live financial activity',
      walletTotal: 'Total asset value (sample USD)',
      walletAvailable: 'Available balance',
      walletActivity: 'Trade history',
      walletSearchHint: 'Name or ticker',
      walletAll: 'All',
      walletType: 'Trade type',
      walletStatus: 'Trade status',
      wallet_completed: 'Completed',
      wallet_pending: 'Pending',
      wallet_failed: 'Failed',
      walletDetail: 'Trade details',
      walletDate: 'Trade date',
      walletSent: 'Input amount',
      walletReceived: 'Amount received',
      walletTradeFee: 'Trading fee',
      walletProviders: 'Liquidity providers',
      walletTradeAsset: 'Trade {asset} on Spot',
      walletSwap: 'Swap',
      walletGas: 'Gas cost',
      walletLocalMode: 'Synthetic trading mode',

      syntheticRouteWinner: "Synthetic comparison · {count} DEXs",
      syntheticAlternative: "{name} · net {amount}",
      syntheticSingle: "Synthetic single route",
      syntheticSplit: "Synthetic split route",
      routeExpected: "Expected receipt",
      routeFeeIncluded: "Fee reflected in receipt",
      routeGasOutput: "Gas in output token",
      routeNet: "Net after estimated gas",
      routeComparisonNote: "Synthetic comparison. No live DEX or executable quote is connected.",
      syntheticRouteWaiting: "Awaiting synthetic route comparison",
      practiceTradeMode: "Practice quote",
      practiceTradeSource: "Synthetic balance and quote",
      availableTradeBalance: "Available balance",
      sizePercentages: "Share of balance",
      reviewTradeTitle: "Review trade",
      practiceCannotExecute: "Synthetic quote · execution unavailable",
      reviewReady: "Testnet quote · rechecked before execution",
      reviewInvalidated: "The quote changed. Close and review again.",
      practiceQuoteReady: "Synthetic quote ready · execution unavailable",
      practiceAmountPrompt: "Enter an amount for a synthetic quote.",
      practiceQuoteUnavailable: "Check the available sample balance or trade conditions.",
      availableRouteTitle: "Currently available route",
      verifiedBestRouteTitle: "Best Route",
      singleRouteWaiting: "Single router · awaiting quote",
      singleRouteQuoted: "Single router · quote available",
      routeAwaitingComparison: "Comparison unverified · awaiting quote",
      routeQuoteReady: "Route quote available",
      routeComparisonVerified: "Costs included · {count} DEXs compared",
      routeProvider: "Route provider",
      singleRouterQuotePending: "Single router · awaiting quote",
      syntheticChartSource: "Synthetic sample · Not live",
      marketDataSource: "Market data",
      chartState_loading: "Loading chart",
      chartState_ready: "Chart available",
      chartState_empty: "No chart data available.",
      chartState_delayed: "Delayed · showing last data",
      chartState_failed: "Connection failed",
      chartControls: "Chart controls",
      chartPanLeft: "Earlier candles",
      chartPanRight: "Later candles",
      chartZoomOut: "Zoom out",
      chartZoomIn: "Zoom in",
      chartReset: "Latest",
      costRouteKind: "Route type",
      costSingle: "Single route",
      costSplit: "Split route",
      costRawOutput: "DEX quoted output",
      costStatus: "Full-cost comparison",
      costReady: "Gas, conversion and separate costs verified",
      missingGas: "Full-route gas evidence missing",
      missingConversion: "Gas conversion evidence missing",
      missingCharges: "Separate-cost evidence missing or duplicated",
      costExtras: "Separate route costs",
      costNetAfterAll: "Net receipt after all costs",
      costExceedsOutput: "Costs exceed the quoted output",
      splitUnavailable: "No split-route quote evidence",
      splitPending: "Split-route verification pending",
      splitVerified: "Split-route cost evidence verified",
      walletModeTitle: "Wallet data",
      walletAssetValuation: "Total asset value",
      walletSyntheticMode: "Synthetic example",
      walletReadMode: "Public address · Read-only",
      walletPublicAddress: "Public address",
      walletRealSource: "Alchemy · BSC Testnet · Public address",
      walletFixture: "Offline Wallet test example · No actual assets",
      walletReadPending: "Checking local snapshot",
      walletReadMissing: "No verified public-address snapshot available.",
      walletReadReady: "Balances verified at the selected block",
      walletUnverified: "Unverified",
      walletTokenUnit: "{count} decimal places",
      walletHistoryUnverified: "No verified transaction evidence available.",
      walletHistoryScoped: "History is limited to the selected receipts.",
      walletReceipt: "Transaction receipt",
      walletTransfer: "Token transfer record",
      walletTxHash: "Transaction hash",
      walletSender: "From address",
      walletReceiver: "To address",
      walletTransferIn: "Incoming quantity",
      walletTransferOut: "Outgoing quantity",
      walletTransferSelf: "Self-transfer quantity",
      walletReceiptSuccess: "Receipt succeeded",
      walletReceiptFailed: "Receipt failed",
      walletTransferUnknown: "No verified token transfers involving this address",
      pinnedTitle: "Same-block quote comparison",
      pinnedLoad: "Check local quotes",
      pinnedInitial: "Awaiting testnet quote evidence",
      pinnedLoading: "Checking quote evidence",
      pinnedMissing: "No verifiable quote evidence is available.",
      pinnedOffline: "Offline quote comparison",
      pinnedTestnet: "Alchemy · BSC Testnet · Read-only",
      pinnedEvidence: "Insufficient evidence for a cost-adjusted comparison.",
      pinnedExpired: "The fixed-block quote has expired.",
      pinnedTie: "Expected net receipts are tied.",
      pinnedFixtureLeader: "Offline comparison · highest expected net receipt",
      pinnedBlock: "Reference block",
      pinnedInput: "Input",
      pinnedObserved: "Observed at",
      pinnedExpiry: "Valid until",
      pinnedFeeIncluded: "Included in output",
      pinnedFeeSeparate: "Deducted separately",
      pinnedFees: "DEX fee",
      pinnedImpact: "Price impact (small-quote baseline)",
      pinnedGas: "Gas cost (in WBNB)",
      pinnedUnknown: "Unverified",
      pinnedLeader: "Higher net receipt",
      pinnedOther: "Alternative route",
      pinnedAmounts: "Total expected receipt",
      pinnedFixtureNote: "Test values · no actual quotes",
      pinnedReadOnly: "Fixed-block comparison only. Separate from the trade order.",
      refreshTitle: "Market data updates",
      refreshBucketPrice: "Latest bucket execution price",
      refreshStart: "Check local updates",
      refreshStop: "Stop checking",
      refreshCompleted: "Fetch completed",
      refresh_pending: "Awaiting update verification",
      refresh_current: "Update current",
      refresh_delayed: "Update delayed",
      refresh_error: "Connection error",
      refresh_no_trades: "No trades",
      refresh_data_insufficient: "Insufficient data",
      refresh_complete: "Complete aggregation",
      refresh_partial_aggregation: "Partial aggregation",
      refreshFixture: "Offline update test",
      refreshVerified: "BSC Testnet · Verified data",
      refreshCheckpoint: "Verified block {block}",
      chartDataMode: "Chart data mode",
      syntheticMode: "Synthetic example",
      historicalMode: "Historical trade",
      historicalPrice: "Execution price",
      historicalSampleVolume: "Sample volume",
      historicalReceived: "Received",
      historicalTotalVolume: "Total volume",
      historicalUnknown: "Coverage unknown",
      historicalTradeTime: "Trade time (UTC)",
      historicalVerificationTime: "Verification time (UTC)",
      historicalSourceLabel: "Source",
      historicalSource: "BSC Testnet · Historical trade",
      historicalPartial: "Partial aggregation · 1 trade",
      historicalUnavailable: "Verified trade data is unavailable.",
      historicalReset: "Locate trade",
      historicalChartLabel: "Historical trade price point",
      historicalPanLeft: "Earlier time range",
      historicalPanRight: "Later time range",
      historicalKeyboardHelp: "Use Left and Right to pan, or plus and minus to zoom.",
      historicalOutside: "The sample trade is outside this time range.",
      historicalSourceDetail: "Flow · Block {block} · Alchemy",
      candleOpen: "Open",
      candleHigh: "High",
      candleLow: "Low",
      candleClose: "Close",
      candleVolume: "Volume",
      chartKeyboardHelp: "Use the arrow keys to inspect candles, Shift with arrow keys to pan, and plus or minus to zoom.",
      alignedVolume: "Volume aligned to candlestick time axis",
      volumeUnit: "Volume unit",
      asOfUtc: "Data timestamp (UTC)",
      previousCandleChange: "Change from previous candle close",
      selectPair: "Choose a pair",
      spotSwap: "Swap",
      sampleVolume: "Sample volume (tLQC)",
      marketDetails: "Market statistics and details",
      marketDetailsUnavailable: "Sample statistics are unavailable for this pair.",
      intervalUnavailable: "Sample chart unavailable for this interval. Select the 1m sample.",
      pairChartUnavailable: "Sample chart unavailable for this pair.",
      interval1m: "1m",
      interval3m: "3m",
      interval5m: "5m",
      interval15m: "15m",
      interval1h: "1h",
      interval1d: "1D",
      interval1w: "1W",
      interval1M: "1M",
      spotMarket: "Spot trading",
      spotNavigation: "Spot navigation",
      darkTheme: "Dark mode",
      tradeDirection: "Trade direction",
      sampleCandles: "Spot candlestick chart",
      routeDetails: "Route details",
      marketsSection: "Markets",
      tradeSection: "Trade",
      walletSection: "Wallet",
      homeIntro: "Find trading pairs and practice swapping tokens on BSC Testnet.",
      marketsIntro: "Search by token name or symbol and choose a trading pair.",
      tradeIntro: "Enter an amount to see the estimated amount received and fees.",
      walletIntro: "Connect your wallet to see token balances and recent swaps completed in this browser.",
      searchPair: "Search trading pairs",
      resetSearch: "Clear search",
      noSearchMatches: "No matches. Try a different term or clear your search.",
      noPairs: "No trading pairs are listed.",
      tradeRiskHelp: "A swap can fail if the price moves and the minimum received cannot be met. The network fee is paid separately and can apply even if a trade fails.",
      walletAssets: "Assets",
      walletHistory: "Swap history",
      walletConnectPrompt: "Connect a wallet to see balances and swap history.",
      assetsLoading: "Loading assets…",
      assetsReadFailed: "Some or all balances could not be loaded. Try again.",
      noAssets: "There are no tokens with a balance.",
      historyReadFailed: "Could not load swap history from this browser.",
      historyWriteFailed: "Could not save the completed swap in this browser.",
      noHistory: "No swaps have been completed in this browser.",
      quoteTestnetReady: "Testnet quote ready.",
      minimalRouter: "LQC minimal router",
      minimalTestnetMode: "Minimal testnet mode",
      singleRouter: "Single router",
      localPractice: "Local practice",
      swapTokens: "Swap tokens",
      quoteReadFailed: "Could not load the quote. Try again shortly.",
      backHome: 'Back to home', connectWallet: 'Connect wallet', favorite: 'Favorite', more: 'More',
      marketChart: 'Spot market chart', price: 'Testnet sample data · Not live', marketCap: 'Market cap', liquidity: 'Liquidity', volume24h: '24h volume', holders: 'Holders',
      charts: 'Charts', info: 'Info', data: 'Data', risk: 'Risk', routes: 'Routes', marketInfo: 'Market information', marketSearch: 'Search market', lpFee: 'LP Fee', route: 'Route', optimalPath: 'Optimal Path', chartIntervals: 'Chart intervals', moreIntervals: 'More⌄', chartType: 'Chart type', tradeSettings: 'Trade settings',
      accountInfo: 'Account information', myPositions: 'My positions', topTraders: 'Top traders', activities: 'Activities', lqcBalance: 'tLQC balance', unrealizedPnl: 'Unrealized PnL', holdings: 'Holdings', network: 'Network',
      buyLqc: 'Buy tLQC', sellLqc: 'Sell tLQC', closeOrder: 'Close order panel', slippageTolerance: 'Slippage tolerance', customSlippage: 'Custom slippage', sendToken: 'You pay', amountToSend: 'Amount to send', balance: 'Balance', flipTokens: 'Switch tokens', receiveToken: 'You receive', estimatedAmount: 'Estimated amount',
      minimumReceived: 'Minimum received', dexFee: 'DEX fee', quoteIncluded: 'Included in quote', estimatedGas: 'Estimated gas', priceImpact: 'Price impact', selectedDex: 'Selected DEX', splitRatio: 'Split ratio', alternativeRoute: 'Alternative route', executionReady: 'Execution readiness', executionStrategy: 'Execution strategy', proofStatus: 'Best Execution Proof', proofId: 'Proof ID', proofPending: 'Verify after quote', proofVerified: 'Verified · {count} candidates', proofUnavailable: 'Minimal Router mode · no proof', proofFailed: 'Proof verification failed · trade blocked', comparePending: 'Waiting to compare LQC Flow · PancakeSwap', singleRoute100: 'Single route 100%', showAfterQuote: 'Shown after quote', checkPending: 'Waiting for checks', singleQuoteFirst: 'Single route · quote first', deploymentPending: 'Trading activates after testnet deployment addresses are connected.',
      testnetWarning: 'Testnet MVP · Do not send real funds. Mainnet use is disabled until an independent security audit.', deploymentState: 'Awaiting deployment', buy: 'Buy', sell: 'Sell', quickTrade: 'Quick trade', selectToken: 'Select token', searchToken: 'Search name, symbol, or address', verifiedToken: 'Verified', noTokensFound: 'No listed tokens found.', close: 'Close', selectWallet: 'Select wallet', walletHelp: 'Choose a non-custodial wallet installed on this device or provided by the host app.', language: 'Language', korean: '한국어', english: 'English',
      walletNotFound: 'No installed non-custodial wallet was found. Check your wallet app or browser extension.', approveConnection: 'Approve the connection in your wallet.', switchNetwork: 'Switch network', walletDetected: 'Wallet detected. Switch to BSC Testnet to connect.', routerReady: 'Wallet connected · Router 2.0 ready', contractsPending: 'Wallet connected · waiting for testnet contracts', walletDisconnected: 'Wallet disconnected.', browserWallet: 'Browser wallet', nonCustodialWallet: 'Non-custodial wallet', contractsReady: 'Contracts configured. Connect your wallet.',
      singleRoute: 'Single route', quoteChecking: 'Checking quotes', routeChecking: 'Checking routes', executionChecking: 'Checking execution conditions', noExtraRoute: 'No additional route available', fallbackAvailable: '{name} · automatic requote available', splitStrategy: 'Router 2.0 · atomic split after gas', bestSingleStrategy: 'Router 2.0 · best single route after gas', oraclePendingStrategy: 'Gas oracle pending · safe single route', highImpact: 'Caution · price impact is at least 3%', readyGasVerified: 'Ready · gas verified', limitedOraclePending: 'Limited readiness · gas oracle pending', highImpactHelp: 'Price impact is high. Reduce the amount or review the alternative route.', preflightPassed: 'Pre-trade checks passed.', noValidRoute: 'No valid route', noFallbackRoute: 'No fallback route', unavailable: 'Unavailable', liquidityUnavailable: 'Liquidity for this pair could not be confirmed. Reduce the amount or select another token.', enterAmount: 'Enter an amount to send.', approveToken: 'Confirm {token} spending approval.', approvalComplete: 'Approval complete · refreshing price and route.', newApprovalRequired: 'The optimal route changed and requires approval for a new execution contract.', splitSubmitted: 'Router 2.0 split trade submitted.', tradeSubmitted: 'Router 2.0 trade submitted.', tradeComplete: '{side} trade completed.', pendingTransaction: 'An unconfirmed transaction exists. A new transaction was blocked.', networkPendingTransaction: 'The wallet has a pending transaction. New trades are blocked until it is confirmed or cancelled.', pendingCheckFailed: 'Pending transaction status could not be verified. A new trade was blocked for safety.', transactionStillPending: 'Transaction confirmation is delayed. Do not resubmit; check its status on BscScan.', unpropagatedTransactionCleared: 'The previous transaction was not propagated and its stale record was cleared. Refresh the quote and try again.', viewTransaction: 'View on BscScan', insufficientMaxGas: 'Not enough tBNB is available to reserve gas for a MAX trade.', invalidAmount: 'Enter an exact numeric amount. Negative values, exponent notation, and excess decimal places are not allowed.', invalidSlippage: 'Enter slippage between 0.1% and 5%.', incompatibleNativeTokens: 'BNB and WBNB cannot be selected together.',
      reviewAndRetry: 'Review status and retry', refreshQuote: 'Refresh quote', switchNetworkAction: 'Switch to BSC Testnet', retryAction: 'Try again', addTestGasAction: 'How to add tBNB', refreshingExpiredQuote: 'The quote changed. Refreshing the latest price automatically.', error_STALE_QUOTE: 'The displayed quote expired or the trade changed. Review the latest quote and submit again.',
      simulatingTrade: 'Simulating the trade before submission.', simulationPassed: 'Simulation passed · preparing wallet signature.', error_SIMULATION_FAILED: 'The preflight simulation predicts failure, so the trade was not submitted. Check the latest quote, balance, and approval.',
      error_USER_REJECTED: 'The transaction was cancelled in your wallet. Review the quote and try again when ready.', error_INSUFFICIENT_GAS: 'Not enough BNB for transaction gas. Add a small amount of tBNB and try again.', error_PRICE_MOVED: 'The price moved below the minimum received. Refresh the quote, review slippage, and try again.', error_NO_ROUTE: 'No executable liquidity route is available. Reduce the amount or select another pair.', error_RISK_BLOCKED: 'LQC risk controls blocked this trade. Check trade limits and token/DEX availability.', error_APPROVAL_REQUIRED: 'Token approval is incomplete. Complete approval and submit the swap again.', error_ROUTE_CHANGED: 'The optimal route changed during approval. Review the latest quote and submit again.', error_NETWORK_ERROR: 'BSC Testnet could not be reached. Switch your wallet to BSC Testnet.', error_UNKNOWN: 'The trade could not be executed. Check the latest quote and wallet status, then try again.'
    })
  });

  const storageKey = 'lqc-flow-locale';
  const catalog = window.LQCLocaleCatalog;
  const supported = Object.freeze(catalog.map(entry => entry.id));
  const entryFor = id => catalog.find(entry => entry.id === id);
  const deviceLanguages = () => navigator.languages?.length ? navigator.languages : [navigator.language];

  function resolveLocale(value) {
    try {
      const tag = new Intl.Locale(String(value || '').replaceAll('_', '-'));
      const id = tag.language === 'zh' ? 'zh-'+tag.maximize().script : tag.language;
      const entry = entryFor(id);
      if (entry) return {entry, format: tag.region ? tag.toString() : entry.region};
    } catch {}
    return null;
  }

  function browserLocale(choice) {
    const preferences = deviceLanguages().map(resolveLocale).filter(Boolean);
    if (!choice) return preferences[0] ?? resolveLocale('en');
    return preferences.find(pref => pref.entry.id === choice) ?? resolveLocale(choice);
  }

  let saved;
  try { saved = resolveLocale(localStorage.getItem(storageKey))?.entry.id; } catch {}
  let current = browserLocale(saved);

  function message(key) {
    const {entry} = current;
    if (entry.messages?.[key]) return {text:entry.messages[key], lang:entry.id};
    if (dictionaries[entry.id]?.[key]) return {text:dictionaries[entry.id][key], lang:entry.id};
    return {text:dictionaries.en[key] ?? key, lang:'en'};
  }

  const t = (key, values = {}) => String(message(key).text)
    .replace(/\{(\w+)\}/g, (_, name) => values[name] ?? `{${name}}`);
  const isolate = value => current.entry.dir === 'rtl' ? '\u2068'+value+'\u2069' : value;

  const formatters = new Map();
  function formatter(options = {}) {
    const key = JSON.stringify([current.format, options]);
    if (!formatters.has(key)) formatters.set(key, new Intl.NumberFormat(current.format, options));
    return formatters.get(key);
  }

  const number = (value, options) => formatter(options).format(value);

  // The integer and fractional digits are formatted separately to keep token
  // quantities exact even on engines that coerce Intl decimal strings to Number.
  function decimal(value) {
    const [whole, fraction, extra] = String(value).split('.');
    if (extra !== undefined || !/^\d+$/.test(whole) || (fraction !== undefined && !/^\d+$/.test(fraction))) return '—';
    const format = formatter();
    const integer = format.format(BigInt(whole));
    if (fraction === undefined) return integer;
    const separator = format.formatToParts(1.1).find(part => part.type === 'decimal').value;
    const digits = formatter({useGrouping:false});
    return integer + separator + [...fraction].map(digit => digits.format(Number(digit))).join('');
  }

  function amount(value, decimals, symbol) {
    if (value == null) return '—';
    const digits = value.toString().padStart(decimals + 1, '0');
    const whole = decimals ? digits.slice(0,-decimals) : digits;
    const fraction = decimals ? digits.slice(-decimals).replace(/0+$/, '') : '';
    return isolate(decimal(fraction ? whole+'.'+fraction : whole))+' '+isolate(symbol);
  }

  const date = (value, options) => new Intl.DateTimeFormat(current.format, options).format(value);

  function apply(root = document) {
    const {entry} = current;
    document.documentElement.lang = current.format;
    document.documentElement.dir = entry.dir;
    for (const node of root.querySelectorAll('[data-i18n]')) {
      const translated = message(node.dataset.i18n);
      node.textContent = translated.text;
      if (translated.lang !== entry.id) node.lang = translated.lang;
      else node.removeAttribute('lang');
    }
    for (const [key, attribute] of [['aria','aria-label'],['placeholder','placeholder'],['title','title']]) {
      root.querySelectorAll(`[data-i18n-${key}]`).forEach(node => node.setAttribute(attribute,t(node.getAttribute('data-i18n-'+key))));
    }
    for (const node of root.querySelectorAll('[data-locale-preview]')) {
      node.hidden = !entry.preview;
      node.querySelector('strong').textContent = entry.preview ? t('localePreview') : '';
    }
  }

  function notify() {
    apply();
    window.dispatchEvent(new CustomEvent('lqc:localechange', {detail:{locale:current.entry.id, formatLocale:current.format}}));
  }

  function setLocale(next) {
    const resolved = resolveLocale(next);
    if (next !== 'auto' && !resolved) return;
    saved = resolved?.entry.id;
    try {
      if (saved) localStorage.setItem(storageKey,saved);
      else localStorage.removeItem(storageKey);
    } catch {}
    current = browserLocale(saved);
    notify();
  }

  function bindSelect(select) {
    const automatic = new Option('Auto · 기기 설정', 'auto');
    select.replaceChildren(automatic,...catalog.map(entry => {
      const option = new Option(entry.name+(entry.preview ? ' · Preview' : ''),entry.id);
      option.lang = entry.id;
      option.dir = entry.dir;
      return option;
    }));
    const refresh = () => { select.value = saved ?? 'auto'; };
    select.addEventListener('change', () => setLocale(select.value));
    window.addEventListener('lqc:localechange',refresh);
    refresh();
  }

  window.addEventListener('languagechange', () => {
    current = browserLocale(saved);
    notify();
  });
  window.LQCI18N = Object.freeze({
    t, apply, setLocale, bindSelect, number, decimal, amount, date, isolate, supported,
    getLocale: () => current.entry.id,
    getFormatLocale: () => current.format,
    isPreview: () => current.entry.preview
  });
})();
