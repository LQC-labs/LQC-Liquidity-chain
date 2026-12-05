# Cross-chain 오프라인 감사

Master 8·9·10 및 Cross-chain 14.2~14.6의 합성 대조 도구다. 자체 브리지나 운영 실행 경로를 추가하지 않는다. Python 3 표준 라이브러리와 인접 `offline-intent-evidence/capacity_evidence.py`를 사용한다. 용량 검증기의 기준 SHA-256을 확인하는 solver 및 settlement 모드는 두 감사 디렉터리가 함께 있는 저장소에서 실행한다. 추가 외부 패키지는 없다. 기존 Master 10의 Node 도구가 재사용하는 vendored ethers는 MIT이며 이번 도구에서는 로드하지 않는다.

이 디렉터리에서 실행한다.

```sh
python3 -B review.py message fixtures/settled.json
python3 -B review.py registry-model fixtures/synthetic-registry-model.json
python3 -B review.py adapter fixtures/synthetic-in-flight.json
python3 -B review.py solver fixtures/synthetic-competition.json
python3 -B review.py settlement fixtures/synthetic-settlement.json
```

| 모드 | 입력 및 대조 범위 |
|---|---|
| message | 주문, 예치, 발송, 전달, 수령, 실행 및 정산 또는 환불의 Intent digest·메시지 ID. 체인·계약·자산·수취인·토큰 단위와 최소 수령량을 대조한다. |
| registry-model | 등록부터 종료까지 권한과 조건이 결속된 가상 상태 전이. 승인 조건과 상태표는 디렉터리의 TSV를 사용한다. |
| adapter | message를 포함하는 발송 당시 승인·활성화 이력, Adapter ID·버전·정책, 경로, 자산과 위험 정책. 이력의 중단·격리·복구·종료 일관성을 대조한다. |
| solver | adapter 자료, 경쟁 견적, Assignment, 담보·예약·해제. 승인 이력과 Solver·Quote Hash를 결속하고 동일 자산 단위에서만 가용량과 예약을 대조한다. 위험조정 점수 정책은 승인 대기다. |
| settlement | solver 자료와 양 체인의 거래·영수증·헤더 참조, 블록 전역 및 영수증 내부 로그 인덱스, 합성 바이트 체크섬, 종결 시점 대사 및 Reporter 단일 갱신. 각 체인의 위치와 자산 단위를 독립적으로 대조한다. |

입력은 명시적 `source: SYNTHETIC` JSON이다. settlement에서는 `flow: COMPETITIVE_INTENT`를 요구한다. 실제 보존 기록과 직접 Swap은 합성 경쟁 Intent 결과에 합산하지 않는다. 출력의 `offlineConsistency.status`가 공통 판정이다. PASS(0)는 합성 대조 성공, FAIL(1)은 충돌 또는 형식 오류, NOT_RUN(2)은 필수 증거 누락, BLOCKED(3)는 미승인 또는 실행 조건 미충족을 나타낸다. 단계별 기존 출력은 `offlineConsistency.detail`에 있다. 목적지 성공과 출발지 환불의 충돌을 검출하며 목적지 미실행 및 종료 증거가 없는 환불은 차단한다. 단순 만료는 미실행 증거로 사용하지 않는다.

콘텐츠 SHA-256과 로그 위치 일치는 양 체인의 암호학적 포함 증명과 별도다. 양 체인 포함 증명·신뢰 앵커·정규성·최종성, 그리고 EOA·ERC-1271 실제 서명은 NOT_RUN이다. 운영 공급자, 체인, Solver, 역할 주소 및 위험 한도 승인은 범위 밖이다. 가격 의존 한도는 검증된 Oracle 승인 전까지 BLOCKED다. 부분 실행과 보정 정산은 별도 승인 정책을 필요로 한다. 실제 Cross-chain E2E, 동일 체인 BSC97 경쟁 Intent E2E 및 기존 운영 차단 조건은 BLOCKED다.
