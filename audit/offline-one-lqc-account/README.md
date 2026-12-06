# One LQC Account 오프라인 감사 후보

기준 HEAD는 `6d0b8c01488e7a174827719bb9f55f2c53c055b9`다. 이 도구는 저장소의 Smart Account 및 Factory 계약 소스와 함께 사용하는 합성 기록 대조 툴이다. Intent 연계와 복구 검증은 저장소의 기존 Signed Intent Hub 및 `audit/offline-intent-evidence/` 프로파일과 검증기를 재사용한다. Python 3 표준 라이브러리만 사용한다.

저장소 루트에서 아래 명령을 실행한다.

```sh
cd audit/offline-one-lqc-account
python3 -B account_review.py --repo ../.. fixtures/synthetic-account.json
python3 -B linkage.py --repo ../.. fixtures/synthetic-linkage.json
python3 -B recovery_review.py --repo ../.. fixtures/synthetic-role-history.json
```

| 도구 | 입력과 출력 |
|---|---|
| `account_review.py` | 체인·Factory·계정·런타임·연결 지갑·소유자·nonce·epoch가 결속된 스냅샷과 승인·잔액 캐시를 대조한다. 공급된 revision, 예측 주소와 배포 기록, 잔액 0·미확인·실패를 구분한다. |
| `linkage.py` | 계정 승인부터 경쟁 Intent·Quote·선정·Router·Receipt·Settlement까지의 기록을 연결한다. 계정 nonce·epoch, Intent nonce 및 Hub·Registry·Risk epoch를 분리한다. 이전 세션 캐시를 차단하면서 확인한 역사적 정산 참조를 유지한다. |
| `recovery_review.py` | 역할과 호출자, 서로 다른 블록의 연속 상태, 예약·취소·완료 및 소유권·epoch 전이를 대조한다. 기존 2일 조건은 합성 검사의 기준이다. 복구 정책 승인은 별도다. 미결 Intent를 취소하거나 정산으로 추정하지 않는다. |

PASS(0)는 합성 기록 대조, FAIL(1)은 기록 불일치, NOT_RUN(2)은 자료 누락, BLOCKED(3)은 지원 범위 밖의 입력 또는 조건 미충족이다. 합성 정산 참조는 잔액이나 평가액으로 사용하지 않는다. Gasless는 실행자·스폰서·비용·계정/스폰서 nonce·만료와 활성 epoch를 별도 정책으로 검증해야 한다.

Wallet·Portfolio 후보는 기존 공통 라이트·다크, 한국어·영어와 반응형 구조를 사용한다. 합성 공급자는 검토 환경에서만 주입한다. 패치의 기본 화면에는 계정 자료 공급자가 등록되어 있지 않으며 실제 연결에서는 신규 영역의 자료가 미확인으로 표시된다. 계정·체인 전환 이후 이전 조회 세대를 폐기하고, 연결 지갑과 Smart Account 잔액을 합산하지 않는다.

실제 ERC-1271 서명, 과거 계약 상태, 증명 및 체인 최종성은 NOT_RUN이다. ERC-4337은 지원 미확인이다. 실제 멀티체인 계정 동기화, 체인별 승인된 Factory·런타임·역할, 운영 복구 정책, 과거 상태 및 실서명 검증, Gasless 스폰서·실행자 정책은 운영 검토의 선행 조건이다. 실제 실행과 기존 운영 차단 조건은 BLOCKED다.
