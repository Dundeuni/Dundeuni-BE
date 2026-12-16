# 검사 기록과 전화번호 조회

인증 헤더에 Bearer Access Token을 전달한다. 서버는 발급된 세션의 소유자, 만료 및 폐기 여부를 검증한다. 미인증 요청은 401 AUTH401이다.

| 메서드 | 경로 | 동작 |
| --- | --- | --- |
| GET | `/api/analysis/history?page=1&limit=20` | 본인 미만료 기록을 생성일과 ID 내림차순으로 조회한다. limit은 1~100이다. |
| GET | `/api/analysis/history/{analysisId}` | 본인 기록의 유형별 상세를 조회한다. 타인, 만료, 미존재 기록은 404다. |
| DELETE | `/api/analysis/history/{analysisId}` | 본인 기록 한 건과 종속 결과를 삭제한다. |
| DELETE | `/api/analysis/history` | 만료된 기록을 포함한 본인 기록을 삭제한다. |
| POST | `/api/analyses/phone` | phoneNumber 문자열을 받아 201과 analysisId, status를 반환한다. |

기록 응답 코드는 ANALYSIS200이다. 목록의 result에는 items, page, limit, total, hasNext가 포함된다. 삭제 결과는 deletedCount다. 기존 `/api/history`의 목록·상세 및 삭제 계약도 유지한다.

- IMAGE는 저장된 요약, 요약 상태, 모델 결과와 재검사 판정을 사용한다.
- TEXT는 최대 200자 미리보기와 저장한 판정·점수·정책 정보를 반환한다. 화면에서 추출한 원문을 다시 만들지 않는다.
- PHONE은 접두부만 남긴 번호와 저장된 위험도·신고 건수·근거·시각을 반환한다. 외부 응답 전문은 저장하지 않는다.

조회 시 AI나 APICK을 다시 호출하지 않는다. 전화번호 검사는 APICK 호출 전에 사용자와 UTC 날짜 기준으로 한도를 원자적으로 예약한다. PHONE_DAILY_LIMIT 기본값은 10이다. 한도를 초과하면 429 USAGE429이며 외부 조회를 실행하지 않는다. 이미 시도한 외부 호출은 실패해도 차감한다.
