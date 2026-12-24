# 118-I-01.3 실행 방법 (Linux x86_64 또는 WSL2)

기존 118-I-01.2 후보 8개 파일은 원본 그대로입니다. 인터넷 연결이 있는 검증 환경에서 공식 고정 바이너리를 SHA-512 / SHA-256 검증 후 임시 디렉터리에 설치합니다. 인터넷이 없는 경우 같은 고정 파일 3개를 보유한 디렉터리를 두 번째 인자로 제공할 수 있습니다. 실제 개인키나 RPC 주소는 사용하지 않습니다.

```bash
bash run-118-I-01.3.sh ./118-I-01.3-result
```

이미 검증용 다운로드가 있는 경우: `bash run-118-I-01.3.sh ./118-I-01.3-result /path/to/downloads` (파일명 lqc-forge-1.7.1.tgz, lqc-anvil-1.7.1.tgz, solc-0.8.30).

실행 대상: DualCreatorGateTest 9개, 두 신규 배포 계약의 runtime 및 constructor arguments 포함 initcode 크기. 원본에는 손대지 않으며, 고정 버전과 해시를 우회하지 않습니다. 결과 디렉터리의 input-integrity.log, install.log, build.log, forge-tests.json, forge-tests.stderr.log, result.json을 보존하세요. 실패하면 존재하는 로그만 보존하고 재시도/원격 업로드하지 마세요. JSON 포맷이 예상과 다르면 검증기는 실패합니다.

이 패키지의 test_verify_results.py 10건은 결과 판정기용 합성 자료 테스트입니다. 스마트 컨트랙트 실행 검증을 대신하지 않습니다. 현재 실제 실행은 도구 설치 DNS 실패로 중단됐습니다. 운영 배포 승인과는 무관합니다.
