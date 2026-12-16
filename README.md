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
이메일 회원가입·로그인·토큰 갱신·로그아웃·내 정보 조회는 [Auth/User API](docs/api/auth-user.md)를 참고하세요.
로컬 DB는 127.0.0.1:55432이며 setup은 다른 DB를 변경하지 않습니다.

- 이미지 분석 요청: `POST /api/analysis` (Bearer 인증 필수, multipart IMAGE/file)
- 실제 AI Provider 미연동 상태에서는 `503 / ANALYSIS503`을 반환합니다. Usage는 연동 TODO입니다.
- 계약과 미확정 정책: [Analysis API](./docs/api/analysis.md)
- 검증은 `npm run typecheck`, `npm run lint`, `npm run build`, `npm test -- --runInBand` 순서로 실행합니다. ESLint 9는 `src/**/*.ts`를 검사하고 `npm run lint:fix`로만 자동 수정합니다.
- 외부 AI를 호출하는 테스트는 기본적으로 건너뜁니다. [실제 AI 연동 조건](docs/AI-TEXT-INTEGRATION-E2E.md#실행-방법)을 참고하세요.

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

### Analysis POST: TEXT와 문자 캡처

직접 입력은 application/json의 `{"type":"TEXT","sourceType":"DIRECT","text":"분석할 메시지"}`로 요청합니다. 기존 JSON의 sourceType 생략은 DIRECT로 유지합니다. 문자 캡처는 multipart/form-data의 `type=TEXT`, `sourceType=SCREEN_CROP`, `file`로 전송하세요. 일반 이미지 생성·변조 분석은 sourceType 없이 `type=IMAGE`, `file`로 요청합니다.

`NODE_ENV=development`에서만 공통 RequestUserGuard가 development-user를 사용합니다. production 및 기타 환경에서는 POST에 JWT Bearer가 필요하며 sub로 저장합니다. 로그인·토큰 발급 기능은 제공하지 않습니다. 자세한 계약은 [POST TEXT/OCR](docs/API-POST-TEXT-OCR.md)을 참고하세요.
