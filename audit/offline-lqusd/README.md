# LQUSD 오프라인 감사 및 읽기 전용 조회

기준 HEAD `51068a1dfde447f8d4a3cdc831c032a54e90997e`. Python 3 표준 라이브러리와 저장소의 기존 One LQC Account 및 Cross-chain 감사기를 재사용한다. 검증은 명시적인 합성 자료에 한정한다.

```sh
cd audit/offline-lqusd
python3 -B lqusd_review.py --repo ../.. fixtures/synthetic-backing.json
python3 -B reserve_accounting.py --repo ../.. fixtures/synthetic-closing.json
python3 -B unified_balance.py --repo ../.. fixtures/synthetic-unified.json
python3 -B multichain_supply.py --repo ../.. fixtures/synthetic-multichain.json
python3 -B service_settlement.py --repo ../.. fixtures/synthetic-service-settlement.json
```

| 진입점 | 합성 대조 |
|---|---|
| `lqusd_review.py` | 잠금·발행 중복, 소각 후 미지급 청구, 출발지 환불과 목적지 효과 충돌, 제한 준비금·LQC 보안 준비금 제외를 대조한다. |
| `reserve_accounting.py` | 기초·변동 행을 직접 재생하고 독립 마감 명세와 비교한다. 기존 검증기의 결과는 읽지 않는다. 부분 상환 잔액을 보존하고 준비금 부족과 디페깅을 따로 판정한다. |
| `unified_balance.py` | 체인·토큰·보유자·블록과 세션을 결속한다. 중복 조회와 오래된 응답을 제외하고 0·미확인·실패를 구분한다. 잠긴 포지션과 실제 가용 관측을 분리한다. |
| `multichain_supply.py` | 독립 마감, 통합 조회, 양 체인 기록을 연결한다. 메시지 출발부터 수록된 증거를 요구한다. 기초 마감보다 먼저 전송을 시작한 메시지는 별도 이력 형식이 필요하다. |
| `service_settlement.py` | 서비스별 예상 이동을 별도 마감과 대조한다. 중복 청구·지급을 검출하고 Creator·Space 협업을 지급 권한과 분리한다. |

PASS(0)는 합성 기록 일치, FAIL(1)은 불일치, NOT_RUN(2)은 자료 누락, BLOCKED(3)은 미승인 조건 또는 실제 자료 입력이다. 실제 독립 준비금 증명·서명·최종성은 NOT_RUN이다. 실제 1:1 판정, 가격 환산, 발행·거래·소각·상환 및 운영은 BLOCKED다.

Wallet·Portfolio는 체인별 보유량과 가용량, 조회 전용 통합 소계, 비가용 포지션과 준비금 상태를 분리한다. Spot에는 LQUSD 발행·거래 미승인 및 USDT·USDC 향후 후보만 표시한다. 실제 데이터 공급자와 지급 기능을 연결하지 않았다. 토큰 간 가치 교환 및 USD 환산 경로가 없다.
