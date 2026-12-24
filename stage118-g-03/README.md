# 118-G-03 독립 감사 인계

`final-manifest.json`에 기존 BSC97 주소 43개와 감사 버전별 후보를 연결했습니다. 검증된 기존 190 PASS를 보존했고 Signed Intent Escrow 신규 환불 검사 1 PASS를 추가했습니다. 독립 감사 상태는 NOT_RUN, 운영 배포 상태는 BLOCKED입니다.

## 감사 후보와 배포 순서

- 기본 후보 24개는 Gasless 18개와 Creator Space 5개, Emergency Relay 1개입니다. Creator Space Adapter는 기존 Gasless Creator Adapter 슬롯을 대체하고 SpaceExecutionBatch 슬롯은 제거합니다. Emergency Relay는 기존 미배포 후보를 교체하며 예약 주소와 nonce 26을 유지합니다.
- 별도 Oracle 트랙에는 117-C Decoder, Consumer, Boundary, Session 4개가 있습니다. Oracle을 포함한 고정 후보는 28개입니다. 사용자별 Smart Account 인스턴스와 승인 조건에 따라 추가가 결정될 계약은 고정 수량에서 제외합니다.
- Gasless는 Account Factory·Policy·Native Price Guard·Service Registry → Sponsored Relay와 내부 생성 3개 → 서비스 Adapter → Adapter별 Registry/Policy 순서입니다. Creator Adapter는 전용 Vault 확정 이후, Launchpad Adapter는 승인된 판매 확인 이후, Futures Adapter는 공식 Session 인증 이후에만 배포 입력을 확정합니다.
- Creator는 전용 Vault·Finance Batch 주소를 예측한 뒤 Vault → Finance Batch → Spaces 순으로 준비합니다. Vault의 일회성 Gate 생성에는 Risk Batch의 사전 예측 주소와 호환 복구 권한이 필요합니다. Gate 생성 후 해당 Gate를 인수로 Risk Batch를 배포하고, Vault에 Spaces와 신규 Creator Adapter를 연결합니다. 02.1에서는 로컬 복구 픽스처를 사용했습니다. 운영 Emergency Relay에는 단일 Creator Gate 슬롯이 있으므로 기존 Gate와 신규 Space Gate의 복구 권한을 각각 확정해야 합니다. 이 역할 선택 전에는 운영 순서와 CREATE 주소를 승인할 수 없습니다.
- Emergency Relay는 DEX·Futures·Lending·Launchpad·Intent 대상 런타임과 권한을 검증한 뒤 예약 주소에서 배포합니다. 기존 Gate가 해당 주소를 guardian으로 삼는지 다시 대조합니다. Gate가 없는 경로는 영속 연결 없이도 개별 중단을 지원하며, 이후 Governance의 일회성 바인딩을 사용합니다. Creator Gate 슬롯 자리에 복수 Gate를 배정할 수 없습니다.
- Oracle은 Decoder와 Consumer → 강화 Boundary → Session → 비활성 시장 등록 순서입니다. 실제 공급자 패키지, 서명 정책, 구현 감시, 주소 및 생성자 인수 확인이 선행되어야 합니다.

## 검증과 경계

- 02 Creator 권한·자산 및 독립 RPC 복구 10 PASS, 02.1 실제 Relay·Adapter·Vault 6 PASS, 02.2 비용 예약 장부 4 PASS, 02.3 비용 지갑 4 PASS, 02.4 Relay 격리 3 PASS, 02.5 실제 서비스 4 PASS는 기존 결과입니다.
- 02.5는 레거시 Source Escrow의 환불과 신규 Hub의 호가 취소를 커버했습니다. 이번에는 실제 Signed Intent Escrow와 연결된 Hub를 신규 Relay로 중단한 뒤 저장된 원금의 소유자 취소·제3자 만료 실행·원수령인 반환·중복 차단을 검증했습니다. 정상 Hub 경로의 예치와 정산은 원자적이므로, 미결 예치는 Anvil에서 Hub 주소를 임시 가장해 준비했습니다.
- 외부 가격 인증은 공식 BTC/USD Dual Oracle와 운영 BNB/USD 및 토큰 가격 정책을 따로 확인합니다. Creator 레거시 계보·자산·미지급 의무는 외부 증거 대기 상태입니다. 실제 비용 지갑에 단일 승인·서명 경로를 강제하고 독립 운영 RPC를 구성하기 전에는 로컬 장부 결과를 운영 보장으로 확대하지 않습니다.
- 실행 승인은 Relay 권한과 Creator 재무·Risk·탈퇴 증명 역할, Launchpad 독립 승인자, 시장 활성화를 각각 다룹니다. Solver 실담보 역시 외부 재원에 의존합니다. 배포 입력과 최대 비용은 해당 선행 조건 이후 확정합니다.

## 파일 검증과 저장소 반영 범위

저장소 루트에서 `sha256sum -c stage118-g-03/SHA256SUMS`를 실행합니다. 아카이브에는 원본 경로를 유지한 소스·도구 설정·검증 증거·검토용 artifact가 들어 있습니다. Anvil 테스트 실행에는 설치된 Foundry, Node 22 이상, `dex` 아래 설치된 ethers 의존성이 필요합니다. 이 단계에서 실행한 테스트는 `bash stage118-g-03/test/run-local.sh`입니다.

`github-scope.json`은 Draft PR #461의 원격 변경 경로와 비교한 신규 반영 범위입니다. 검토용 ABI·바이트코드와 재현용 로컬 artifact는 감사 아카이브에 포함합니다. 실제 저장소 반영 시 기존 파일 매핑 및 의존 artifact 확보 경로를 함께 검토해야 합니다.
