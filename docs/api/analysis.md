# Analysis API

분석 유형은 `IMAGE`, `TEXT`, `URL`을 P0으로 우선 지원합니다. `VIDEO`, `PHONE`, `QR`은 P1 이후 별도 이슈로 확장합니다.

AI 생성·변조 가능성과 사기 위험은 하나의 점수로 합치지 않고 별도 결과와 판단 근거를 반환합니다.

## POST /api/analysis — IMAGE

분석 요청은 AuthSessionGuard로 로그인한 사용자와 DB 세션을 검증한다. 개발 환경에서도 인증 헤더가 없으면 이미지 처리 전에 401 AUTH401을 반환한다.
`Authorization: Bearer <accessToken>`이 필수이며 사용자 ID는 검증한 토큰에서 가져온다.
토큰 발급 방법은 [Auth/User API](auth-user.md)를 참고한다.

요청은 `multipart/form-data`이며 필드는 `type=IMAGE`, `file`이다.
P0 `AnalysisType`은 IMAGE/TEXT/URL이다. IMAGE는 multipart, TEXT는 JSON을 지원하며 URL은 400으로 거부한다.
TEXT 요청·응답은 문서 하단 Issue #13 절을 따른다.
JPEG(`image/jpeg`, `.jpg`/`.jpeg`)와 PNG(`image/png`, `.png`)만 허용한다.
MIME, 확장자, 파일 시그니처 및 크기를 확인한다. sharp 전체 이미지 디코딩 검증도 저장·Provider 호출 전에 수행한다.
`ANALYSIS_MAX_FILE_BYTES`로 상한을 설정한다. `.env.example`의 10 MiB는 개발 제안값이며 운영 정책 확정이 필요하다.

```bash
curl -X POST http://localhost:3000/api/analysis \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -F 'type=IMAGE' -F 'file=@sample.png'
```

### 처리 및 응답

type/파일 검증 → Analysis(QUEUED) 생성
→ Usage 예약 연동 지점 → ANALYZING → Provider 호출/검증 → 모델별 결과·최종 상태 트랜잭션 저장
→ 원본 메모리 정리 → 응답.

각 요청은 Provider 실행과 결과 저장을 기다리는 구조다. 성공 HTTP 상태는 요청 계약에 맞춰 202를 사용한다.
같은 이미지를 다시 보내도 매번 새 분석 요청으로 처리한다.
이미지 분석은 동기 처리한다. Gemini 요약은 별도 DB 작업 큐/Worker로 비동기 처리하며, 분석 상세 GET은 아래 #89 계약을 따른다.

```json
{
  "isSuccess": true,
  "code": "ANALYSIS202",
  "message": "분석 요청 생성에 성공했습니다.",
  "result": {
    "analysisId": "<uuid>",
    "type": "IMAGE",
    "status": "COMPLETED",
    "aiGenerationScore": 82.4,
    "aiRiskLevel": "CAUTION",
    "reasons": [
      { "description": "AI 생성·변조 가능성과 관련된 특징이 감지되었습니다." }
    ],
    "modelVersion": "<provider-model-version>",
    "errorCode": null,
    "createdAt": "2026-10-04T00:00:00.000Z",
    "completedAt": "2026-10-04T00:00:01.000Z",
    "expiresAt": "2026-10-05T00:00:00.000Z"
  }
}
```

이 예시는 레거시 응답 계약 설명용이다. 개발 Mock의 현재 값은 아래 Issue #6 절을 따른다. 운영에서는 Mock을 금지한다.
실제 Provider 미연동 시 FAILED 저장 후 HTTP 503 / ANALYSIS503을 반환한다.
`aiGenerationScore`는 0~100의 AI 생성·변조 가능성으로 사기/피싱 확률과 분리한다.
`aiRiskLevel`은 Provider의 문자열이며 enum/점수별 경계는 계약 확정 TODO다.
확정적인 AI 여부 판정, fraudScore, totalScore는 생성하지 않는다.
`reasons`는 description 배열이며, 별도 category가 명세에 없으므로 만들지 않는다.
Provider가 추가 필드를 반환해도 정의된 결과 필드와 근거의 description만 저장·반환한다.
status는 QUEUED/ANALYZING/COMPLETED/FAILED이다.
점수·위험 수준·근거·모델 버전·errorCode·completedAt은 처리 상태에 따라 nullable이다.

### 오류

공통 형식: `{ "isSuccess": false, "code": "COMMON400", "message": "...", "result": null }`.
Auth 및 Analysis Controller에 공통 필터를 적용하고 기존 Health 응답은 유지한다.

| HTTP | code        | 상황                                                |
| ---- | ----------- | --------------------------------------------------- |
| 401  | AUTH401     | 토큰 오류 또는 폐기·만료된 세션 |
| 400  | COMMON400   | type/file 누락, IMAGE 이외의 type, 잘못된 multipart |
| 413  | COMMON413   | 크기 초과                                           |
| 415  | COMMON415   | MIME/확장자/시그니처 불일치                         |
| 429  | USAGE429    | 이용량 초과 (Usage 연동 후 실제 적용)               |
| 503  | ANALYSIS503 | Provider 미연동/장애/잘못된 결과/타임아웃/모두 실패 |
| 500  | COMMON500   | DB 저장 실패, 내부 오류, 정책/인증 설정 누락        |

### DB·개인정보

클라이언트의 `Idempotency-Key` 헤더는 사용하지 않는다. 재전송도 별도의 분석 요청으로 처리한다.
분석 요청은 id 기본키로 구분한다. idempotencyKey 컬럼과 사용자/키 복합 UNIQUE는 제거했다.
IMAGE 유형+MIME+이미지 바이트 SHA-256을 requestHash로 저장하지만 중복 요청 비교에는 사용하지 않는다.
결과를 저장하는 DB 장애가 계속되거나 프로세스가 종료되면 QUEUED/ANALYZING 상태가 남을 수 있다.
해당 상태의 복구 작업은 작업 큐/재시도 정책과 함께 후속 구현한다.

원본 이미지와 파일 이름은 DB/디스크에 저장하지 않는다. 메모리 버퍼는 성공·실패·검증 실패 후 정리한다.
검증 이전 multer 거부 시 버퍼는 요청 종료 후 해제된다. 이미지/토큰/민감정보를 로그에 출력하지 않는다.
인증된 요청은 실제 사용자 ID로 저장한다. 기존 development-user 기록은 유지하며 새 사용자에게 자동 귀속하지 않는다. 기존 행 호환을 위해 분석 테이블에 사용자 FK는 추가하지 않았다.
분석 근거는 최소 데이터로 JSON에 저장하며 실제 Provider가 원본 개인정보를 근거에 재출력하지 않도록 계약을 확정해야 한다.
`ANALYSIS_RETENTION_SECONDS`로 expiresAt을 기록한다. 개발 예시 24시간은 확정 정책이 아니다.
자동 삭제, 기록 저장 동의은 미구현이며 운영 전 확정이 필요하다. expiresAt 경과 자체가 재분석/차감을 유발하지 않는다.

### 연동 TODO

- `IMAGE_ANALYSIS_PROVIDER`: 개발 Mock은 구현. 실제 HTTP AI Provider는 후속 구현.
- `AnalysisUsageService`: IMAGE 1회 예약/차감. analysisId 기준 중복 방지와 실패 복구를 실제 Usage 시스템에 연결. 현재 차감 없음.
- 실제 Usage와 Analysis 간 원자성/실패 복구 정책 확정. 구독 시스템은 이번 범위에서 구현하지 않음.
- aiRiskLevel enum, 인증 issuer/audience, 파일 크기, 기록 동의·보관·삭제 정책 확정.
- TEXT/URL 분석은 후속 구현. GET /api/analysis/{analysisId}는 아래 #89 계약을 따른다.
- TEXT AI 연동은 #96, URL 분석과 GET /api/analysis/{analysisId}는 후속 구현.

### 설치/검증

```bash
npm install
cp .env.example .env
# JWT_ACCESS_SECRET을 안전한 실제 값으로 설정하고 DATABASE_URL 확인
npm run prisma:generate
npm run prisma:migrate
npm run build
npm run typecheck
npm test -- --runInBand
```

API 통합 테스트는 Nest/multipart/Swagger를 실제 실행하고 Repository/Provider/Usage를 테스트 대역으로 교체한다.
실제 PostgreSQL 통합 및 실제 AI Provider 테스트와는 구분한다.

## BE→AI 내부 API v1 데이터 구조 준비

대상 내부 엔드포인트는 `POST /internal/v1/image-analyses`이다. 실제 HTTP 호출은 아직 구현하지 않았다.
`image-analysis-v1.dto.ts`에 AI wire 타입과 BE 공개 projection 타입을 분리하고,
`ImageAnalysisService.validateV1Response`에 알려진 계약 규칙 검증 진입점을 마련했다.
기존 `POST /api/analysis` 요청·응답·HTTP 상태·파일 검증은 유지한다.
이 v1 구조 준비 단계에서는 GET 상세 조회를 추가하지 않았다. 이후 #89 구현은 아래 절을 따른다. 멱등성 키는 이전 제거 상태를 유지한다.
Swagger components에 새 projection을 등록했지만 현재 POST 응답에 이를 추가하지 않는다.

### 상태와 저장 구조

- BE 작업 상태: 기존 QUEUED/ANALYZING/COMPLETED/FAILED 유지.
- AI 집계 상태: 별도 nullable `Analysis.imageResultStatus`에 COMPLETED/PARTIAL_FAILED/FAILED 저장.
- 모델 실행 상태: 별도 `AnalysisModelResult.status`에 SUCCEEDED/FAILED 저장.
- 판정은 실행 상태와 별개이며 INCONCLUSIVE 허용.
- 기존 aiGenerationScore/aiRiskLevel/reasons/modelVersion/errorCode는 유지한다. 새 점수를 합산하거나 기존 위험 단계로 임의 변환하지 않는다.
- `analysis_model_results`는 Analysis와 FK/Cascade 관계, `(analysisId, kind)` UNIQUE로 generation/manipulation 결과를 구분한다.
- 모델별 상태/정수 표시 점수/판정/근거/한계/모델·정책 버전/오류 코드/nullable retryable 저장.
- 별도 테이블을 선택한 이유: 모델별 독립 갱신, UNIQUE/FK/점수 CHECK 및 트랜잭션 무결성을 적용하기 위해서다. 근거는 기존 BE description 배열을 JSON으로 저장한다.
- rawScore, analysisImage, 원본/crop, localization PNG/base64, error 원문은 신규 저장 whitelist에서 제외한다.
- requestHash/expiresAt 및 원본 버퍼 정리 정책은 유지한다. 자동 TTL 삭제는 기존에도 미구현이다.

### Repository 재사용 메서드

- `saveModelResults(analysisId, result)`: AI wire 객체가 아닌 BE 정규화 projection을 받는다. 모델 upsert와 집계 상태를 트랜잭션으로 저장한다. null 모델은 upsert하지 않아 기존 결과를 유지한다.
- `findWithModelResults(id)`: 기존 메타데이터/레거시 결과와 모델별 결과·요약 필드 조회. #89 GET API에서 재사용하며 기존 사용자 정책·소유권·만료를 확인한 뒤 공개 DTO로 변환한다.
- imageResultStatus는 최근 전달한 AI 응답의 집계 상태이고 modelResults에는 이전 요청에서 보존된 모델 결과도 있을 수 있다. 재시도·다중 실행 집계 정책은 추후 합의한다.
- `saveSummary(id, value)`: null(미생성), PENDING(작업 시작), COMPLETED, FAILED를 구분한다. Gemini 호출/자동 요약/큐/재시도는 구현하지 않았다.
- Mock 흐름에서 부분 성공은 BE COMPLETED + AI PARTIAL_FAILED, 모두 실패는 BE FAILED + AI FAILED로 저장한다.

### Migration

`20261012000000_image_analysis_v1`은 enum/모델별 테이블과 nullable 필드를 추가한다.
기존 데이터 삭제/초기화 없음. 신규 요약 필드는 모두 null이며 PENDING을 일괄 부여하지 않는다.
운영 DB에는 직접 적용하지 않았다. 이전 멱등성 키 삭제 migration은 별도 변경으로 유지한다.

### AI팀과 합의가 필요한 항목

- contractVersion의 정확한 리터럴, sourceType와 requestedModels enum 및 선택자→모델 대응.
- elementId의 타입과 null 허용 여부.
- analysisImage, rawScore, reasons, limitations, error의 실제 중첩 구조/필수·nullable 필드.
- localization PNG_BASE64 discriminator/PNG 필드명·크기·좌표·인코딩 및 수명.
- 실패 모델에서 decision/버전 필드가 항상 존재하는지 여부.
- retryable의 실제 위치·필드명. 미확정이면 null로 보존한다.
- 근거·한계 wire 데이터에서 BE 공개 projection으로의 명시적 변환.
- aiRiskLevel 매핑, 미요청 모델 판별, requestId/analysisId 연계 검증과 부분 성공 후 BE 상태 전이.

미확정 wire 필드는 unknown/TODO로 표시했다. 현재 validator는 알려진 필수 키·상태·점수·오류 일치·generation localization=null 규칙을 검증하는 준비 단계이며, 완전한 AI 계약 검증은 아니다.

### 검증

- 기존 POST 호환성 및 Provider 실패 처리 테스트.
- 두 모델 성공/부분 성공/모두 실패, INCONCLUSIVE, null 점수·미요청 모델, 오류 코드 불일치·필수 필드 누락·잘못된 점수 검증.
- Repository whitelist·트랜잭션·null 모델 보존·null 요약 호환 테스트.
- `V1_DB_TEST=1 npm test -- --runInBand`: localhost DB에 임시 스키마를 만들어 초기 migration + v1 migration을 검증하고 종료 시 삭제한다. 운영 DB 연결은 거부한다.
- 일반 테스트에서는 DB 통합 테스트를 skip한다. `PSQL_PATH`로 psql 경로를 지정할 수 있다.

### 2026-10-13 실패 모델 nullable 규칙 보완

- FAILED: decision=null, displayScore=null 필수. errorCode와 error.code 일치 규칙 유지.
- SUCCEEDED: decision 필수. INCONCLUSIVE + displayScore=null도 정상 결과로 저장한다.
- 이미 적용된 `20261012000000_image_analysis_v1` 파일은 유지하고 `20261013000000_nullable_failed_model_decision`에서 decision nullable 및 상태별 CHECK를 추가한다.
- 기존 실패 행에 decision/점수가 남아 있으면 새 migration의 CHECK 검증이 실패한다. 자동 삭제·변환하지 않으며 적용 전 명시적 데이터 처리 정책이 필요하다.
- 확인한 설정 DB: 초기/멱등성 제거/v1 migration 적용 완료, 파일 checksum 모두 일치. 모델 결과 0건으로 새 제약 충돌 0건. 이번 작업에서 해당 DB에는 migration을 적용하지 않았다.
- `20261008000000_remove_analysis_idempotency_key`는 컬럼과 UNIQUE만 제거한다. API의 키 입력·검사 코드는 이전 작업에서 별도로 제거되어 현재 멱등성 기능은 없다. 이번 검토에서 복원하지 않는다.
- 격리 DB 테스트는 원본 migration 전체 체인을 순서대로 적용하고 Prisma diff와 실제 DB 제약을 각각 검증한다. Prisma diff가 CHECK를 완전히 표현하지 않으므로 CHECK는 직접 잘못된 값을 INSERT하여 별도로 검증한다.

## Issue #6: 개발용 Mock Provider 연동

실제 AI 서버와 Gemini는 호출하지 않는다. 아래 점수·근거는 고정 가상 fixture이며 실제 모델의 성능/정확도/위험도를 의미하지 않는다.

### 개발 설정

기존 .env에 아래 값을 추가한 후 서버를 재시작한다. .env 전체를 덮어쓰지 않는다.

```env
AI_PROVIDER=mock
AI_MOCK_SCENARIO=BOTH_SUCCESS
AI_REQUEST_TIMEOUT_MS=30000
```

- AI_PROVIDER 생략 또는 unavailable: 기존 미연동 Provider, 503.
- mock: 개발/테스트 전용. NODE_ENV=production에서는 서버 시작 실패.
- http: #10 HTTP 어댑터. 서버 URL·Bearer 토큰 필수. 실제 서버 검증은 AI팀 정보 수신 후 별도 진행.
- 알 수 없는 모드·Mock 시나리오·잘못된 제한 시간: 서버 시작 시 설정 오류.
- Mock 시작 로그에 MOCK/synthetic임을 표시한다. 이미지·토큰·민감한 입력은 기록하지 않는다.
- 기존 AI_SERVER_BASE_URL을 재사용한다. AI_SERVER_URL을 중복 추가하지 않았다.
- AI_SERVICE_TOKEN은 http 모드에서 Bearer 인증에 사용한다. mock에서는 사용하지 않는다.
- Mock 시나리오는 서버 환경변수/테스트로만 선택한다. FE 요청에 시나리오 필드는 없다.

### 요청과 결과

DB analysisId + 내부 생성 elementId/requestId UUID + file + sourceType=IMAGE + models=ALL + deadlineAt을 구성한다.
elementId는 현재 Element 모델이 없어 호출 단위 UUID로 관리하고 영구 저장하지 않는다.
Provider는 선택 모델과 응답의 ID·sourceType·requestedModels 대응을 검증한다.

| 시나리오            | AI 집계 상태    | BE 상태   | HTTP |
| ------------------- | --------------- | --------- | ---- |
| BOTH_SUCCESS        | COMPLETED       | COMPLETED | 202  |
| GENERATION_FAILED   | PARTIAL_FAILED  | COMPLETED | 202  |
| MANIPULATION_FAILED | PARTIAL_FAILED  | COMPLETED | 202  |
| BOTH_FAILED         | FAILED          | FAILED    | 503  |
| INCONCLUSIVE        | COMPLETED       | COMPLETED | 202  |
| TIMEOUT             | 결과 없음(null) | FAILED    | 503  |

양 모델 실패도 모델 결과를 먼저 보존하고 공통 오류 본문(result=null)을 반환한다. 타임아웃/전송 실패/잘못된 응답은 모델 결과 없이 실패 처리한다.
부분 성공에서 성공 모델을 삭제하지 않는다. 사용량 해제는 전체 요청 실패에 기존 정책을 적용하며 부분 실패는 별도 정책 확정이 필요하다.
서비스에서 기한을 강제하고 AbortSignal을 전달한다. 자동 재시도/큐는 없다.
DB 자체가 장애라 실패 상태 저장도 실패하거나 프로세스가 종료되면 ANALYZING이 남을 수 있다. 복구 큐/재시도는 이번 범위에 포함하지 않는다.

### 기존 FE 응답 유지

generation/manipulation/rawScore/localization/imageResultStatus를 POST 응답에 추가하지 않는다.
기존 응답의 status는 BE 작업 상태이며 부분 성공도 COMPLETED로 표시된다. FE에 부분 실패를 표현하는 새 필드는 별도 계약이 필요하다.

- aiGenerationScore: 성공한 CuRe displayScore만 사용. 보류/실패면 null.
- reasons/modelVersion: 성공한 CuRe의 근거/버전만 사용. CuRe 실패면 null.
- aiRiskLevel: 정책 미확정으로 null. TruFor 점수와 합산하거나 사기 위험도로 변환하지 않는다.
- TruFor의 상세 결과는 DB 모델별 조회 메서드와 #89 GET 상세 조회 API로 확인한다.
- 기존 레거시 Provider 검증·저장 경로는 보존한다. v1 응답은 기존 validator와 명시적 projection을 거친다.

### 초안과 최종 명세 구분

Mock은 contractVersion=1.0, requestedModels=[GENERATION, MANIPULATION], reasons=[{description}], limitations=string[], error.retryable을 fixture 규약으로 사용한다.
미확정 wire 타입은 기존 unknown/TODO를 유지한다. 위 fixture 규약이 AI팀 최종 명세임을 주장하지 않는다.
analysisImage/localization/rawScore는 Mock에서 null이며 원본/crop/rawScore/heatmap/base64는 DB에 저장하지 않는다.

### 실제 HTTP 전환 시 작업

Http Provider를 구현하고 선택 factory의 http 분기에 연결한다. 기존 AI_SERVER_BASE_URL, AI_SERVICE_TOKEN, AI_REQUEST_TIMEOUT_MS를 사용한다.
AI팀과 endpoint/인증 헤더/multipart 필드/contractVersion/중첩 필드/요청 모델 선택자/오류 규약을 확정하고 adapter projection 및 검증을 맞춘다.
기존 FE 상태·위험도·부분 실패 노출 정책과 사용량 정책은 별도 합의가 필요하다.

### 검증 명령

```bash
npm run typecheck
npm run build
npm test -- --runInBand
# 실제 로컬 PostgreSQL: 임시 스키마 생성/삭제, 기존 public 데이터 변경 없음
V1_DB_TEST=1 npm test -- --runInBand
```

API 검증은 Repository 대역을 사용하고, DB 검증은 실제 AnalysisService→Mock→Prisma 흐름을 임시 스키마에서 수행한다.
실제 AI 서버 통신·모델 결과·Android 화면은 검증하지 않았다. 기존 migration/Prisma 스키마 변경은 없다.

## Issue #6 v0.2 변경 사항 — CuRe + TruFor

이 절이 이전 Mock 초안의 모델/판정 규칙을 대체한다. contractVersion은 `1.0`이고 모델 이름은 CuRe/TruFor다.
실제 추론이나 HTTP 요청 없이 고정 rawScore fixture와 `*-mock-v0.2` 모델 버전을 사용한다.

### 파일 역할

- image-analysis-v1.dto.ts: 기존 v1 타입을 재사용하고 decisionLabel/overallResult 포함 v0.2 타입 및 PNG 구조를 확장.
- image-analysis-policy.ts: CuRe/TruFor 임시 파일럿 판정·표시 점수·대표 판정 순수 함수.
- image-localization.validator.ts: PNG base64/크기/비율/좌표계/실제 디코딩 검증.
- image-analysis-v1.validator.ts: 기존 공통 검증을 유지하고 v0.2 추가 규칙 검증.
- mock-image-analysis.provider.ts: v0.2 fixture 생성, 기존 DI·운영 Mock 차단 유지.
- image-analysis.service.ts: v0.2 검증 후 기존 저장 projection으로 변환. rawScore/localization/overallResult는 영구 저장이나 공개 POST 응답에 포함하지 않는다.
- 관련 API/Mock/v0.2/격리 DB 테스트: 기존 회귀 테스트와 신규 정책·PNG·재요청 검증.
- package.json/package-lock.json: pngjs 및 TypeScript 타입 추가.

### 파일럿 정책

| 모델   | 신호 없음        | 판단 불가               | 의심         |
| ------ | ---------------- | ----------------------- | ------------ |
| CuRe   | score < 0.000004 | 0.000004 ≤ score < 0.02 | score ≥ 0.02 |
| TruFor | score < 0.12     | 0.12 ≤ score < 0.70     | score ≥ 0.70 |

반올림 전 원점수로 판정한다. 표시 점수는 floor(score * 100 + 0.5), INCONCLUSIVE 또는 FAILED면 null.
실패 모델은 rawScore/displayScore/decision/decisionLabel/localization=null, reasons/limitations=[]이며 오류 정보를 유지한다.
이 점수는 사기 확률이나 모델 정확도 주장이 아니다. SAFE/CAUTION/DANGER로 변환하지 않는다.

### 대표 판정

calculateOverallResult(generation, manipulation)는 Prisma에서 읽은 status/decision으로도 재사용 가능하다.
의심 성공 모델이 있으면 생성·변조 의심, 아니면 보류/실패/미요청 모델이 있으면 판단 불가,
두 모델이 모두 성공하고 신호 없음이면 뚜렷한 신호 없음이다. 모델 식별자 배열 순서는 generation→manipulation이다.
policyVersion=image-overall-v1이며 대표 점수는 없다. 실행 상태와 별개의 판정이다.
미요청 null은 해당 AI 응답에서는 uncertainKinds에 포함되지만, 기존 DB 성공 결과를 삭제하지 않는다.
모델 한 개 재요청 후 DB의 누적 결과를 기반으로 대표 판정을 계산하면 해당 재요청 응답의 대표 판정과 달라질 수 있다.
대표 결과 저장용 컬럼/테이블은 추가하지 않았다.

### Mock 시나리오

기존 BOTH_SUCCESS/GENERATION_FAILED/MANIPULATION_FAILED/BOTH_FAILED/INCONCLUSIVE/TIMEOUT을 유지한다.
BOTH_SUCCESS는 두 모델 의심, INCONCLUSIVE는 CuRe 보류 + TruFor 의심이다.
NO_CLEAR_SIGNAL(두 모델 신호 없음), BOTH_INCONCLUSIVE(두 모델 보류), LOCALIZATION(1×1 정상 PNG 지도)을 추가했다.
GENERATION/MANIPULATION 단독 요청은 내부 테스트의 request.models로 설정한다. 공개 FE 파라미터를 추가하지 않는다.
두 모델 보류도 root COMPLETED이며, 요청 모델만 대상으로 COMPLETED/PARTIAL_FAILED/FAILED를 계산한다.

### Localization

CuRe localization은 null, TruFor는 null 또는 PNG_BASE64/MANIPULATION_HEATMAP/image/png/ANALYSIS_IMAGE 구조다.
base64 최대 1,398,104자, decoded PNG 최대 1 MiB, 지도 긴 변 최대 1024를 검사한다.
imageSize와 mapSize 비율은 정수 교차곱으로 검사하고 IHDR 크기 확인 후 pngjs로 CRC 및 실제 디코딩을 검증한다.
PNG fixture는 실제 디코딩 가능한 작은 이미지이며 저장/로그/FE 전송/URL 생성은 하지 않는다.

### 요청과 후속 HTTP 교체

Mock 요청에서도 analysisId/elementId UUID, requestId UUID v4, 미래 UTC RFC3339 deadlineAt을 검사한다.
현재 elementId는 요청 컨텍스트에서만 관리하며 crop/Element DB 모델은 추가하지 않는다.
향후 Http Provider를 선택 factory에 연결하고 Authorization 서비스 토큰·X-Request-ID·multipart 파일 전송을 구현한다.
기존 AI_SERVER_BASE_URL/예약 AI_SERVICE_TOKEN 설정은 현재 네트워크에 사용하지 않는다.
최종 analysisImage/reasons/limitations/error 상세 계약과 decisionLabel 정확한 문구·모델 policyVersion은 AI팀 확인이 필요하다.
현재 labels/정규화 근거/버전은 명시적 Mock fixture이며 실제 GPU 결과와 구분한다.

### 범위

이 절은 과거 구현 기록이다. 현재 POST 인증은 문서 상단의 DB 세션 정책을 따른다.
기존 Prisma 스키마와 migration 변경 없음. 모델별 저장 whitelist 및 UNIQUE/부분 성공 보존 유지.
실제 HTTP/추론/Gemini/FE 확장/heatmap 저장/SCREEN crop/큐·재시도/quota 구현 없음.


## Issue #94 POST→Mock→DB 저장·Repository 재조회 검증

검증 범위는 `POST /api/analysis` → 업로드/DTO 검증 → QUEUED 생성 → Usage 예약
→ ANALYZING → CuRe·TruFor Mock 호출 → v0.2 응답 및 요청 ID/모델 대응 검증
→ 저장 projection → 모델 upsert·Analysis 상태·completedAt의 트랜잭션 저장
→ 기존 `AnalysisRepository.findWithModelResults(id)` 재조회다.
GET API·새 Controller·Gemini 요약·History API·Prisma 스키마/migration은 추가하거나 변경하지 않는다.
기존 POST `202 / ANALYSIS202`와 공개 응답 필드를 유지한다.

Mock 시나리오에 GENERATION_SUSPECTED(CuRe만 의심), MANIPULATION_SUSPECTED(TruFor만 의심)를 추가했다.
기존 시나리오와 저장/판정 구현은 검증 결과 정상으로 유지한다.
성공한 모델 중 의심이 있으면 기존 내부 판정 GENERATION_OR_MANIPULATION_SUSPECTED,
의심 없이 실패·미요청·판단 불가가 있으면 INCONCLUSIVE,
두 모델 모두 성공하고 신호가 없으면 NO_CLEAR_SIGNAL이다. 점수를 평균·합산하지 않는다.
종합 판정은 별도 DB 컬럼에 저장하지 않으며 재조회한 모델 결과로 계산해 Mock 응답과 비교한다.
모델 이름은 기존 필드 modelName(CuRe/TruFor)을 사용한다.

부분 실패는 성공 모델과 실패 모델 모두 저장하고 POST 202, imageResultStatus=PARTIAL_FAILED다.
전체 모델 실패는 두 실패 모델 결과와 FAILED/ANALYSIS503/completedAt을 저장하고 POST 503이다.
타임아웃은 모델 결과 없이 FAILED/ANALYSIS503/completedAt을 저장하고 POST 503이며 호출을 abort한다.
rawScore/localization은 저장 projection 및 POST 공개 응답에서 제외한다.
`(analysisId, kind)` UNIQUE와 upsert로 반복 저장 시 행 수와 모델 ID를 유지한다.

### 검증 방법

`V1_DB_TEST=1 npm test -- --runInBand`는 localhost PostgreSQL 임시 스키마에서 실제 POST와
Prisma 저장·Repository 재조회를 실행하고 종료 시 임시 스키마를 삭제한다.
두 모델 정상/각 모델만 의심/모두 의심/신호 없음/각 모델 실패/전체 실패/판단 불가/타임아웃,
반복 저장과 최신 값 재조회, 없는 ID의 null 반환을 검증한다.
모델별 analysisId·modelName·status·decision·displayScore·reasons·limitations·오류 정보와
Analysis 상태·completedAt을 실제 Mock 반환 값 및 POST 응답과 비교한다.
기존 migration·DB 제약·트랜잭션 롤백·부분 재요청 결과 보존 테스트도 유지한다.
실제 AI 서버는 호출하지 않는다. GET API 미구현은 #94 실패 사유가 아니다.

### #89에서 처리할 조회 API 항목

- 분석 상세 GET Endpoint, 공개 응답 DTO 및 Swagger 계약 정의·구현.
- 인증 사용자와 분석 소유권 검증, 없는 ID 및 잘못된 ID의 오류 계약.
- 모델별 저장 결과와 종합 판정의 공개 형식, 내부 의심 판정의 공개 enum 매핑 확정.
- rawScore·원본 이미지·내부 식별자 비노출, 레거시/진행 중/실패/타임아웃 데이터 조회 처리.
- 보관 기한과 접근 정책, 조회 API 통합 테스트.

위 목록은 #94에서 확인한 조회 API 후속 항목이며 #89의 기존 명세와 대조해 확정해야 한다.


## #10 AI 연동 — HTTP Provider 및 v0.2 wire 계약 보완

이 절이 이전 Mock 초안의 wire 형식·HTTP 미구현 설명을 대체한다.
사용자가 제공한 「AI 이미지 분석·입출력 명세서 v0.2」(AI 구현 d6b591b·API 명세 6eaf062 기준)에 맞춘다.
실제 서버 주소·토큰이 확인되지 않아 실서버 호출은 하지 않았으며 로컬 HTTP Mock만 사용한다.

### 전환과 전송

- `AI_PROVIDER=mock`: 기존 개발용 Mock 유지. production Mock 금지 정책 유지.
- `AI_PROVIDER=http`: 새 HttpImageAnalysisProvider. `AI_SERVER_BASE_URL`, `AI_SERVICE_TOKEN` 필수.
  토큰이 없으면 시작 시 오류를 내며 무인증 호출로 대체하지 않는다.
- 생략 또는 `unavailable`: 기존 미연동 503 유지. `real`이라는 새 모드명은 추가하지 않는다.
- 설정 주소의 origin에 `POST /internal/v1/image-analyses`를 동기 multipart로 전송한다.
- 헤더: `Authorization: Bearer <AI_SERVICE_TOKEN>`, `X-Request-ID: <UUID v4>`.
- multipart 필드: `file`, `analysisId`, `elementId`, `sourceType`, `models`, `deadlineAt`.
  requestId는 multipart에 중복 추가하지 않는다. 전송 파일명은 원래 사용자 파일명 대신 고정 이름을 사용한다.
- sourceType은 IMAGE/SCREEN_CROP, models는 ALL/GENERATION/MANIPULATION이다.
  기존 AnalysisService가 UUID·미래 UTC 마감·기본 ALL을 생성한다.
- file은 JPEG/PNG, 10 MiB 이하이며 직렬화된 multipart 전체는 11 MiB 이하로 검사한다.
  이미지 변 32~8192 px·총 16,000,000 px·단일 프레임·EXIF/RGB/알파 정규화는 AI 서버의 책임이다.
  이 어댑터에서 별도의 이미지 재인코딩·crop을 하지 않는다. 입력 오류의 4xx를 처리한다.
- HTTP redirect는 따르지 않아 Bearer·파일이 다른 주소로 자동 전송되지 않는다.

### 응답 검증 및 기존 저장 구조 재사용

| 항목 | v0.2 처리 |
| --- | --- |
| contractVersion | 문서 버전과 별개로 문자열 `1.0` |
| requestedModels | 소문자 generation/manipulation, 순서·중복·선택 모델과 null 객체 대응 검증 |
| rawScore | 성공 시 `{score: number}`(0~1), 실패 null. 숫자 단독 형식 거부 |
| reasons | 문자열 배열 최대 5개, 판단 불가/실패는 빈 배열 |
| limitations | 문자열 배열 최대 8개, 실패는 빈 배열 |
| failed error | errorCode=error.code, message 문자열, retryable boolean 필수 |
| analysisImage | inputSha256·정규화 크기·normalizationVersion 검증. 해시를 보낸 파일 바이트와 비교 |
| model status/decision | 기존 파일럿 임계값과 displayScore 규칙 검증. 판단 불가도 SUCCEEDED |
| 전체 상태/overallResult | 모델 실행 상태와 종합 판정 정책을 각각 검증. 점수 합산 없음 |
| localization | 흑백 PNG·base64·1 MiB·긴 변 1024·이미지 크기 연계·CRC/디코딩 검증. 종횡비는 정수 반올림 허용 |
| 내부 출력 | 모델 객체의 map/conf/imgsize 거부. rawScore/localization은 저장/공개 projection에서 제외 |

v0.2에 모델 이름 필드가 필수로 제시되어 있지 않으므로 HTTP 응답 modelName을 요구하지 않는다.
기존 Mock의 modelName은 호환성을 위해 유지하고, 제공될 경우 CuRe/TruFor 대응을 확인한다.
DB 및 기존 공개 projection의 modelName은 generation=CuRe, manipulation=TruFor로 결정한다.
문자열 reasons는 `{description}` 배열로 변환해 기존 Repository completeV1 경로로 저장한다.
기존 POST 202/ANALYSIS202, 부분 실패 보존, 전체 모델 실패 503, DB 구조를 유지한다.

### 오류·타임아웃·재시도 경계

AI 정상 envelope는 HTTP 200만 허용한다. 모델 실패도 envelope 검증 후 기존 흐름대로 저장한다.
요청 오류 400/422는 COMMON400, 413은 COMMON413, 415는 COMMON415로 처리한다.
AI 서비스 인증 오류 401/403은 사용자 인증 오류가 아니므로 ANALYSIS503으로 처리한다.
429/5xx/redirect·네트워크·timeout·JSON/envelope/컨텍스트 불일치도 기존 ANALYSIS503으로 처리한다.
AI 오류 본문·서비스 토큰·내부 stack은 공개 응답이나 로그에 복사하지 않는다.

기존 `AI_REQUEST_TIMEOUT_MS=30000` 기본값을 임의 변경하지 않는다.
HTTP 어댑터와 기존 서비스는 설정 예산/미래 deadlineAt 중 빠른 마감에 맞춰 중단하며 AbortSignal을 전파한다.
명세 개발 설정의 모델당 120초 + 순차 ALL + 응답 여유 1초는 최악 실행에 최소 241000ms가 필요하다.
실서버 전환 전에 BE/AI/프록시/세션 TTL 예산을 합의하고 환경별 설정을 맞춰야 한다.

HTTP 전송 자체의 자동 재시도는 없다. 실패 모델만 선택한 요청 컨텍스트는 지원하지만,
재시도 스케줄·총 예산과 해시/정규화/정책 버전/현재 시도를 확인한 병합 orchestration은 추가하지 않았다.
현재 DB projection은 normalizationVersion/입력 크기/현재 시도를 보관하지 않으므로,
기존 단일 모델 upsert 보존을 완전한 v0.2 재시도 병합 검증으로 설명하지 않는다.
이 기능은 별도 저장/수명 정책 합의가 필요하다. AI 내부 retry·캐시는 구현하지 않는다.

### 검증 및 실서버 전환에 필요한 정보

로컬 HTTP 서버로 정확한 endpoint·Bearer·추적 헤더·multipart 필드/파일 바이트와 응답 projection을 검증한다.
추가 HTTP Mock 테스트는 상태코드별 오류 매핑·잘못된 envelope·네트워크·timeout·취소·설정 누락,
v0.2 원점수/문자열 근거/메타데이터/지도 반올림 및 해시 불일치를 검증한다.
기존 Mock→Service→Prisma 저장 회귀 테스트도 실행한다. .env는 변경하지 않는다.

실서버 검증에 필요한 정보:

1. AI팀이 확인한 실제 AI_SERVER_BASE_URL과 HTTP/HTTPS·네트워크 접근 방법.
2. 유효한 AI_SERVICE_TOKEN(채팅·저장소 대신 서버 비밀 설정 또는 .env에 입력).
3. 비민감 테스트 이미지와 사용 승인, 정상/실패/부분 실패 예상 결과.
4. BE/AI/프록시/세션 TTL·재시도 예산 합의 및 실제 배포 버전.
5. 재시도 병합 시 필요한 정규화·정책·현재 시도 검증과 보관 정책.

실제 GPU 모델 실행 순서/소요시간/인증/동시 요청/입력 제한/최종 지도 품질과 운영 부하는 미검증이다.
명세의 요청/응답 어댑터 검증과 실제 BE·AI·DB 통합 검증을 구분한다.


### #6 PR과의 분리

#10 변경은 `feature/#10-ai-integration`에서 관리한다. 기준 커밋은 #6의 `049dc09`이며,
기존 미커밋 14개 파일을 내용 변경 없이 이 브랜치로 옮긴 뒤 Swagger 및 HTTP 부분 실패 테스트를 보완했다.
기존 #6 브랜치/PR에 commit·push하지 않는다. 실제 AI 주소·토큰 확인과 실서버 E2E는 별도 진행한다.

### 로컬 실서버 테스트 준비 (외부 호출 보류)

현재 .env는 변경하지 않는다. Railway CLI 설치·로그인·배포·환경변수 변경도 수행하지 않는다.
실제 외부 AI 호출은 테스트 이미지와 인증 설정 확인 후 별도 승인으로 진행한다.

후보 이미지: `test/fixtures/non-sensitive-pattern-256x192.png`.
로컬에서 생성한 256×192 단일 프레임 패턴 PNG(1,097 bytes)로 사람·사진·개인정보·EXIF가 없다.
기존 테스트의 1×1 PNG와 달리 AI 입력 크기를 충족한다. 전송/디코딩 확인용이며
실제 사진이나 생성·변조 판정 정확도 검증용이 아니다. 특정 모델 점수를 기대하지 않는다.

네트워크 없는 사전 점검:

```bash
node scripts/analysis-local-smoke.cjs
```

스크립트는 기본 dry-run이며 이미지 크기/CRC와 설정 준비 여부만 출력한다.
서버 주소의 실제 값이나 Bearer 토큰은 출력하지 않는다. .env에 쓰지 않는다.
설정 준비 여부는 실행 시 출력되는 boolean과 provider/timeout으로 확인한다. 문서에 기록된 과거 설정을 현재 상태로 간주하지 않는다.
ALL 개발 예산은 최소 241000ms이고 통신 여유까지 합의해야 한다.

실제 AI 호출 승인 후 절차:

1. 실제 배포 버전과 AI URL·토큰·테스트 이미지 사용을 확인한다.
2. 사용자가 승인한 환경 설정에서 AI_PROVIDER=http, AI_SERVER_BASE_URL, AI_SERVICE_TOKEN,
   AI_REQUEST_TIMEOUT_MS를 준비한다. 이 문서/스크립트에 토큰을 기록하지 않는다.
3. 같은 환경으로 로컬 BE를 시작/재시작한다. DB 저장을 확인할 수 있는 로컬 개발 DB를 사용한다.
4. 로그인으로 받은 사용자 토큰을 실행 셸의 `ACCESS_TOKEN`으로만 제공한다. 아래 명령은 로컬 BE의 POST /api/analysis에 전송하며 **BE가 외부 AI를 호출할 수 있다**.

```bash
node scripts/analysis-local-smoke.cjs --execute
# 다른 승인된 PNG를 선택하려면 --file <local-path>
# 로컬 BE 포트가 다르면 --be-url http://127.0.0.1:<port>/api/analysis
```

스크립트의 목적지는 loopback HTTP만 허용하고 redirect를 따르지 않는다.
공개 BE 응답의 202/ANALYSIS202와 분석 상태/점수만 요약 출력한다.
실행 중인 BE가 설정을 다시 읽었는지는 스크립트가 보증하지 않으므로 반드시 재시작/설정 확인이 필요하다.
이 브랜치에는 상세 GET이 없으므로 모델별 결과는 로컬 Repository/DB에서 별도 확인한다.
rawScore·지도·인증 정보·공급자 오류 본문을 스크립트가 출력하지 않는다.

### 실제 결과가 Prisma Studio에서 보이지 않을 때

`Analysis`는 PostgreSQL의 `analysis_requests`, `AnalysisModelResult`는
`analysis_model_results`에 매핑된다. HTTP와 Mock은 동일한 정규화/Repository 저장 경로를 사용한다.
`completeV1`은 모델별 upsert와 분석 상태 갱신을 하나의 트랜잭션으로 처리하며,
저장 실패를 성공 202로 무시하지 않는다. HTTP 실패 시 Mock 자동 전환은 없다.

Prisma Studio에서 기존 필터를 지우고 새로고침한 뒤 POST 응답의 `analysisId`를
`Analysis.id`와 `AnalysisModelResult.analysisId`에서 각각 검색한다.
모델별 두 행의 `kind`는 `GENERATION`/`MANIPULATION`이다.
생성 점수가 `null`이거나 reasons가 빈 배열이어도 `INCONCLUSIVE`이면 정상 저장 결과다.
`aiRiskLevel`은 현재 매핑하지 않으므로 null이며, 이 값으로 저장 실패를 판단하지 않는다.

`overallResult`는 별도 컬럼/JSON으로 영구 저장하지 않는다. 저장된 두 모델의
status/decision으로 `calculateOverallResult`를 호출해 복원한다. POST 공개 응답에도 포함하지 않는다.

로컬 BE와 같은 디렉터리/환경의 DB에서 새 요청 결과를 Repository로 즉시 재조회:

```bash
node scripts/analysis-local-smoke.cjs --execute --verify-db
```

이미 받은 analysisId만 읽기 전용 재조회(AI 호출 없음):

```bash
node scripts/analysis-local-smoke.cjs --verify-db --analysis-id <analysisId>
```

DB 검증은 모델별 안전한 필드와 복원한 종합 판정을 출력한다. 같은 ID가 없거나 두 모델 행이
없으면 실패한다. 이 조회만으로 HTTP Provider 실행을 증명하지는 않으며,
실행 프로세스의 provider와 실제 upstream 호출은 별도로 확인해야 한다.
BE와 Studio는 시작 시의 환경변수가 `.env`보다 우선하므로 같은 폴더에서 실행했어도
서로 다른 DB를 사용할 수 있다. 연결 문자열을 출력하지 않고 연결 대상과 schema의 일치 여부를 비교한다.

Railway 검증에는 공개 BE URL, 프로젝트/서비스/환경, 접근 권한, 배포된 commit/HTTP Adapter 여부,
AI 환경변수와 프록시 timeout 설정, 승인된 테스트 이미지가 필요하다.
Railway 주소·권한을 받기 전에는 로컬 검증을 Railway 검증으로 보고하지 않는다.

## Gemini 비동기 요약 (Issue #7)

기존 POST 응답 형식과 상태 코드는 유지한다. CuRe/TruFor 결과를 저장한 뒤 요약 작업을 등록하고 반환한다. Gemini 호출은 HTTP 요청에서 수행하지 않는다. 전체 모델 실패의 기존 503 응답도 유지하지만, 저장된 실패 결과는 요약할 수 있다. 레거시 단일 모델 Provider 결과는 요약 대상에서 제외한다.

### GET `/api/analysis/{analysisId}/summary`

Body 없음. analysisId는 UUID. 활성 세션에서 확인한 `request.user.id`로 조회한다.
## PB-23 보완 (2026-10-19, 이전 멱등성 제거 설명을 대체)

선택적 `Idempotency-Key` 헤더를 지원한다. 1~128자의 공백 없는 ASCII 문자열이며
인증된 사용자별로 적용한다.
요청 내용은 기존 requestHash(IMAGE + MIME + 이미지 바이트 SHA-256)로 비교한다.
파일명은 요청 내용에 포함하지 않는다. 키 없이 요청하면 매번 새 분석이다.

| 동일 사용자/키의 상태 | 응답 및 실행 정책 |
| --- | --- |
| 다른 요청 내용 | 409 COMMON409 |
| 만료됨 | 409 COMMON409, 새 키 필요 |
| QUEUED / ANALYZING | 409 COMMON409, 같은 키로 나중에 재요청 |
| COMPLETED | 기존 분석의 202/ANALYSIS202 응답 재사용 |
| FAILED | 저장된 오류 코드/상태를 재사용, 일반화된 실패 메시지 |

서로 다른 키는 동일 이미지여도 별도 실행한다. 실패 후 새 실행에는 새 키가 필요하다.
처리 중에 202 미완료 결과를 반환하지 않으므로 기존 동기식 성공 응답 필드를 유지한다.
DB unique(userId, idempotencyKey)의 insert 성공자만 AI/사용량 예약을 실행한다.
충돌자는 기존 행만 조회하며 자동 재시도·추가 AI 호출을 하지 않는다.
키는 분석 보관 수명 동안 유지해야 한다. 행 삭제 후 같은 키는 새 요청으로 취급된다.
프로세스가 비정상 종료되어 QUEUED/ANALYZING에 남으면 만료까지 409이며 자동 재실행하지 않는다.

Migration `20261019000000_analysis_idempotency`는 nullable VARCHAR(128) 컬럼과
복합 unique index만 추가한다. 기존 행은 NULL이므로 중복 없이 보존한다.
이전 migration은 수정하지 않는다. DB 적용은 하지 않았다.
배포 시 새 코드 실행 전에 migration이 필요하며, 큰 테이블의 index 생성 잠금은 배포 시 고려한다.

AI 오류의 공개 응답은 기존 ApiError 계약을 유지한다. 내부 failureKind로 TIMEOUT,
NETWORK, UPSTREAM, INVALID_RESPONSE를 구분한다. 내부 응답/토큰/스택을 응답이나 로그에 넣지 않는다.
실패 저장과 사용량 해제는 각각 시도하며, 이들의 실패는 일반화된 서버 로그만 남기고
최초 오류를 덮어쓰지 않는다. DB 장애 시 FAILED 저장 성공 자체를 보장하지는 못한다.
Usage는 여전히 TODO이며 실제 차감·해제는 수행하지 않는다.

타임아웃은 provider 호출에만 적용한다. Promise.race의 종료 후 늦은 provider 결과에는
DB 저장 경로가 없으며 DB 트랜잭션을 타이머 콜백에서 변경하지 않는다.
결과 DB 저장은 응답 수신·검증 뒤 수행하므로 타임아웃 콜백과 완료 저장을 경쟁시키지 않는다.
기본 30000ms는 유지한다. AI 순차 모델당 120초 가정 시 ALL에 241000ms 이상이 필요하며
실제 서버 실행 시간과 프록시 제한 확인 후 운영 설정을 정해야 한다.

GET /api/analysis/:analysisId는 현재 브랜치에 없다. #89에서는 UUID 검증, 소유권 검사,
미존재/만료 처리, DB 오류 COMMON500 변환, 오류 DTO/Swagger 및 조회 테스트가 필요하다.
기존 findWithModelResults를 재사용할 수 있으며 현재 변경에 GET API는 포함하지 않는다.

### PB-23 실제 PostgreSQL 검증 완료 (2026-10-19)

별도 로컬 테스트 DB에서 기존 4개 및 PB-23 migration을 deploy하고 Prisma diff가 없음을 확인했다.
단일/서로 다른 서버 프로세스의 동시 12요청 각각에서 분석 1행, 모델 결과 2행,
AI 실행 1회, Usage 예약 호출 1회였다. 동일 키 재사용/충돌/실패/만료 A~G 검증도 통과했다.
기존 DB에는 migration을 적용하지 않았고 #7 summary_jobs 테이블과 이력을 보존했다.
실제 Usage 차감은 TODO이며 호출 횟수만 검증했다.

준비된 격리 DB의 비공개 연결 상태 파일이 있으면 `node scripts/pb23/test.cjs`로
DB suite까지 포함한 `npm test -- --runInBand`를 실행한다. 일반 npm test에서는 DB suite가 opt-in이다.
자세한 비교표·SQL 근거·백업 위치는 `docs/PB-23-report.md`를 참조한다.

## Issue #13 — POST /api/analysis — TEXT

`Content-Type: application/json`으로 다음을 전송한다. IMAGE multipart 요청과 응답은 유지한다.
모든 환경에서 활성 세션을 검증한다.

```json
{ "type": "TEXT", "text": "  이 메시지가 의심스러워요.  " }
```

trim 후 문자열만 허용하며 Unicode 코드 포인트 기준 5~3,000자다.
필드 누락/null/숫자/배열/객체/빈 문자열/공백/길이 초과는 COMMON400이며 DB에 저장하지 않는다.
TEXT multipart와 TEXT의 Idempotency-Key도 COMMON400이다. IMAGE의 기존 멱등성 정책은 유지한다.
키 없는 정상 TEXT 요청은 매번 별도 분석 요청을 생성한다.

HTTP 202 응답 예시:

```json
{
  "isSuccess": true,
  "code": "ANALYSIS202",
  "message": "분석 요청 생성에 성공했습니다.",
  "result": {
    "analysisId": "9dca5a1c-9736-43b1-9b7c-fad6b9ce7e72",
    "type": "TEXT",
    "status": "QUEUED",
    "textPreview": "이 메시지가 의심스러워요.",
    "createdAt": "2026-10-20T00:00:00.000Z",
    "updatedAt": "2026-10-20T00:00:00.000Z",
    "expiresAt": "2026-11-19T00:00:00.000Z"
  }
}
```

## 이미지 분석 비동기 요약 조회

`GET /api/analysis/{analysisId}/summary`는 기존 UUID, JWT, 소유권 및 만료 정책을 따릅니다.
200 ANALYSIS200은 요약 상태 조회 성공입니다. UUID 오류는 400 COMMON400, 인증 실패는 401 AUTH401,
없거나 다른 사용자 소유이거나 만료된 기록은 404 COMMON404, 내부 오류는 500 COMMON500입니다.

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| analysisId | UUID | 분석 ID |
| summaryStatus | PENDING / COMPLETED / FAILED / null | 비활성화·미등록은 null |
| summary | string 또는 null | 신규 결과는 상단 설명 2~3문장 |
| detailedReasons | { type, title, description }[] | type은 GENERATION 또는 MANIPULATION. 검증 근거가 있는 모델별 최대 1개, 총 최대 2개 |
| actionGuides | { title, description }[] | 신규 완료 결과에는 서로 다른 대응 수칙 3개 |
| reassurance | string 또는 null | 신규 완료 결과의 안심 조언 1~2문장 |
| summaryModel | string 또는 null | 기존 모델 메타데이터 |
| summarizedAt | ISO 8601 또는 null | 요약 완료 시각 |

FE 응답 예시와 상태별 렌더링은 [#35 이미지 상세 화면 연동](#issue-35--최초-이미지-분석-상세-화면-연동)을 참고합니다.

### 설정 및 Worker 운영

1. 기존 요약 작업 migration과 `20261125070000_image_summary_detail`을 배포 절차에 따라 앱 배포 전에 적용합니다. 신규 컬럼은 nullable JSONB이며 기존 완료 요약에는 재호출이나 일괄 변환이 필요하지 않습니다.
2. 서버 환경에 GEMINI_API_KEY 및 GEMINI_MODEL을 설정한다. 키를 앱/로그/저장소에 노출하지 않는다.
3. GEMINI_SUMMARY_ENABLED=true로 켠다. 환경변수 누락 시 기본 비활성화이며 기존 `.env`는 자동 변경하지 않는다. enabled 상태에서 키/모델이 없으면 작업은 재시도 없이 FAILED가 된다.
4. Nest 앱과 함께 Worker가 실행된다. GEMINI_TIMEOUT_MS=15000, GEMINI_SUMMARY_POLL_MS=1000, GEMINI_SUMMARY_CONCURRENCY=1(프로세스당 최대 8), GEMINI_SUMMARY_MAX_ATTEMPTS=3(최대 10), GEMINI_SUMMARY_RETRY_MS=5000. 양의 정수 설정이며 재시도 간격은 지수 증가한다. SDK 자체 재시도는 끈다.

`analysis_summary_jobs`의 analysisId PK/FK로 중복 작업을 막는다. PENDING/RUNNING/COMPLETED/FAILED, attempts, nextRunAt, leaseUntil, leaseToken, lastErrorCode, 생성/수정 시각을 저장한다. 기존 summaryStatus는 공개 요약 상태이며 RUNNING 작업도 PENDING으로 보인다.

모델 결과 저장과 작업 등록은 **서로 다른 트랜잭션**이다. 등록 실패는 성공한 이미지 분석을 실패시키지 않으며 코드만 로그에 남긴다. Worker는 요약 미등록 완료/실패 모델 결과를 주기적으로 검색하여 등록 공백을 복구한다. 등록 시 summaryStatus=PENDING과 작업 생성은 한 트랜잭션이다. 이전 미요약 기록도 보관기간 내에서 자동 등록된다.

`FOR UPDATE SKIP LOCKED`로 원자적으로 선점한다. lease는 Gemini timeout+30초이며 재시작 시 만료된 RUNNING 작업을 다시 선점한다. leaseToken과 유효기간이 일치하는 Worker만 job 및 Analysis 요약을 같은 트랜잭션에서 저장한다. 이미 완료한 요약은 덮어쓰지 않는다. 5xx/네트워크/timeout은 제한적으로 재시도하고(429는 아래 별도 정책 적용) 설정/인증/형식/모순 오류는 즉시 실패한다. 종료 시 호출을 abort하고 작업을 재예약한다. 강제 종료나 DB 장애는 lease 복구로 처리한다. 여러 프로세스는 개별 동시성 제한을 가지며 전체 호출 수는 프로세스 수에 비례한다.

Gemini에는 모델 상태·판정·표시 점수, 종합 판정 Enum, 저장된 근거와 모델 판정이 일치할 때만 허용 근거 코드를 전달합니다. 근거 원문, 모델명·버전, 모델별 분석 한계, 내부 임계값 및 사용자 데이터는 입력에서 제외합니다. Gemini는 입력에 맞는 정형 설명과 대응 수칙을 선택합니다. 서버는 JSON 구조, 판정 일치, 근거 유형과 문구의 조합, 대응 수칙 중복, 허용 문구를 검증합니다. 승인된 문구 밖의 수치, 관찰 사실, 모델명, 개인 정보 및 HTML/URL/코드는 저장하지 않습니다.

요약 작업은 모델 결과·이미지 처리 상태를 변경하지 않는다. 요약은 기존 expiresAt을 따른다. 만료된 기록 조회는 404, 처리 전 만료 작업은 FAILED가 된다. 기존 자동 삭제 미구현 정책은 유지한다. Gemini 요청은 재시작/lease 만료로 중복 호출될 수 있지만 DB 완료 저장은 멱등적이다. abort는 외부 서비스 처리/과금 중단을 보장하지 않는다.

실제 Gemini 호출 검증은 키/모델을 별도 설정한 개발 환경에서 진행한다. 자동화 테스트는 Mock Client이며 실제 AI/Gemini 연동 검증과 구분한다.

### Gemini 장애 진단·재시도·관리자 복구 보완

호출 로그에는 실제 SDK 호출에 사용한 모델, timeoutMs, durationMs, HTTP status, 내부 오류 코드와 고정된 오류 메시지 분류(reason)를 기록한다. 공급자의 임의 오류 메시지는 개인정보·키·본문을 포함할 수 있어 출력하지 않는다. 알려진 메시지만 `model_overloaded`, `quota_or_rate_limit`, `model_unavailable`, `upstream_timeout`으로 분류하고 나머지는 `upstream_message_omitted`로 표시한다. 모델명도 허용된 Gemini 모델명 형식만 출력한다. 정상 호출도 소요 시간을 기록한다.

5xx(503/504 포함)·네트워크·timeout은 동일한 DB 작업을 재예약한다. 재시도 간격은 `min(RETRY_MAX_MS, RETRY_MS × 2^(attempts-1))`의 50~100% equal jitter이다. 기본 최대 간격은 GEMINI_SUMMARY_RETRY_MAX_MS=300000. attempts 상한·leaseToken fencing·선점 잠금은 유지하며 SDK 내부 재시도는 비활성화한다. 401/403 및 기타 영구 오류는 즉시 FAILED.

429는 `GEMINI_RATE_LIMIT`으로 구분한다. GEMINI_SUMMARY_RATE_LIMIT_POLICY=fail이 기본값이며 관리자에게 quota 확인을 맡긴다. 일시적 rate limit에 재시도가 필요하면 `retry`로 명시하고 GEMINI_SUMMARY_RATE_LIMIT_RETRY_MS=60000의 별도 cooldown+backoff+jitter를 사용한다. 동일 총 시도 횟수/최대 간격 상한을 적용한다. 이 정책은 quota를 늘리거나 우회하지 않으며 SDK Retry-After를 자동 적용하지 않는다.

**이미지·DB 없는 단독 테스트** (API 사용량 발생, 자동 재시도 없음):

```bash
npm run build
npm run gemini:smoke
```

현재 `.env`의 GEMINI_API_KEY/GEMINI_MODEL/GEMINI_TIMEOUT_MS로 고정된 공개 인사말만 보낸다. Nest/Worker/Prisma를 실행하지 않는다. 성공 여부·모델·소요시간·응답 글자 수 또는 안전한 오류 분류만 출력한다. 성공해도 실제 구조화된 요약 응답까지 검증한 것은 아니다. 키·사용자 데이터·응답 원문을 출력하지 않는다.

**관리자 실패 작업 복구** (서버/DB 접근 권한이 있는 운영자만 실행):

```bash
npm run build
npm run summary:recover -- <analysisId> --confirm
```

원인(모델·quota·서비스 가용성)을 확인한 뒤 대상 ID 하나만 명시한다. Worker를 시작하거나 Gemini를 직접 호출하지 않고 DB 작업을 PENDING으로 재등록한다. Worker 활성화 상태가 필요하다. job=FAILED 및 summaryStatus=FAILED, 모델 저장 완료, 미만료 기록만 허용한다. 기존 작업 행을 재사용하고 attempts=0, nextRunAt=현재로 초기화하며 lease·오류 코드를 지운다. job+Analysis 갱신은 단일 트랜잭션으로 처리한다. 동시 관리자 복구는 하나만 성공하고 RUNNING/PENDING/COMPLETED/만료/상태 불일치는 거부한다. 이전 Worker의 토큰은 완료 저장을 할 수 없다. CuRe/TruFor 및 POST 응답은 변경하지 않는다. 이전 실패 상세는 복구 전에 운영 로그로 확인한다(별도 영구 이력 테이블은 추가하지 않음).

이번 보완에는 Prisma 스키마 변경이나 추가 Migration이 없다.


이번 로컬 단독 호출 검증: 설정된 `gemini-3.8-flash`, timeout 30000ms로 공개 인사말 요청을 1회 수행하여 성공했다(약 19.6초, 응답 5자). 이는 단독 연결 확인이며 운영 안정성 또는 실제 모델 결과의 구조화된 요약 성공 검증은 아니다. HTTP timeout과 요약 검증 timeout은 같은 설정을 사용한다. 현재 `.env`는 보완 작업에서 변경하지 않았다.

DB 선점 SQL은 `CURRENT_TIMESTAMP AT TIME ZONE 'UTC'`로 TIMESTAMP(3) 예약/lease와 비교한다. 새 작업의 nextRunAt/createdAt도 명시적으로 UTC Date를 사용한다. PostgreSQL 세션이 Asia/Seoul인 환경에서 재시도 대기를 건너뛰거나 lease가 9시간 어긋나던 문제를 방지한다. 기존 데이터는 일괄 수정하지 않았으므로 이전 실패 작업은 관리자 복구 명령으로 재등록한다.

### 요약 판정 검증 진단

`SUMMARY_CONTRADICTION` 로그의 `diagnostic`에는 고정된 모델/조건 코드만 기록한다. 예: `generation:OPPOSITE_DECISION`, `manipulation:MISSING_SUSPICION`, `generation:MISSING_UNCERTAINTY`, `manipulation:MISSING_FAILURE`, `manipulation:MISSING_NOT_REQUESTED`, `generation:MISSING_MODEL_EXPLANATION`. 요약 원문·사용자 데이터는 출력하지 않는다. 기존 DB 오류 코드와 공개 API는 유지한다.

생성/인공지능/AI로/CuRe, 변조/조작/합성/TruFor 표현을 인식하고 관련 절 전체를 검사한다. 의심/가능성이 있음/징후·흔적 감지, 판단 어려움/불분명/판단할 수 없음, 신호·흔적 없음/발견되지 않음 등 동의어를 허용한다. FAILED는 실제 분석 실패 설명을, 미요청은 미분석 설명을 요구한다. 뒤 문장에서 판정을 뒤집거나 실패를 정상 결과로 서술하면 차단한다. 프롬프트는 두 모델을 주어가 명확한 별도 문장으로 설명하도록 요청한다. 규칙 기반 검증이므로 모든 자연어 표현을 이해하는 검증은 아니며, 허용되지 않은 표현은 원문 대신 diagnostic으로 확인해 회귀 테스트와 함께 보완한다.


## Issue #89 분석 결과 조회 및 비동기 요약 마무리

### GET `/api/analysis/{analysisId}`

analysisId는 path UUID다. 활성 세션 소유자의 보관 기한 내 결과만 조회한다.
200 ANALYSIS200, 잘못된 UUID는 400 COMMON400, 없는/다른 사용자/만료된 기록은 404 COMMON404,
DB 오류는 500 COMMON500으로 기존 공통 envelope를 사용한다.

```bash
curl http://localhost:3000/api/analysis/00000000-0000-4000-8000-000000000001
```

```json
{
  "isSuccess": true,
  "code": "ANALYSIS200",
  "message": "분석 결과 조회에 성공했습니다.",
  "result": {
    "analysisId": "00000000-0000-4000-8000-000000000001",
    "type": "IMAGE",
    "status": "COMPLETED",
    "aiGenerationScore": 80,
    "aiRiskLevel": null,
    "reasons": [{ "description": "[MOCK] CuRe 고정 가상 분석 근거" }],
    "modelVersion": "CuRe-mock-v0.2",
    "errorCode": null,
    "createdAt": "2026-10-15T00:00:00.000Z",
    "completedAt": "2026-10-15T00:00:01.000Z",
    "expiresAt": "2026-10-16T00:00:00.000Z",
    "models": {
      "status": "COMPLETED",
      "generation": {
        "status": "SUCCEEDED",
        "modelName": "CuRe",
        "modelVersion": "CuRe-mock-v0.2",
        "policyVersion": "mock-pilot-v0.2",
        "displayScore": 80,
        "decision": "AI_GENERATED_SUSPECTED",
        "reasons": [{ "description": "[MOCK] CuRe 고정 가상 분석 근거" }],
        "limitations": ["MOCK 응답이며 실제 AI 분석 결과가 아닙니다."],
        "errorCode": null,
        "retryable": null
      },
      "manipulation": null
    },
    "overallResult": {
      "decision": "GENERATION_OR_MANIPULATION_SUSPECTED",
      "decisionLabel": "위험",
      "policyVersion": "image-overall-v1",
      "suspectedKinds": ["generation"],
      "uncertainKinds": ["manipulation"]
    }
  }
}
```

예시는 CuRe만 저장된 결과다. 현재 공개 POST는 두 모델을 요청하며 TruFor도 같은 projection으로 반환한다.
기존 POST result의 모든 필드를 유지하고 기존 ImageModelsPublicResultDto를 models로 재사용한다.
overallResult는 기존 정책·enum으로 저장된 모델 판정에서 재계산하며 평균/합산 점수를 만들지 않는다.
레거시/모델 결과 미저장 분석은 models=null, overallResult는 INCONCLUSIVE다.
내부 DB 모델 ID·userId·requestHash·rawScore·localization은 공개하지 않는다.
진행 중 및 실패한 분석도 보관 기한 내에서 조회할 수 있다.
배포 DB 변경은 별도 배포 절차로 적용합니다.

### 요약 처리 및 #98 역할 분리

분석 결과 트랜잭션 완료 → 요약 작업 및 summaryStatus=PENDING 별도 등록 → POST 202 반환.
Gemini 네트워크 호출은 Worker에서 실행합니다. 검증에 성공하면 summaryStatus=COMPLETED, summary, summaryDetail, summaryModel, summarizedAt을 작업 완료와 같은 트랜잭션에서 저장합니다.
영구 오류 또는 재시도 소진 시 FAILED와 null 요약 필드를 저장한다.
기존 503/504·네트워크·타임아웃 재시도, 횟수 상한·지연·jitter 환경변수 정책을 유지한다.
작업 PK와 원자적 claim, leaseToken fencing으로 중복 완료를 차단하고 서버 재시작 시 만료 lease를 회수한다.
Gemini 실패는 모델 결과·분석 상태·errorCode·completedAt을 변경하지 않는다.

분석 상세 GET은 저장된 요약과 상태를 함께 반환한다. 기존 `GET /api/analysis/{analysisId}/summary`도 같은 요약 필드를 제공하며 구형 클라이언트의 폴링을 지원한다.
이 경로의 COMPLETED summary 응답은 #98의 요약본 상세 조회와 기능이 겹친다.
#98은 요약 기록 목록·요약본 상세·최근 3건 API, 페이지네이션/정렬/소유권 및 보관 정책을 정하고,
기존 /summary와의 호환·재사용·이관 방식을 확정해야 한다. 이번 작업에는 History API를 추가하지 않는다.

### 검증

- 새 상세 GET: 성공·모델별 결과·기존 필드·내부 데이터 비노출·UUID·404·DB 오류·진행/실패 상태·Swagger.
- 격리 PostgreSQL: POST→Prisma 저장→GET 결과 일치, 요약 PENDING→COMPLETED/FAILED,
  실제 Client 검증 경로를 통한 503 및 timeout, 요약 실패 후 분석 GET 응답 불변.
- 기존 테스트: 503/504 재시도와 소진·네트워크·중복 선점/완료·등록 복구·서버 재시작 lease 회수.
- Gemini 외부 통신은 테스트 대역으로 대체하며 실제 유료 서비스는 호출하지 않는다.


## Issue #97 위험도·근거·대응 안내 정규화

#89 GET 상세 조회·Gemini 비동기 요약을 유지한다. POST 필드와 상태 코드는 유지하고,
합의한 신규 필드 `GET result.guides: string[]`만 추가한다.
모델 이름은 기존 modelName(CuRe/TruFor)을 유지하며 model 별칭은 추가하지 않는다.
종합 판정의 기존 enum도 유지한다. FE에서 SUSPECTED는 아래 기존 의심 판정값을 의미한다.

| FE 의미 | overallResult.decision | 조건 |
| --- | --- | --- |
| SUSPECTED | GENERATION_OR_MANIPULATION_SUSPECTED | 성공 모델 중 하나라도 의심 |
| INCONCLUSIVE | INCONCLUSIVE | 의심 신호 없이 실패·미요청·판단 불가 모델 존재 |
| NO_CLEAR_SIGNAL | NO_CLEAR_SIGNAL | 두 모델 모두 성공하고 신호 없음 |

모델 점수를 평균·합산하지 않는다. overallResult는 생성·변조 신호의 종합 판정이며
aiRiskLevel은 기존 Provider의 별도 위험도 필드다. 위험 등급 정책 미확정 시 null을 유지한다.
AI 생성 가능성과 displayScore/aiGenerationScore는 사기 확률이 아니다.
null 점수는 0점이 아니며 null 위험도는 안전 판정이 아니다.

POST/GET 기존 reasons는 null을 유지하되, 배열이면 빈 항목과 중복을 제거한다.
GET 모델별 reasons/limitations는 없으면 []로 반환하고 공백을 정리한 뒤 중복을 제거한다.
같은 문구라도 다른 모델의 근거는 각 모델에 유지하며 한 모델의 점수·근거를 다른 모델에 합치지 않는다.
모델 실패 시 status/errorCode를 보존하고 decision/displayScore=null, reasons=[]로 표시한다.
limitations는 제공된 한계를 정리해 유지하며 빈 배열을 분석 한계가 없다는 뜻으로 표시하지 않는다.
원본 저장 데이터와 Provider 응답·내부 AI 판정 규칙은 변경하지 않는다.

### GET 표시용 응답 예시 (result 일부)

```json
{
  "aiRiskLevel": null,
  "overallResult": {
    "decision": "GENERATION_OR_MANIPULATION_SUSPECTED",
    "decisionLabel": "위험",
    "policyVersion": "image-overall-v1",
    "suspectedKinds": ["generation"],
    "uncertainKinds": []
  },
  "guides": [
    "사진이나 정보의 출처를 확인해 주세요.",
    "공유하기 전에 다른 자료와 비교해 주세요.",
    "관련 기관의 공식 홈페이지나 전화로 확인해 주세요."
  ]
}
```

INCONCLUSIVE 안내: “현재 분석만으로는 판단하기 어렵습니다.”,
“원본 사진이나 추가 자료를 확인해 주세요.”
NO_CLEAR_SIGNAL 안내: “뚜렷한 의심 신호는 발견되지 않았습니다.”,
“원본 사진이거나 안전한 정보라는 뜻은 아닙니다.”
실패 모델이 있으면 AI 생성/이미지 변조 분석 실패와 판단할 수 없다는 안내를 덧붙인다.
판단 근거와 대응 안내는 구분하며 만들어 낸 근거를 reasons에 넣지 않는다.

Gemini summaryStatus(PENDING/COMPLETED/FAILED)는 요약 작업 상태다.
모델 실행 status와 overallResult 및 guides와 독립적이며 요약 실패를 위험 판정으로 표시하지 않는다.
분석 상세와 기존 /summary는 같은 summaryStatus를 반환한다.

### FE 합의가 필요한 항목

- modelName과 기존 의심 enum을 그대로 사용한다. model 또는 SUSPECTED로 API 이름을 바꾸려면 별도 계약이 필요하다.
- aiRiskLevel 등급·색상·경고 수준 매핑은 미확정이다. 기존 값을 임의로 SAFE/CAUTION/DANGER로 변환하지 않는다.
- null 점수는 미제공, [] 근거는 추가 근거 없음으로 표시하며 안전을 의미하지 않는다.
- guides는 GET 전용 추가 필드다. POST 후 상세 GET으로 상세·대응 안내와 요약 상태를 함께 조회한다.
- 고령층 대상 문구의 최종 UX 검토와 표시 순서는 FE/기획에서 확인한다.

## 사진 후보 선택 후 분석 (Issue #23)

기존 즉시 분석과 별개로 `POST /api/analysis/image-uploads`로 후보를 추출한 뒤,
`POST /api/analysis/image-uploads/{uploadId}/analyses`에 elementId 한 개를 전송한다.
선택 전에는 AI 분석을 호출하지 않는다. GET 상세 응답에는 nullable `photoSelection`이 추가된다.
요청·응답, 좌표 기준, 제한, migration 및 탐지 정확도 한계는 [사진 요소 선택 명세](../PHOTO-ELEMENT-SELECTION.md)를 따른다.
기존 Prisma Analysis를 재사용하며 id는 Prisma UUID 기본값이다. createdAt/updatedAt을 같은 시각으로
생성하고 expiresAt은 생성 시각 + 30×24시간으로 고정한다. IMAGE 보관 설정과 독립적이다.
updatedAt은 Prisma @updatedAt으로 후속 Prisma 수정에 맞춰 갱신한다. 직접 SQL 갱신에는 이 기능이 적용되지 않는다.
실제 AI API/Usage/백그라운드 작업은 호출하지 않는다. QUEUED는 요청 접수 상태이며 자동 실행 큐가 있다는 뜻이 아니다.
점수·위험도·근거 등 임의 분석 결과를 만들거나 TEXT 응답에 넣지 않는다.
DB 저장 오류는 원문/내부 오류를 포함하지 않는 COMMON500으로 반환한다.

### 원문·이력·만료

원문은 요청 메모리에서만 다룬다. DB/로그/큐/응답에 원문 필드를 저장하지 않는다.
trim한 텍스트의 최초 200 코드 포인트를 textPreview에 저장하고, 유형을 구분한 SHA-256 requestHash를 저장한다.
200자 이하인 입력은 미리보기 자체가 전체 내용과 같을 수 있으며 개인정보가 포함될 수 있다.
사용자와 합의한 미리보기 보관 정책이며, 서비스 운영 전 동의 정책은 별도로 마련해야 한다.

AnalysisRepository.findActiveTextForUser는 id + userId + type=TEXT + expiresAt > now를 모두 검사한다.
정확히 만료 시각인 기록도 제외하며, 만료/다른 사용자/미존재는 조회 결과 null이다.
향후 이력·상세 API는 이 필터를 적용하고 원문을 복원하거나 응답에 넣지 않아야 한다.
이번에는 GET API와 실제 만료 데이터 삭제 작업을 추가하지 않는다.

### Migration

`20261020000000_text_analysis_input`은 nullable VARCHAR(200) textPreview와 updatedAt을 추가한다.
기존 행의 updatedAt은 createdAt으로 채워 보존하며, 기존 키/상태/결과/제약을 변경하지 않는다.
이후 updatedAt은 NOT NULL/DEFAULT CURRENT_TIMESTAMP로 설정한다.
이번 작업에서는 migration 파일만 작성하고 DB에 적용하지 않았다. 새 코드 배포 전 적용이 필요하다.

### #96 연동 지점

`text-analysis.input.ts`의 normalizeTextInput을 공통 검증에 재사용한다.
TextAnalysisInput은 `{ analysisId, userId, text }`, TextAnalysisProvider는
`analyze(input, signal: AbortSignal): Promise<unknown>` 포트다. 결과 계약은 #96에서 확정해야 한다.
현재 이 포트의 구현·등록·호출은 없다. #96은 AnalysisService.createText의 저장 이후 지점에서
요청 메모리에 있는 정규화 원문을 넘기고, 승인된 결과 계약과 상태 전이·시간초과·Usage 정책을 추가해야 한다.

현재 정책에서는 비동기 Worker가 DB에서 원문을 읽을 수 없다. #96이 실제 비동기 처리를 필요로 하면
원문 보관 동의/암호화/보관 기간/삭제 정책이나 별도의 단기 전달 방식을 먼저 결정해야 한다.
이력 미리보기를 AI 입력 원문으로 대체하면 안 된다.


테스트 통합 브랜치는 #10의 dev 이미지 입력 검증도 반영한다. 스키마 호환성은 analysis-schema-audit.md를 참조한다.

## 테스트 브랜치 #96 TEXT AI opt-in

기본 TEXT_AI_PROVIDER=disabled에서는 기존 #13의 QUEUED/202와 입력 정책이 유지된다.
TEXT_AI_PROVIDER=http일 때만 AI_SERVICE_BASE_URL의 배포 text-risk-1.0 API를 호출한다.
TEXT_AI_SERVICE_TOKEN은 선택적인 별도 Bearer 토큰이며 미설정 시 AI_SERVICE_TOKEN을 사용한다.
IMAGE의 AI_SERVER_BASE_URL/기존 CuRe·TruFor 계약은 변경하지 않는다.

HTTP 모드의 TEXT 요청도 기존 POST application/json 및 HTTP 202를 유지한다.
성공 응답의 result.textResult는 native riskScore(0..1/null), scoreScale, scoreMeaning,
decision, IDs, 버전, quality, processingMs 메타데이터다.
phishingScore/riskLevel을 만들어 채우거나 IMAGE 점수 컬럼을 사용하지 않는다.
서버의 text echo/OCR은 DB·공개 재응답에서 제외한다.
시연 통합 브랜치는 검증된 evidence·limitations 배열을 textResult.evidence 및 textResult.limitations로 저장하고 POST·상세 조회·멱등성 재응답에 포함한다. 기존 기록의 누락 값은 복원하지 않으며 FE는 evidence ?? [] 및 limitations ?? []로 처리한다.

HTTP 모드에서만 TEXT Idempotency-Key를 지원한다. 완료 응답 재사용, 처리 중/충돌/만료 409,
실패는 기존 BE 오류를 재사용하며 자동 재시도는 없다.
연동 검증에는 이미지 전용 서버와 별개로 직접 텍스트 POST를 제공하는 A.X 배포가 필요하다.
상세 차이·테스트 구분·실행 방법은 AI-TEXT-INTEGRATION-E2E.md를 따른다.

## Issue #43 문자 캡처와 직접 입력

[POST TEXT/OCR 계약](../API-POST-TEXT-OCR.md)을 참고하세요. TEXT/SCREEN_CROP은 Gemini로 문자만 추출하고 직접 입력과 같은 A.X JSON API를 호출합니다. 캡처는 SCREEN_CROP, ocrUsed=true로 저장합니다. 최초 POST에서는 extractedPhoneNumbers를 반환하며 원문을 저장하지 않아 캡처 재응답에서는 빈 배열을 반환합니다.

## Issue #35 — 최초 이미지 분석 상세 화면 연동

상세 화면을 연 뒤 `GET /api/analysis/{analysisId}`에서 AI 결과를 먼저 표시합니다. 완료된 IMAGE에 적용되는 표시 라벨은 다음과 같습니다. 판정 Enum과 모델별 점수, 재시도 시 저장 결과 병합 기준은 기존과 같습니다.

| overallResult.decision | decisionLabel | 조건 |
| --- | --- | --- |
| GENERATION_OR_MANIPULATION_SUSPECTED | 위험 | 성공 모델에서 생성 또는 변조 의심 신호가 확인됨 |
| INCONCLUSIVE | 주의 | 의심 신호 없이 실패·미요청·판단 불가 모델이 있음 |
| NO_CLEAR_SIGNAL | 안전 | 두 모델 모두 성공하고 뚜렷한 의심 신호가 없음 |

안전 라벨은 이번 검사에서 뚜렷한 의심 신호를 확인하지 못했다는 뜻입니다. 실패한 분석은 기존 `status: "FAILED"`, `errorCode`로 먼저 분기하고 위험도 배지를 그리지 않습니다. 모델 전체 실패 시 POST는 기존 `503 ANALYSIS503` 오류로 응답하고, 보관 기간 내 상세 GET은 실패 기록을 조회할 수 있습니다.

상세 GET의 결과 일부 예시입니다.

```json
[
  {"status":"COMPLETED","errorCode":null,"overallResult":{"decision":"GENERATION_OR_MANIPULATION_SUSPECTED","decisionLabel":"위험","policyVersion":"image-overall-v1","suspectedKinds":["generation"],"uncertainKinds":[]}},
  {"status":"COMPLETED","errorCode":null,"overallResult":{"decision":"INCONCLUSIVE","decisionLabel":"주의","policyVersion":"image-overall-v1","suspectedKinds":[],"uncertainKinds":["manipulation"]}},
  {"status":"COMPLETED","errorCode":null,"overallResult":{"decision":"NO_CLEAR_SIGNAL","decisionLabel":"안전","policyVersion":"image-overall-v1","suspectedKinds":[],"uncertainKinds":[]}},
  {"status":"FAILED","errorCode":"ANALYSIS503","overallResult":{"decision":"INCONCLUSIVE","decisionLabel":"판단 불가","policyVersion":"image-overall-v1","suspectedKinds":[],"uncertainKinds":["generation","manipulation"]}}
]
```

| 화면 | 응답 필드 |
| --- | --- |
| 종합 판정, 색상 및 캐릭터 | `overallResult.decisionLabel`, `overallResult.decision` |
| 검사 시각 | `completedAt` |
| AI 생성 판정 및 점수 | `models.generation.decision`, `models.generation.displayScore` |
| 이미지 변조 판정 및 점수 | `models.manipulation.decision`, `models.manipulation.displayScore` |
| 상단 설명 | 요약의 `summary` |
| 분석 근거 | 요약의 `detailedReasons` |
| 대응 수칙 | 요약의 `actionGuides` |
| 안심 조언 | 요약의 `reassurance` |

점수가 null이면 점수 미제공으로 표시합니다. 기존 API의 `modelName`, `modelVersion`, 모델 `limitations` 그리고 요약의 `summaryModel`은 호환을 위해 응답에 있으며 화면 표시 대상에서 제외합니다. 별도 종합 점수를 계산해 표시하지 않습니다.

`GET /api/analysis/{analysisId}`의 통합 요약 필드 일부 예시입니다. 기존 상세 필드는 모두 유지합니다. `/summary`는 하위 호환용이며 신규 FE는 호출하지 않습니다.

```json
{
  "isSuccess": true,
  "code": "ANALYSIS200",
  "message": "분석 결과 조회에 성공했습니다.",
  "result": {
    "analysisId": "8c1b24c0-3186-4ee5-a679-74acb055b001",
    "summaryStatus": "COMPLETED",
    "summary": "이미지에서 생성이나 변조가 의심되는 신호가 확인되어 주의가 필요합니다. AI 생성 의심 신호가 확인되었습니다. 이미지 변조 의심 신호는 뚜렷하지 않았습니다.",
    "detailedReasons": [
      {"type":"GENERATION","title":"AI 생성 의심 신호","description":"AI 생성 분석에서 의심 기준 이상의 점수가 확인되었습니다."}
    ],
    "actionGuides": [
      {"title":"송금과 개인정보 제공 멈추기","description":"요청한 사람과 실제 용도를 확인할 때까지 송금하거나 개인정보를 보내지 마세요."},
      {"title":"공식 연락처로 확인하기","description":"이미지에 적힌 번호 대신 공식 홈페이지에서 연락처를 찾아 확인하세요."},
      {"title":"이미지 출처 확인하기","description":"공식 홈페이지의 게시물이나 원본 자료와 비교해 보세요."}
    ],
    "reassurance": "서두르지 않아도 됩니다. 판단이 어렵다면 믿을 수 있는 사람과 함께 확인해 보세요.",
    "summaryModel": "configured-gemini-model",
    "summarizedAt": "2026-11-25T06:30:00.000Z"
  }
}
```

그 외 상태의 `result` 일부 예시는 다음과 같습니다.

```json
[
  {"summaryStatus":"PENDING","summary":null,"detailedReasons":[],"actionGuides":[],"reassurance":null},
  {"summaryStatus":"FAILED","summary":null,"detailedReasons":[],"actionGuides":[],"reassurance":null},
  {"summaryStatus":null,"summary":null,"detailedReasons":[],"actionGuides":[],"reassurance":null},
  {"summaryStatus":"COMPLETED","summary":"기존에 저장된 요약입니다.","detailedReasons":[],"actionGuides":[],"reassurance":null}
]
```

PENDING이면 요약 영역만 로딩 상태로 표시합니다. FAILED나 null이면 AI 상세를 계속 표시하고 요약 영역을 생략할 수 있습니다. 기존 COMPLETED는 기존 summary를 표시하며 빈 목록과 null인 조언 영역을 생략합니다. 조회 시 Gemini를 다시 호출하지 않습니다.

신규 FE는 상세 GET 하나만 사용하며 PENDING이면 같은 GET을 재조회합니다. IMAGE 이외에는 요약 상태 및 문자열 필드는 null, 배열은 []입니다. 기존 요약 생성·저장 및 검사 기록 조회는 변경하지 않습니다.

## 이미지 재검사

일반 IMAGE 업로드와 선택한 전체 파일은 IMAGE로 전달한다. BE가 실제로 추출한 사진 영역만 SCREEN_CROP으로 전달한다. 일반 업로드의 촬영 출처는 알 수 없으므로 원본 전용 기준을 추가하지 않는다. TEXT 및 OCR 요청은 기존 형식을 유지한다.

- CuRe-probe-pe-core-l14-336- 계열은 원점수 0.5 이상, STRIDE-weighted-a3f991f22cf6-fb320ab4dc50-v1은 0.9994966983795166 이상을 의심으로 판정한다. 표시용 반올림 점수는 판정에 쓰지 않는다.
- 재검사 시 AI가 CuRe → C21, STRIDE → TruFor → F203 순으로 실행한다. BE는 실제 전송 바이트의 SHA-256과 요청·분석·요소 ID, 출처를 대조한다. 다른 요청의 응답은 ANALYSIS503으로 거절한다. 각 축의 단계 순서, 버전, 점수와 임계값의 관계, 정책 해시 및 최종 판정을 검증한다.
- 유효한 경고를 보존한다. 1차 실패는 FAILED와 null을 유지한다. 경고 없이 후속 검사가 누락되거나 검증에 실패하거나 중단되면 SUCCEEDED와 INCONCLUSIVE를 반환한다. 전체 마감 초과는 기존 ANALYSIS503으로 처리한다.
- 두 분석 POST는 기존 생성 응답 형식을 유지한다. aiGenerationScore는 생성 축의 최종 displayScore를 사용한다. 분석 상세의 models, overallResult, guides와 기록 상세의 modelResults, Gemini 요약 입력이 동일한 최종 판정을 사용한다. 기록 상세에도 aiGenerationScore를 제공한다. 판정이 바뀐 축은 1차 설명을 제외한다. aiRiskLevel은 별도의 사기 위험도다.
- 1차 모델 정보와 판정은 보존한다. recheck JSONB에는 검증 및 적용 상태, 출처 유형, 최종 판정, 경고 모델, 단계별 모델·버전·상태·소요 시간 및 검증된 최종 표시 정수(finalDisplayScore)만 기록한다. 내부 근거는 공개 응답에 포함하지 않는다.

### 재검사 점수 표시

- 생성 축은 C21, 변조 축은 TruFor 경고 시 TruFor, TruFor 통과 후에는 F203의 점수를 사용한다. 유효한 CLEAR와 WARNING 모두 최종 판정 단계의 점수를 기존 방식으로 100배 후 반올림한다. 0점도 표시한다. 표시값은 확률이 아니며 FE에서 판정을 다시 계산하지 않는다.
- 1차 경고로 재검사를 생략하거나 재검사가 비활성화된 경우 기존 점수를 유지한다. 재검사 중단, SCORE_ONLY, 응답 누락, 정책 검증 실패로 판단 불가가 된 경우 점수는 null이다. 중간 단계 점수를 대신 사용하지 않는다.
- 기존 기록은 다시 분석하지 않는다. 최종 점수를 저장하지 않았던 기록은 판정이 같으면 종전 1차 점수를 유지하고 판정이 바뀌었으면 null을 유지한다. 모델명과 버전은 기존과 동일하게 1차 모델을 가리킨다.
