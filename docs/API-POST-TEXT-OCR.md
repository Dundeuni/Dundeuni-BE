# Issue #43 — 분석 POST와 TEXT/OCR 공개 계약

#10 IMAGE HTTP 연동과 #13 TEXT 입력 기능을 유지하면서 기존 `POST /api/analysis`를 확장한다. 저장된 결과는 소유자만 GET /api/analysis/:analysisId 및 GET /api/history/:analysisId에서 조회한다.

| 요청 | Content-Type | Provider | 내부 endpoint |
| --- | --- | --- | --- |
| type=IMAGE, file (sourceType 금지) | multipart/form-data | ImageAnalysisService / HttpImageAnalysisProvider | /internal/v1/image-analyses, models=ALL |
| type=TEXT, sourceType=DIRECT 또는 생략, text | application/json | TextAiWorkflowService / HttpTextAnalysisProvider.analyze | /internal/v1/text-analyses |
| type=TEXT, sourceType=SCREEN_CROP, file | multipart/form-data | GeminiOcrClient → HttpTextAnalysisProvider.analyze | /internal/v1/text-analyses |

sourceType 생략은 #13과 기존 #15 JSON 요청의 하위 호환을 위해 DIRECT로 해석한다. 파일 유무로 캡처를 추정하지 않는다. TEXT+file에는 SCREEN_CROP이 필수이며 공개 DIRECT는 AI 내부 TEXT에 대응한다. `AnalysisType`은 IMAGE/TEXT/URL이며 SCREEN_CROP을 추가하지 않는다. `sourceType`은 공개 DTO의 DIRECT/SCREEN_CROP이다.

SCREEN_CROP에 text만 전달하거나 file을 누락하면 400. DIRECT에 file, IMAGE에 sourceType/text, 지원하지 않는 sourceType, 중복 type/sourceType과 text/file 동시 입력도 400. 기존 TEXT의 trim 및 Unicode 5~3,000자 제한을 유지한다. Multer는 type/sourceType 2개 필드와 1개 파일을 수용한다. IMAGE와 OCR은 기존 확장자·MIME·시그니처·디코딩·업로드 제한을 공유하며 OCR은 10MiB 제한도 DB 삽입 전에 검사한다.

TEXT AI는 TEXT_AI_PROVIDER=http일 때 활성화되며 AI_SERVICE_BASE_URL을 사용한다. IMAGE는 AI_PROVIDER=http과 AI_SERVER_BASE_URL을 사용한다. 토큰·환경파일을 Git에 포함하지 않는다. 직접 입력과 OCR 모두 AI에 text/analysisId/elementId만 JSON으로 보낸다. 응답의 두 ID와 sourceType=TEXT를 검증한 뒤 OCR 요청에 한해 SCREEN_CROP과 quality.ocrUsed=true를 기록한다.

TEXT와 캡처는 Analysis.type=TEXT로 저장하고 완료 응답 메타데이터를 textResult에 저장한다. AI의 text 필드와 원본 이미지는 저장하지 않는다. 기존 QA의 검증된 evidence 및 limitations는 유지하며 OCR 원문 전체를 포함한 설명과 사유 코드는 제외한다. 직접 입력은 기존 200자 preview 정책을 유지하고 캡처 preview는 빈 문자열이다. 30일 만료 및 원본 버퍼 정리를 유지한다. 캡처 생성 시 textResult={sourceType:SCREEN_CROP} 메타데이터만 먼저 저장하여 QUEUED/ANALYZING/FAILED 상태도 입력 출처를 보존한다. 완료 시 검증된 결과로 교체하며 schema/migration 변경은 없다. 이 메타데이터는 AI 분석 결과를 의미하지 않는다.

TEXT 직접 입력과 OCR은 모든 환경에서 JWT Bearer가 필요하며 JWT의 sub로 분석을 저장합니다. IMAGE는 기존 개발용 인증 정책을 따릅니다.

Swagger는 미디어 타입별 스키마를 분리하고 멱등성 키를 선택 헤더 하나로 제공한다. multipart에서 IMAGE는 sourceType 필드 자체를 생략하고, TEXT는 SCREEN_CROP을 선택한다. 문자열은 DIRECT 또는 생략. 멱등성·AI 인증·timeout/abort·오류 변환·AI 컨텍스트 검증·기존 IMAGE 모델별 저장을 유지한다.

테스트는 POST 요청과 AI 전송, 결과 저장 및 상세 조회, 세션 폐기 후 접근 거부를 검사한다. 실제 모델 검증은 AI_E2E_LIVE=1과 격리 AI_E2E_DB_URL, 허용할 HTTPS 호스트 AI_E2E_ALLOWED_HOST, AI 및 Gemini 설정을 제공한 뒤 test/text-ai-live.e2e-spec.ts를 실행한다.


## #43 공개 요청과 처리 순서

```bash
curl -X POST "$BASE_URL/api/analysis" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Idempotency-Key: synthetic-43" \
  -F type=TEXT -F sourceType=SCREEN_CROP -F file=@example.png
```

```text
화면 캡처 → 기존 사진 후보 감지 + 기기 텍스트 후보 → 사용자 선택
  사진 → 기존 원본 또는 선택 영역 → 이미지 모델 → 이미지 결과
  텍스트 → 전체 또는 선택 영역 → BE Gemini OCR → 문자열 → AI JSON → TEXT 결과
직접 입력 → AI JSON → TEXT 결과
```

이미지와 텍스트는 선택한 검사만 실행한다. 갤러리의 파일도 TEXT/SCREEN_CROP으로 별도 제출하면 처리할 수 있다. Android chore/final-polish의 갤러리 기본 경로는 IMAGE만 요청한다. 앱은 최초 202의 번호 후보를 유지하고 기존 상세 GET을 사용한다.  DB 변경은 없다.

| 조건 | 응답 |
| --- | --- |
| 읽을 수 없는 이미지, 단일 프레임·가로/세로 32~8192px·1600만 픽셀 조건 위반 | 400 COMMON400 |
| OCR 결과가 공백뿐이거나 Unicode 4,000자 초과 | 400 COMMON400, AI 호출 없음 |
| 용량 초과 / 형식 불일치 | 413 COMMON413 / 415 COMMON415 |
| 키·모델 미설정, Gemini 장애·쿼터·시간 초과·비정상 결과, AI 장애·검증 실패 | 503 ANALYSIS503 |

실패는 안전 판정으로 표시하지 않는다. Gemini의 JSON은 문자열 text 하나만 허용한다. 호출 재시도와 OCR 대체 경로는 없다. GEMINI_TIMEOUT_MS(기본 15000)는 OCR 구간, AI_REQUEST_TIMEOUT_MS(기본 30000)는 두 호출 전체의 상한이다. 사진 감지·요약과 동일한 GEMINI_API_KEY, GEMINI_MODEL을 사용한다.

Gemini는 별도의 신뢰도 수치를 제공하지 않는다. poorOcrConfidence와 needsReview는 분류기 응답의 값을 보존한다. URL은 추출 문자열 안에서 그대로 전달하며 별도의 URL 목록을 반환하지 않는다.

### 배포와 개인정보

1. BE에서 Gemini 설정과 AI JSON 연결을 확인한다. 모든 인스턴스를 교체한 후 AI 이미지 OCR 경로를 제거한 버전을 배포한다. 예전 BE로 복구하려면 AI 호환 버전을 먼저 복구해야 한다.
2. AI 담당자가 A.X JSON 엔드포인트와 서비스 토큰을 확인한다. AI 저장소의 PaddleOCR 작업자와 의존성 제거는 별도 작업이다. 이미지 모델 경로는 유지한다.
3. 텍스트 검사 시 선택된 이미지가 Google에 전송된다. 업로드 전 사용자 안내와 동의, 처리 계약, 지역 및 보관 설정을 확인한다. [Gemini 약관](https://ai.google.dev/gemini-api/terms)에 따라 무료 서비스에 개인정보·기밀·민감정보를 보내지 않는다. 유료 서비스도 악용 방지를 위한 제한적 기록이 가능하다. 실제 개인정보가 포함될 수 있는 배포는 적합한 유료 프로젝트와 처리 정책 확인 후 진행한다. 요청 본문과 응답, 원본, 키를 로그에 남기지 않는다.

## #33 전화번호 선택 분석

`POST /api/analysis`의 HTTP 202 TEXT·OCR 응답에는 아래 형태의 `result.extractedPhoneNumbers`가 추가됩니다. 기존 `textResult` 구조와 IMAGE 응답은 유지합니다. TEXT·OCR 응답에는 `Cache-Control: no-store`를 설정합니다.

```json
[
  {"phoneNumber":"01012345678","displayNumber":"010-1234-5678","source":"TEXT"},
  {"phoneNumber":"021234567","displayNumber":"02-123-4567","source":"TEXT"}
]
```

- 직접 TEXT는 전체 검증 입력에서 추출합니다. 동일 본문과 Idempotency-Key로 완료 결과를 재사용할 때도 같은 입력에서 재추출합니다. AI 비활성 QUEUED 응답에도 번호가 포함될 수 있습니다. AI 비활성 모드의 키 처리 정책은 기존과 같습니다.
- OCR은 Gemini가 추출한 일시적인 문자열에서만 추출하고 `source`는 `OCR`입니다. 분류기의 poorOcrConfidence=true 또는 완료 OCR 요청의 멱등성 재응답은 `[]`입니다. 누락 문자를 보정하거나 재응답을 위해 OCR을 호출하지 않습니다.
- #19 정책이 허용하는 국내 이동전화·지역전화·070을 지원합니다. 공백, 하이픈, 붙여쓰기, 괄호 지역번호, `+82`를 처리합니다. 대표번호와 `050` 등 #19 정책 밖의 번호는 제외합니다. 정규화 번호를 기준으로 첫 발견 순서대로 중복을 제거해 최대 10개를 반환합니다. 미검출과 무효 번호만 있는 경우 모두 `[]`입니다.
- 날짜·식별 번호의 일부와 계좌번호·주문번호 등으로 표시된 후보는 제외합니다. 전화번호와 형태가 같고 문맥이 없는 숫자의 용도는 확정할 수 없습니다.
- 추출 목록과 OCR 원문은 저장하지 않습니다. 기존 TEXT `textPreview`에는 입력의 앞 200자에 전화번호가 있으면 그대로 포함될 수 있습니다. 이 미리보기 정책은 별도 협의 대상입니다.

FE는 최초 POST의 목록을 화면 상태에 보관하고 `displayNumber`를 표시합니다. 목록이 비면 영역을 숨기고, 상세를 다시 조회할 때 이미 확보한 목록을 덮어쓰지 않습니다. 사용자가 선택하면 요청 중 버튼을 비활성화하고 선택한 한 항목의 `phoneNumber`만 기존 `POST /api/analyses/phone`에 JWT와 함께 보냅니다.

```json
{"phoneNumber":"01012345678"}
```

기존 전화번호 API의 HTTP 201 응답 예시입니다.

```json
{"analysisId":"d734f69e-ce2e-4914-8a2e-230713d37c96","status":"COMPLETED"}
```

전화번호 API는 #19에 있으며 JWT 실패는 401, 유효하지 않은 번호는 400, 사용자별 일일 한도 초과는 429, 외부 연동 실패는 기존 503 계약을 따릅니다. #28 통합 배포에서는 반환된 ID로 `GET /api/history/{analysisId}`의 마스킹된 PHONE 상세를 조회합니다. 추출 경로는 APICK을 호출하거나 전화번호 검사 이용량을 차감하지 않습니다.

#33은 #15를 기반으로 하며 전화번호 API 자체는 #19·#28 통합 배포에 의존합니다. #19와 동일한 `normalizePhone`을 사용합니다. 기존 AI 내부 요청/응답 계약 및 DB 스키마를 사용합니다.
