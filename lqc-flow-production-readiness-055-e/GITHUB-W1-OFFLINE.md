# 055-E 오프라인 감사 자료

이 디렉터리의 도구와 매니페스트는 055-E 감사 릴리스에 귀속된다. Linux x86-64 호스트의 동적 라이브러리는 055-C `HOST-ABI.json`에 고정된 SHA-256과 일치해야 한다. `gate.py`는 런타임 및 봉인 입력의 무결성을 검사하고 로컬 시험 체크포인트의 상태 증명을 읽는다.

## 입력 준비

권한이 부여된 보존 자료에서 아래 두 아카이브를 제공받고 별도로 전달받은 신뢰 기준과 해시를 비교한다.

| 입력 | SHA-256 |
| --- | --- |
| 055-C `OFFLINE-RELEASE.tar.gz` | `b71d8638b9e5dae418383567fca7ac6402644b24cc58cffc8ebd58b11415a372` |
| 055-E `OFFLINE-OVERLAY.tar.gz` | `7890b5151ee8f2cd23c10474da4f505b62ccf5d3e57d0f2deae8bde0ae709210` |
| 055-E `RELEASE.json` | `b8775a95dbfb76c1cf9917788197b5553acf4641ce5df001b6c60ad6ec77e150` |

055-C 아카이브는 패키지 파일, npm 오프라인 캐시, Node, OpenSSL, Anvil, Go 및 BSC 기반 도구와 증명 입력을 담는다. 055-E 오버레이는 고정 검사기, 055-D 실행 바이너리·시험 자료, 055-E 증명 스크립트를 담는다. Git에서 보이는 검사기와 매니페스트는 검토용 사본이다. 실행 게이트는 오버레이와 입력 번들의 봉인 경로를 그대로 사용한다.

## 최소 로컬 감사

`/usr/bin/python3`, `/usr/bin/ldd` 및 승인된 호스트 ABI를 사용한다. Python은 `hashlib.file_digest`와 `tarfile.extractall(filter="data")`를 지원해야 한다. 055-E 복원 시 Node 22.24.0, OpenSSL 3.5.10, solc 0.8.30 및 패키지 버전을 검사한다. 작업 폴더는 사용자가 소유한 격리된 새 디렉터리를 사용한다.

`archive_c`와 `archive_e`는 승인된 로컬 아카이브 경로, `release_dir`는 이 파일이 들어 있는 Git 디렉터리, `work`는 새 빈 디렉터리다. 아래 예시는 Bash에서 실행한다.

```bash
set -euo pipefail
: "${archive_c:?}" "${archive_e:?}" "${release_dir:?}" "${work:?}"
release_pin=b8775a95dbfb76c1cf9917788197b5553acf4641ce5df001b6c60ad6ec77e150
sha256sum --strict --check <(printf '%s  %s\n' \
  b71d8638b9e5dae418383567fca7ac6402644b24cc58cffc8ebd58b11415a372 "$archive_c" \
  7890b5151ee8f2cd23c10474da4f505b62ccf5d3e57d0f2deae8bde0ae709210 "$archive_e" \
  "$release_pin" "$release_dir/RELEASE.json")
mkdir "$work/base" "$work/extension"
tar -xzf "$archive_c" -C "$work/base"
tar -xzf "$archive_e" -C "$work/extension"
bundle="$work/base/offline-inputs"
overlay="$work/extension/overlay"
/usr/bin/env -i /usr/bin/python3 "$release_dir/gate.py" restore \
  "$release_dir" "$overlay" "$bundle" "$work/runtime" --release-pin "$release_pin"
/usr/bin/env -i /usr/bin/python3 "$release_dir/gate.py" audit \
  "$release_dir" "$overlay" "$bundle" "$work/runtime" --release-pin "$release_pin"
```

이미 검증한 055-C 런타임이 있다면 복원 명령에 `--base-runtime <local-055c-runtime>`을 추가한다. 게이트는 그 런타임의 고정 매니페스트도 검사한다. 성공한 감사는 슬롯 0의 값 `42`, 계정 증명 노드 2개와 저장소 노드 1개를 반환한다.

`compat.py <055-C-directory> <055-D-directory> <retained-build-work>`는 055-D에서 보존한 `alpha/bin`, `final-a/prelink` 및 `candidate/bin`을 읽어 `/usr/bin/readelf`로 비교한다. 이 중간 산출물은 기존 검증 호스트에서 보존한다. 소스에서 재빌드할 때는 전체 봉인 055-E 릴리스의 `reproduce.sh`와 055-D 빌드 절차를 사용한다.

검증 로그에 사용한 입력과 결과의 해시를 기록한다. 같은 호스트의 복원과 별도 호스트의 재현 결과는 구별하여 기록한다. 이 흐름에는 운영 RPC나 거래 송신 단계가 없다.
