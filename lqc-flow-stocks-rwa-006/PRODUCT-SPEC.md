# RWA-006 제품 API·One LQC Account 명세

별도 격리 확장 화면. 이전 058 제품의 승인된 header, spot-theme, futures/one-account 스타일 및 058-P의 긴 금융 해시 줄바꿈 방식을 재사용했다. 기존 메뉴 및 UI의 원본 파일에는 수정하지 않았다. 화이트·민트 라이트와 기존 다크 테마를 사용하며 390px 화면에서는 한 열로 전환한다. 이전 Spot의 모바일 drawer 숨김 규칙과 충돌하지 않도록 RWA 패널 클래스를 별도 지정했다.

## 제품 API

| 경로 | 동작 |
|---|---|
| GET /api/account/screen | RWA 격리 확장 UI |
| POST /api/challenge, /api/login | 원래 Creator Hub 계정 인증 및 HttpOnly 세션 |
| GET /api/rwa/catalog | 15개 연구 후보, 4개 모의 활성 상품, 공급자 권리, 모의 시장/가격 |
| POST /api/rwa/quote | 기존 RWA003 Oracle/Risk/기업행위·공급자 견적 재검증, 실행 계획 |
| POST /api/account/prepare | 이전 제품 journal 준비 및 EIP-712 실행/별도 quota 승인 조건 결속 |
| POST /api/account/submit | 기존 step-up, QShield 두 서명, journal claim/seal/writeOnce, 위험 관제 최종 송신 검사 |
| POST /api/account/cancel | 미송신 승인 취소 및 nonce 재사용 차단 범위 |
| GET /api/rwa/orders | 소유자별 주문, 체결, Solver exposure, mock reservation, 상태 및 거래 해시 |
| GET /api/rwa/rights | 원래 모의 기업행위/청구권 조회 |
| GET /api/account/portfolio | 계보별 독립 증명 잔액, 모의 별도 projection, 공통 한도, 기존 실행 요청 |

체인 31337에서는 지갑이 별도 quota EIP-712 승인과 실제 RWA 실행 승인을 모두 서명한다. 두 하이브리드 서명을 하나의 JSON 요청에 전달할 수 있도록 요청 크기는 32KiB로 한정하며 각 5326바이트 증명 크기와 승인 도메인·키 해시를 검사한다. 기존 15초 견적 제한, 120초 가격 상한 및 RWA003 상품별 추가 조건을 유지한다.

## 거래 및 장부

동일한 가상 기초자산을 추종하는 모의 tracker certificate와 equity-linked note는 별도 자산 ID를 사용한다. 화면의 계약 유형과 조건은 모의 기술 데이터이며 실제 주식 소유권, 증권 발행 권리, 공급자 계약, 인가 또는 국가별 거래 자격은 확인되지 않았다. 화면 차트 및 등락률은 명시적으로 합성 샘플이며 공급자 실시간 가격 데이터는 사용하지 않는다. 연구 후보 및 국채·금 카테고리는 운영 비활성이다. LQUSD·USDC·USDT 모의 견적을 제공하며 실제 격리 실행 대표 경로는 TESTLQUSD와 별도 시험 주식 토큰으로 제한한다.

원본 RWA004 보호 계정과 RWA005 독립 영수증·quota 기술을 재사용한다. 기존 SolverRegistry, BondVault의 두 종류 시험 담보, IntentHub 정식 solver 및 executionBinding을 RWA006 신규 settlement 후보에 결속한다. Solver EIP-712 승인에 전체 주문·공급자 주문 ID·상품 ID·견적/가격/수수료 commitment·riskEpoch·nonce·deadline을 결속한다. 실제 거래 증거의 chain, emitter, intent/quote topics, 거래/영수증 trie index 및 root를 원래 독자 검증기로 확인한다. 기존 IntentHub의 원자적 escrow release 경로는 외부 공급자 체결에 연결하는 추가 어댑터 검증 대상이다.

체결 상태와 온체인 실행 상태, 독립 최종성 상태, 모의 정산 상태를 분리한다. 새로운 mock provider 응답 또는 정산에 오류가 발생하면 실제 송신 해시와 양쪽 예약을 보존하며 후속 proof 검증만 수행한다. 서비스 운영 승인·실제 공급자 권리 검증 전 운영 가용 자산은 0이다. 기존 One LQC Account의 계정 전환 및 journal scope 보호를 재사용하고 사용자별 별도 원장 및 체인/계보/보호 계정/자산 식별자로 중복 집계를 막는다.

## 검증과 복구 경계

Chromium은 기존 CDP 방식으로 격리 wallet fixture에 요청하며 실제 OpenSSL ML-DSA-65 및 ECDSA 승인 생성, 제품 API와 네이티브 Parlia 송신 경계를 거친다. 외부 요청을 차단하는 브라우저 설정과 CSP를 적용했다. 기존 확정 금융 거래를 재송신하지 않는다. 원래 시험의 모의 공급자 예약, 별도 비용 예약, 사용된/미사용 ticket과 오류 상태는 각 시도별 아카이브에 보존한다.

실제 공급자 연동·수탁·규제, 운영 Hub escrow 어댑터, 다양한 결제 자산의 실제 토큰 이동, 독립 호스트 및 운영 전환은 추가 검증 대상이다.
