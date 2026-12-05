# A-06.6 계약 연결 및 전환 조건

검토 순서이며 주소·역할 승인·배포자·nonce·가스와 실행 승인은 미확정이다. 계약 인벤토리에 ABI 함수, 생성자 인자, 저장 슬롯, 런타임 및 생성자 포함 initcode가 있다. V4·Relay는 Solidity 0.8.30, optimizer 200, viaIR, Shanghai로 로컬 컴파일했다. 나머지는 A-05.4.3 산출물을 재사용했다. 템플릿 크기 검증과 실제 배포 런타임 인증은 별개다.

| 순서 | 계약 또는 경계 | 생성 입력 및 배포 후 확인 |
|---|---|---|
| 0 | 기존 Legacy Vault·Gate | A-06.2의 런타임 및 Finance·Risk·Guardian 상태를 재사용한다. 독립 전수 대사, 확정 앵커, 토큰별 자산과 지급 의무, 등록 통제를 확보하기 전까지 상태 변경은 보류한다. |
| 1 | ServiceRevenueProof, ServiceRevenueLedger | 검증할 수익 원천·코드 해시·체인·증거 도메인·확정 깊이와 reporter·Finance를 지정한다. 실제 서비스 이벤트와 블록 증거를 확인하고 Ledger의 verifier를 승인된 코드 해시에 고정한다. |
| 2 | CreatorRevenueAllocation | Ledger·Governance·reviewer·Ledger 코드 해시를 지정한다. Ledger와의 상호 바인딩, 분배 정책·금액을 대조한다. |
| 3 | CreatorSpaceVault, 내부 CreatorObligationRegistry | Treasury·회차 지원 Finance·Activation Authority·Legacy Vault·독립 attestor를 지정한다. 내부 Registry의 Governance·reviewer·Legacy 바인딩을 확인한다. 레거시 crosswalk와 전환 인증 전까지 지급 비활성 상태를 유지한다. |
| 4 | CreatorSpaces v4 | 독립 Governance·accounting·신규 Vault·exit attestor를 지정한다. Vault 역참조·캠페인·등록 회차·운영자 역매핑을 검증한다. 실제 배포 주소는 미확인이다. |
| 5 | Guardian/Relay 및 신규 Gate | Relay는 Governance·비상 Guardian·대상 6개·Futures/Lending 시장 ID를 요구한다. 신규 Gate는 Vault·Risk·Guardian에 연결한다. Relay를 payout 미연결 상태로 구성했다면 일회성 bindPayout과 상호 검증이 필요하다. Legacy 예약 Guardian은 별도로 확인한다. Relay payout 슬롯은 하나다. |
| 6 | Finance·Risk·Executor 연결 | V3 Finance는 approvePayoutAtEpoch 회차를 바인딩해야 한다. 기존 SpaceFinanceBatch는 approvePayout을 호출하고 V3에서 거부된다. Risk permit과 독립 Executor의 최소 권한을 별도로 검증한다. |
| 별도 | V1 호환 Successor | 보존된 V1 ABI와 런타임을 참조한다. 운영용 Successor와 검증 실행문은 미확정이다. 전체 의무, 수신자·잔여자산, 기존 digest 폐기, Gate 회차, 수신·완료 및 실제 지급 보호를 검증한다. Space V3에는 V1 수신 ABI가 없다. |

실제 생성 및 연결에는 별도 승인, 확정 생성 영수증, 코드 해시, 생성자 입력, 권한·nonce 및 중단 상태 확인이 필요하다. 예약 Guardian에는 A-06.2의 확정 블록에서 코드가 없었다.
