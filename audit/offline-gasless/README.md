# Gasless 오프라인 검증 후보

기준 커밋 `5d385b4705ecaab1aec3ab5adcc5983cdc0b9a36`. 합성 입력을 읽기 전용으로 대조한다. Python 3 표준 라이브러리만 사용하며, 저장소의 One LQC Account 감사기와 기존 Gasless 소스 및 검증 근거의 체크섬을 대조한다.

저장소에서 다음과 같이 실행한다.

```sh
cd audit/offline-gasless
python3 -B gasless_review.py --repo ../.. fixtures/synthetic-costs.json
python3 -B accounting_review.py --repo ../.. fixtures/synthetic-statement.json
python3 -B multichain_review.py --repo ../.. fixtures/synthetic-two-chain.json
```

| 진입점 | 검증 범위 |
|---|---|
| 거래 승인과 비용 | One LQC Account의 승인 문맥, 별도 계정 nonce·epoch, payer nonce 및 Intent nonce, 자비 가스 동의, 실제 비용 기록과 예약 해제의 합성 일치 검사 |
| 독립 회계 | 별도 마감 명세와 재생 장부, 일별 payer 예약과 가용 한도, 일반·긴급 월 이월, 내부 실행 실패와 외부 revert, payer 전용 비용 및 중복 차감 검사 |
| 멀티체인 | 체인·가스 자산·단위 및 거래/블록/영수증 참조, 일반 EVM 비용과 스폰서 장부 연결, 출발지·목적지 비용 분리 |

PASS(0)는 합성 기록 일치, FAIL(1)은 기록 불일치, NOT_RUN(2)은 근거 누락, BLOCKED(3)은 범위 밖 또는 미충족 조건이다. 실제 스폰서 재원, 운영 주체의 독립성, 실제 서명, 영수증 진위 및 각 체인의 최종성은 미검증이다. L2 비용의 구성 대조와 L2 스폰서 예산 승인 상태는 별개다. L2 스폰서 예산, 비EVM 비용 검증, USD·LQUSD 환산 및 실제 운영은 BLOCKED다.

Spot Swap·Wallet·Portfolio의 새 영역은 공급자 미등록 시 비용을 미확보로 표시한다. 운영 공급자와 지급 승인·전송 경로는 추가하지 않았다. 계정·체인·거래 문맥 전환 때 이전 응답을 폐기하며, 스폰서 미승인을 무료 거래로 표시하지 않는다. 예상 비용·확정 기록, 미확보·0, 스폰서·직접 부담을 구분한다. 기존 직접 Swap 실행과 독립적인 읽기 전용 표시다.

후속 운영 검증에는 체인·가스 자산·실행자·payer·스폰서·정산 담당자 승인, 독립 원시 거래·영수증·포함 증명·최종성, 스폰서 재원과 예산 및 별도 지급 동의가 필요하다. LQUSD 연동에는 승인된 토큰 주소·소수점 및 체인별 잔액 출처, 검증된 Oracle, 환산·반올림·정산·환불·중복 청구 방지 정책이 필요하다.
