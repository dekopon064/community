# 마치모아 1단계 로컬 검증 안내

기준 2026-12-12 KST · main c0c79ee · [DB 복원 자료](../supabase/recovery/README.md) · [예약과 PC의 실행 경계](scheduled-ai-boundary.md)

## 한 명이 확인할 순서

1. 깨끗한 별도 작업트리에서 실행한다. 기존 미커밋 작업이나 열린 편집 화면을 초기화하지 않는다. 실제 서비스 설정을 복사하지 않는다.
2. 매번 먼저 `npm run test:quick`을 실행하고 아래에서 바꾼 경로의 시험을 더한다. 운영 적용 검토 전에는 `npm run test:release`로 일곱 묶음을 순서대로 실행한다. 이 명령에 커밋, 푸시, 배포, 클라우드 작업, PC 실행기 재시작은 없다.
3. PASS는 시험한 경로의 통과다. 예약 경계의 RISK 출력과 아래 미해결 반례를 따로 보고한다. 이번 변경과 관련된 반례가 실패한 상태에서 해결 완료로 보고하지 않는다.

| 명령 | 범위 | 이 작업에서 확인한 값 |
|---|---|---|
| npm run test:quick | 로그인·관리자 읽기/쓰기 차단·가짜 DB 어댑터·검색·기본 수집 AI | 5개 명령. 검색 25, 필터 84, Python 48 |
| npm run test:content | 3개 수집원 한일 최종 본문·일정·번역·점검 및 저장 모형 | Python 131, 공개 표시 및 편집·저장 전달 3종 |
| npm run test:worker | PC 시작·권한·동시 클릭·응답 불명·고정 대상·진행 표시 | Python 57, JS 20 |
| npm run test:public | 홈·페이지 캐시·가짜 분석 이벤트·거주 숫자 입력 | 4개 명령 |
| npm run test:database | Docker PostgreSQL 17 독립 재생 2회, 10월 분류 전환, 9월 관리자 RPC 및 검수 SQL | 각각 133개 SQL·검토 테이블 91개, 전환 160, 관리자 46, 검수 저장 시험 통과 |
| npm run test:admin | 메모리 DB에서 새 합성 점검 기록 생성 후 헤드리스 Chrome | 1280px·360px 한일 표시, 개별·일괄·재점검, 실패 보존, 초안 분리, 이전 버전 차단, 조회·펼치기 무호출 |
| npm run test:static | ESLint, Next 경로 타입 생성, tsc, Next 프로덕션 빌드 | 오류 0, 기존 경고 10, 타입 통과, 39/39 |

위 묶음은 각각 실행해 확인했다. Python unittest 236건에 DB assertion 수나 브라우저 로그 줄 수를 더하지 않는다. 같은 테스트를 재실행한 횟수도 합산하지 않는다. 메모리 DB 시험은 운영 Supabase 인증·네트워크·실제 결제 모델을 검증하지 않는다.

## 준비와 실행

- 이 PC의 검증 조합은 Windows, Node 24.14.1, Python 3.13.3, PyJWT 2.15.1, Chrome, Docker Desktop Linux 엔진이다. 루트 package-lock과 requirements.txt에 맞는 독립 시험 환경을 쓰고 `python -c "import jwt, requests, supabase"`로 먼저 확인한다. 기본 Python에 jwt가 없으면 이미 준비된 가상 환경을 선택한다. 평소 실행기 환경을 업그레이드하지 않는다.
- 아직 준비되지 않은 PC에 한해 의존성 준비가 필요하다. 루트에서 `npm ci --ignore-scripts --no-audit --no-fund`, `npm ci --prefix scripts/test-tools --ignore-scripts --no-audit --no-fund`를 사용한다. 캐시가 있으면 --offline을 추가할 수 있다. 시험 전용 Playwright Core와 PGlite는 별도 잠금 파일로 고정했다. 로컬 브라우저를 사용한다.
- Docker 이미지와 로컬 엔진 주소는 복원 안내를 참조한다. 명령이 임의로 Docker를 시작하거나 이미지를 받지 않는다. 기본 로컬 컨텍스트에서 실행하고 다른 엔진으로 연결되는 환경 변수는 두지 않는다.
- 루트의 dotenv 설정 파일이 있는 경우 중단한다. 이때 기존 파일을 지우지 말고 깨끗한 별도 경로를 이용한다. 자식 프로세스에는 허용한 환경 변수만 전달한다. 빌드는 합성 공개값과 루프백 주소를 사용하므로 빌드 산출물을 배포하지 않는다. 기존 PC 실행기나 열려 있는 브라우저 탭에 접속하지 않는다.

```powershell
$env:TEST_BROWSER_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm run test:release -- --list
npm run test:quick
# 전체 확인 시 아래 한 줄로 각 그룹을 다시 실행
npm run test:release
```

실제 실행 목록은 [regression.py](../scripts/regression.py)에 한 번만 정의한다. 첫 실패 시 종료 코드가 0이 아니며 남은 명령은 미실행이다. 실패 그룹부터 독립적으로 다시 확인한다. 서버 포트 충돌이 나면 기존 프로세스를 종료하지 않는다. Chrome·PostgreSQL 또는 패키지 누락을 SKIP이나 PASS로 세지 않는다. 기존 requests 의존성 조합 경고와 Node의 모듈 형식 경고가 관찰됐다. 검증 과정에서 앱 의존성·모듈 설정은 바꾸지 않았다.

## 미해결 반례

`python -B scripts/pending_editorial_cases.py`는 이전 종합 점검의 반례를 바람직한 동작으로 단언하는 독립 진단이다. 현재 **5건 실패**이며 test:release의 통과 수에 포함하지 않는다. 문구 생성이나 판정 구현은 이번 범위 밖이다.

- 주말에만 불이 켜진다는 일본어 안내로 일반 관람 대상 복원 지적이 살아난다.
- 학생만 관람 가능하다는 합성 제한과 공식 일반 대상이 충돌해도 복원 지적이 사라진다. 후속 수정은 충돌을 알리고 상충하는 문구를 함께 삽입하지 않는지 확인한다.
- 휴무일, 입장 가능 시각, 사전 공연을 각각 먼저 쓰면 운영 시간이 두 번 표시된다. 먼저 쓴 정보도 보존해야 한다.

후속 수정 시 해결된 반례를 필수 회귀 묶음으로 옮긴다. 그 전까지 해당 콘텐츠 검토에서는 관람 대상과 전체 운영 시간을 사람이 원문과 대조한다.
