# Dundeuni Backend

스마트폰 사용 중 발견한 의심 이미지·문자·URL을 검사하고, AI 생성·변조 가능성과 사기 위험을 별도로 분석해 대응 방법을 제공하는 디지털 안전 서비스 **든든이**의 백엔드입니다.

```text
의심 콘텐츠 발견 → 플로팅 버튼 실행 → 입력 수집·분류 → 분석 요청
→ AI 생성·변조 가능성 + 사기 위험 분석 → 근거·대응 방법 제공
```

## 기본 구조

```text
src/
├── common/             공통 응답, 예외, 인증 기반, Health check
├── config/             환경별 설정
├── domains/
│   ├── auth/           인증·사용자
│   ├── analysis/       이미지·텍스트·URL 검사와 AI 서버 연동
│   ├── family/         가족 연결·위험 결과 공유
│   ├── safety-guide/   대응 방법·신고·상담 기관 안내
│   ├── notification/   위험·분석 결과 알림
│   └── quiz/           AI·피싱 판별 학습
└── prisma/             Prisma client와 database module
docs/api/               Swagger 미러 API 문서
.github/                이슈, PR 템플릿과 라벨 정의
```

## 기술 스택

- NestJS, TypeScript, PostgreSQL, Prisma
- JWT Access Token + 회전형 Refresh Token (소셜 OAuth2는 후속 구현)
- Swagger, class-validator / class-transformer
- REST 기반 AI 서버 연동, FCM, S3 호환 Object Storage
- Docker / Docker Compose

Redis/BullMQ는 분석 요청의 비동기 처리가 실제로 필요해질 때 도입을 검토합니다.

## 시작하기

```bash
npm ci
# Docker Desktop 실행 후 전용 로컬 DB·비밀값·migration 준비
npm run local:setup
npm run start:dev
```

- Health check: `GET http://localhost:3000/api/health`
- Swagger: `http://localhost:3000/api/docs`

Auth와 Analysis의 Prisma schema와 migration이 포함되어 있습니다.
회원가입·비밀번호 재설정용 이메일 인증번호 발송·확인, 카카오·구글 및 로컬 회원가입·로그인·토큰 갱신·로그아웃·내 정보 조회는 [Auth/User API](docs/api/auth-user.md)를 참고하세요.
로컬 DB는 127.0.0.1:55432이며 setup은 다른 DB를 변경하지 않습니다.

- 이미지 분석 요청: `POST /api/analysis` (Bearer 인증 필수, multipart IMAGE/file)
- 실제 AI Provider 미연동 상태에서는 `503 / ANALYSIS503`을 반환합니다. Usage는 연동 TODO입니다.
- 계약과 미확정 정책: [Analysis API](./docs/api/analysis.md)
- 검증은 `npm run typecheck`, `npm run lint`, `npm run build`, `npm test -- --runInBand` 순서로 실행합니다. ESLint 9는 `src/**/*.ts`를 검사하고 `npm run lint:fix`로만 자동 수정합니다.
- 외부 AI를 호출하는 테스트는 기본적으로 건너뜁니다. [실제 AI 연동 조건](docs/AI-TEXT-INTEGRATION-E2E.md#실행-방법)을 참고하세요.

로컬 이메일은 Mailpit(`http://localhost:8025`)에서 확인합니다. 기존 `.env`에 SMTP 설정을 추가하고 신규 migration을 적용해야 합니다. [로컬 이메일 테스트 방법](docs/api/auth-user.md#로컬에서-메일-확인)을 참고하세요.

## 협업

- 협업 규칙: [GIT_CONVENTION.md](./GIT_CONVENTION.md)
- 라벨 가이드: [.github/LABELS_GUIDE.md](./.github/LABELS_GUIDE.md)
- API 문서: [docs/api](./docs/api/README.md)

```text
main: 배포·데모 기준
dev: 개발 통합
feature/*, fix/*, chore/*, docs/*, refactor/*: dev를 대상으로 PR
```

## MVP 범위

P0은 회원가입·로그인, 사용자 프로필, 이미지·텍스트·URL 검사, 분석 결과·기록 조회, 위험 단계와 판단 근거, 상황별 대응 가이드입니다.

전화번호·QR 검사, 가족 연결·공유, FCM 알림과 퀴즈는 P1이며, 영상·통화 분석은 후속 확장 범위입니다.

### 검사 자료 보관

[마이그레이션 및 FE 연동 안내](docs/api/history-material.md)를 참고하세요. 새 검사 자료는 요청별 동의가 있을 때만 저장합니다. 사진은 선택한 입력의 WebP 축소본을, 문자는 마스킹된 본문을 보관합니다.

### Analysis POST: TEXT와 문자 캡처

직접 입력은 application/json의 `{"type":"TEXT","sourceType":"DIRECT","text":"분석할 메시지"}`로 요청합니다. 기존 JSON의 sourceType 생략은 DIRECT로 유지합니다. 문자 캡처는 multipart/form-data의 `type=TEXT`, `sourceType=SCREEN_CROP`, `file`로 전송하세요. 일반 이미지 생성·변조 분석은 sourceType 없이 `type=IMAGE`, `file`로 요청합니다.

TEXT와 문자 캡처에는 모든 환경에서 로그인한 사용자의 Bearer JWT와 활성 DB 세션이 필요합니다. `TEXT_AI_PROVIDER=http`이면 캡처의 문자를 Gemini로 추출한 후 직접 입력과 동일하게 `AI_SERVICE_BASE_URL`의 `POST /internal/v1/text-analyses`에 JSON으로 전달합니다. 이미지 분석 전용 서버의 상태 확인만으로 텍스트 API 지원을 판단할 수 없습니다.

문자 캡처에는 기존 `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_TIMEOUT_MS`를 사용합니다. 이미지 요약 활성화 설정과 독립적으로 동작합니다. 일반 IMAGE 요청에는 자동 OCR을 추가하지 않습니다. [요청 형식과 데이터 보관 정책](docs/API-POST-TEXT-OCR.md)을 확인하세요.

### STRIDE와 이미지 재검사

먼저 `20261216010000_image_model_recheck` 마이그레이션을 적용하고 Prisma Client를 생성한다. 기존 행의 `recheck`는 NULL이며 재검사 설정을 바꿔도 과거 판정은 유지된다.

- 기본값은 `DUNDEUNI_RECHECK=0`이다. 1차 STRIDE 판정은 이 설정과 무관하게 지원한다.
- AI 서버에서 재검사를 별도로 활성화한다. BE에는 승인된 정책의 SHA-256을 소문자 16진수 64자리로 `DUNDEUNI_RECHECK_POLICY_SHA256`에 설정하고 `DUNDEUNI_RECHECK=1`로 재시작한다. 예시 응답의 테스트 해시는 사용하지 않는다.
- 기존 multipart에 필드를 추가하지 않는다. 활성화하면 요청 시작부터 15초와 `AI_REQUEST_TIMEOUT_MS` 중 짧은 시간을 적용한다. 응답이 도착하지 않으면 기존 분석 오류로 처리한다. 응답 내 후속 단계만 중단되면 경고가 없는 해당 축을 미확정으로 표시한다.
- 같은 `analysisId`의 `AnalysisTrace` 로그에서 `IMAGE_AI_BUDGET`으로 마감 시각과 남은 시간을 확인한다. `IMAGE_PROCESS_FAILED`의 `failureKind=TIMEOUT`은 BE가 AI 요청을 시간 초과로 종료한 경우다.
- AI가 응답한 경우 `IMAGE_RECHECK_STAGE`에서 모델별 상태와 `elapsedMs`를 확인한다. `IMAGE_RECHECK`의 `primaryDisplayScore`, `finalDisplayScore`, `nullReason`으로 최초 점수와 최종 점수를 비교한다. `RECHECK_TIMEOUT`은 단계 시간 초과, `RECHECK_NO_BUDGET`은 남은 시간 부족, `RECHECK_MISSING`은 응답 누락, `POLICY_HASH_MISMATCH`는 정책 해시 불일치로 판정 적용이 거부된 경우다. `IMAGE_DETAIL_SCORE`에서 상세 조회 시 반환하는 점수를 확인한다.
- 정책 해시가 없거나 다르면 후속 WARNING과 CLEAR를 신뢰하지 않는다. AI 서버가 재검사 근거를 보내지 않아도 1차 경고는 유지하며 무경고는 미확정으로 처리한다.

[이미지 분석 API의 판정 및 저장 규칙](docs/api/analysis.md#이미지-재검사)

## QA 통합 기능

- `npm run db:migrate`는 기존 `prisma:migrate`와 같은 배포 명령이다. Railway는 배포 전 이 명령을 실행하고 `/api/health`를 검사한다. 컨테이너에서 외부 연결을 받으려면 서비스 변수에 `HOST=0.0.0.0`을 지정한다. 로컬 기본 바인딩은 루프백이다.
- [검사 기록과 전화번호 조회](docs/api/qa-history.md)는 유효한 DB 세션을 요구한다. 사용자별 전화번호 조회 한도는 UTC 일 기준 기본 10회다.
- [기록 만료 처리](docs/api/analysis-expiry.md)는 서버 시작 시 실행된다. 기존 만료일을 소급 변경하지 않는다. 배포 전 대상 DB와 보관 정책을 확인한다.
- [중단된 분석 요청 복구](docs/api/idempotency-recovery.md)는 같은 키로 외부 분석을 반복하지 않는다.

소셜 로그인: `POST /api/auth/kakao`, `POST /api/auth/google`. 개발자 앱 등록 후 `.env`의 `KAKAO_APP_ID`(숫자)와 `GOOGLE_CLIENT_IDS`(Web OAuth Client ID)를 설정합니다. 이메일 미제공 소셜 계정은 `user.email=null`이므로 앱에서 null을 처리해야 합니다. [설정 및 요청 예시](docs/api/auth-user.md#카카오구글-로그인)를 참고하세요.
