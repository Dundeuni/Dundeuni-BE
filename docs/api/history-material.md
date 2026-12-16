# 검사 자료 보관과 FE 연동

## 적용 순서

배포 대상 DB에 `npx prisma migrate deploy`로 `20261216030000_history_material`을 적용하고 Prisma Client 생성과 빌드를 거쳐 BE를 재시작한다. 기존 행을 수정하거나 이전 검사 자료를 복원하지 않는다. BE 배포 후 FE에서 아래 동의 흐름을 활성화한다.

## 요청별 선택 동의

검사 전 사용자에게 보관 대상, 보관 기한, 삭제 방법을 안내한다. 동의하지 않아도 분석을 이용할 수 있다. **사진 속 얼굴이나 글자는 자동으로 가리지 않는다.** 문자에서도 이름, 주소, 비표준 번호 등은 남을 수 있다. 이 사실을 안내하고 사진과 문자 보관 선택을 계정별로 분리한다. 가족 공유 동의로 대체하지 않는다.

동의한 요청에만 `X-History-Consent: history-v1` 헤더를 추가한다. Bearer 인증은 그대로 사용한다. 아래 두 경로에만 설정하며 파일 또는 JSON 본문에 필드를 추가하지 않는다.

| 요청 | 동의 시 보관 자료 |
| --- | --- |
| POST /api/analysis, IMAGE | 실제 분석한 이미지의 WebP 축소본과 썸네일 |
| POST /api/analysis/image-uploads/{uploadId}/analyses | ORIGINAL 선택 시 전체, PHOTO_REGION 선택 시 잘라낸 영역만 |
| POST /api/analysis, TEXT 직접 입력 | A.X 분석에 사용한 문자를 마스킹한 본문 |
| POST /api/analysis, TEXT + SCREEN_CROP | 선택한 영역에서 Gemini가 추출한 문자를 마스킹한 본문. 캡처 파일은 저장하지 않음 |

이미지 후보 탐지와 업로드 단계에는 보내지 않는다. 화면 문자 선택 시 FE가 자른 영역만 전송한다. 최초 접수 후 동일한 Idempotency-Key로 재시도해도 자료를 추가하거나 덮어쓰지 않는다. 삭제는 기존 기록 삭제 API를 이용한다. 전화번호 검사는 기존 정책을 유지한다.

헤더 생략이나 다른 값은 미동의로 처리한다. 이때 신규 검사에는 분석 결과만 남으며 직접 입력도 `textPreview`는 빈 문자열이다. HTTP 분석이 완료되기 전에는 본문이나 이미지를 보관하지 않는다. AI 비활성 개발 모드의 QUEUED 직접 입력은 동의 시 마스킹된 미리보기만 보관한다.

## 목록과 상세

- GET /api/analysis/history 및 GET /api/history의 이미지 항목에 `thumbnailPath`, `imagePath`가 추가된다. 목록의 기존 Gemini 요약은 유지된다. 텍스트 미리보기는 각각 `targetSummary`, `textPreview`에 최대 200 코드 포인트로 제공한다.
- GET /api/analysis/history/{id}, GET /api/history/{id}, GET /api/analysis/{id}에서 아래 선택 필드를 **result 바로 아래** 읽는다. 필드가 없으면 기존 화면을 유지한다. 최초 POST 후 같은 ID로 조회한다.
- 마스킹된 번호를 재검사에 사용하지 않는다. 검사 직후의 전화번호 추가 검사에는 기존 POST의 `extractedPhoneNumbers`를 사용한다. 텍스트 마스킹은 A.X 입력 및 번호 추출에 영향을 주지 않는다.

이미지 상세 응답 일부

```json
{
  "result": {
    "type": "IMAGE",
    "imagePath": "/api/history/00000000-0000-4000-8000-000000000001/image",
    "thumbnailPath": "/api/history/00000000-0000-4000-8000-000000000001/image?size=thumbnail"
  }
}
```

텍스트 상세 응답 일부

```json
{
  "result": {
    "type": "TEXT",
    "maskedText": "문의 010-****-5678, 인증번호 ******"
  }
}
```

이미지 경로는 BE origin 기준이다. 앱의 기존 Base URL에 /api가 포함되어도 /api를 중복하지 않는다. 본인 Bearer 헤더를 포함한 GET 요청으로 목록에는 썸네일, 상세와 확대에는 본문 이미지를 표시한다. 다른 호스트로 인증 헤더를 전송하지 않는다. 디스크 캐시는 끄고 계정 전환 및 로그아웃 시 메모리 캐시를 비운다.

| 상태 | 처리 |
| --- | --- |
| 200 image/webp | 상세 긴 변 최대 1600px, 썸네일 256px. 확대 저장하지 않으며 EXIF 제거 |
| 400 | UUID 또는 size 오류. size는 detail(기본) 또는 thumbnail |
| 401 | 기존 인증 갱신 절차 적용 |
| 404 | 미보관, 만료, 삭제 또는 다른 사용자. 이미지 없이 결과 표시 |

## 보관 범위와 제한

PostgreSQL의 비공개 history_materials 테이블에 동의 버전, 생성 시각 및 자료를 저장한다. 공개 URL이나 가족 조회에는 포함하지 않는다. 부모 검사 기록과 같은 만료일을 적용하며 만료 즉시 조회를 차단한다. 개별 삭제, 전체 삭제, 만료 정리 시 외래 키로 함께 삭제한다. 만료 정리 작업은 다음 배치에서 물리 삭제한다. DB 백업의 보관 기간과 접근 권한은 별도로 관리한다.

전화번호, 주민등록번호, 계좌·카드번호, 이메일, 인증번호, URL 쿼리와 fragment를 패턴으로 가린다. 결과 근거 및 요약에도 같은 필터를 적용한다. 일반적인 금액, 기관명 등은 남는다. 탐지 대상이 없는 문장은 입력과 동일할 수 있다. URL 경로, 이름·주소, OCR 오인식, 특이한 표기 등 모든 개인정보 제거를 보장하지 않는다. 기존 기록에 대한 소급 마스킹은 수행하지 않는다.
