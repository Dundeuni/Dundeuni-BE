# Family API (#34)

Swagger는 `/api/docs`에서 제공한다. 모든 라우트는 `Authorization: Bearer <access token>`이 필요하다. 응답은 `{ isSuccess, code, message, result }` 형식을 사용한다.

모든 가족 요청은 #39의 AuthSessionGuard로 서명·만료·발급자·대상과 토큰 종류를 확인하고, sid에 해당하는 DB 세션의 소유자와 유효 기간, 폐기 여부를 검사한다. 로그아웃한 기기의 토큰, 없는 세션, 다른 사용자 소유 세션은 즉시 401 AUTH401로 거부한다. 인증 후 가족 소속 및 관리자 권한은 별도로 확인한다.

| 메서드 | 경로 | 성공 | result |
| --- | --- | --- | --- |
| GET | /api/family | 200 | 내 가족 정보. 미가입 시 null |
| GET | /api/family/dashboard | 200 | 가족 ID, 이름, 역할, 정원 및 구성원 |
| GET | /api/family/members | 200 | 같은 가족의 구성원 ID, 역할, 가입 시각과 공유된 최신 검사 시각 배열 |
| POST | /api/family/invitations | 201 | invitationId, code, expiresAt |
| POST | /api/family/invitations/verify | 200 | 가족명, 현재/최대 인원, 남은 자리, expiresAt |
| POST | /api/family/invitations/accept | 201 | familyId, role, sharingEnabled |

확인과 수락 요청은 `{"code":"DN-8842-FAM"}`이다. 코드는 24시간 동안 1회 수락할 수 있다. 검증 성공은 코드를 소비하지 않으며, 가입 직후 공유는 OFF다. 만료·폐기·사용 및 유효하지 않은 코드는 동일한 400으로 응답한다. 이미 소속된 사용자와 정원이 찬 가족의 수락은 409다. 관리자만 발급할 수 있으며 미가입자는 대시보드와 멤버 목록에서 403을 받는다. 제한 응답은 429 및 초 단위 `Retry-After`를 제공한다.

초대 처리에는 모든 인스턴스에 같은 `FAMILY_INVITATION_SECRET`이 필요하다. IP 판정은 Express의 요청 IP를 사용한다. 프록시 뒤에서 운영할 경우 실제 연결 토폴로지에 맞게 신뢰 프록시를 구성해야 한다.

P0 필드명은 현재 Swagger 기준이다. Notion 계약은 권한 문제로 대조하지 못했다. 표시명과 방장 표시명은 사용자 프로필 연동, 초대 링크는 공유 도메인 정책, 월 검사 이용량과 갱신일은 서버 구독·이용량 연동이 필요하다. 그룹 생성은 검증된 결제 서버가 호출하는 내부 경로를 사용한다.

## P1 설정

| 메서드 | 경로 | 동작 |
| --- | --- | --- |
| GET/PATCH | /api/family/sharing-settings | 본인 공유 설정. ON 요청은 `sharingEnabled: true`와 현재 `consentVersion`을 전달 |
| GET/PATCH | /api/family/sync-settings | `syncMode` 조회 및 관리자 변경. 허용 값은 IMMEDIATE, HOURLY, DAILY |
| GET/PATCH | /api/family/notification-settings | 본인의 Danger/Caution/SOS 수신 설정. PATCH는 세 Boolean을 함께 저장 |

공유 안내 게시 후 `FAMILY_SHARING_CONSENT_VERSION`을 같은 버전으로 설정한다. 공유 ON은 이 값과 일치하는 동의를 요구하고 최초 동의 시각을 기록한다. 알림 세 항목의 기본값은 false다.

가족 조회는 현재 가족 소속, 공유 설정, 완료 상태 및 보관 기간을 매 요청에서 검사한다. `recentAnalysisAt`, `recentRiskLevel`, `protectionStatus`는 해당되는 검사만 반환한다. 위험 단계는 `SAFE`, `CAUTION`, `DANGER`만 허용하며, 알 수 없는 값은 null이다. 명시적인 SAFE만 PROTECTED로 표시한다. 원본 검사 자료, 공급자 원문, 점수, 상세 이유는 응답에 포함되지 않는다.

- IMMEDIATE는 저장이 완료된 최신 검사를 다음 조회부터 보여준다.
- HOURLY는 마지막 정각까지 완료된 검사 중 최신 검사를 보여준다.
- DAILY는 `FAMILY_DAILY_SYNC_HOUR_KST`에 18~23시를 설정했을 때 마지막 공개 시각으로 끝나는 24시간 내 구성원별 최신 검사를 보여준다. 설정이 없거나 유효하지 않으면 해당 검사 필드가 null이다.
- 공개 시각은 조회에서 적용한다. 백그라운드 배치, 알림 예약 및 FCM 발송은 운영 모듈 연동 범위다.

## 가족 세이프 암구호

| 메서드 | 경로 | 동작 |
| --- | --- | --- |
| GET | /api/family/safe-code | 가족 구성원에게 configured, questionId, questionText, updatedAt, syncMode 반환 |
| PATCH | /api/family/safe-code | ADMIN 및 검증된 재인증을 요구하며 questionId, questionText, answer를 저장 요청으로 사용 |

`FamilyReauthentication` 공급자는 Auth에서 발급한 최신·일회용 재인증 증명을 사용자, 가족, 암구호 변경 동작에 묶어 검증하고 소비해야 한다. 현재 브랜치에는 이 공급자가 없어 ADMIN의 유효한 PATCH 요청은 503, MEMBER는 403을 반환한다. 등록과 변경 모두 재인증을 적용하며, 답은 무작위 솔트를 사용한 scrypt 해시로만 저장한다. 질문은 가족에게 표시되는 텍스트다. 웹 서버 또는 프록시에서 암구호 PATCH의 요청 본문과 인증 헤더를 로그에 남기지 않도록 운영 설정이 필요하다. 변경 알림은 발송 계층 연동 후 연결해야 한다.

## 기존 12개 API 검증

GitHub #34의 공개 정책으로 아래 항목을 검증했다. Notion은 연결된 계정에 404를 반환해 필드명, 필수값 및 상태 코드를 대조하지 못했다.

| 기존 API | GitHub #34 대비 | 권한·DB 동작 |
| --- | --- | --- |
| GET /api/family | 연결 여부 및 가족 요약 제공. 실제 플랜 판별 대기 | JWT 사용자의 멤버십 조회, 미가입 null |
| GET /api/family/dashboard | 정원·구성원·공유 검사 제공. 표시명·구독·이용량 대기 | 멤버십/동의 조건을 DB 조회에 적용, 미가입 403 |
| GET /api/family/members | 구성원·역할·공유 검사 제공. 표시명 대기 | 같은 가족만 조회, 미가입 403 |
| POST /api/family/invitations | 코드·만료 제공. 공유 링크 대기 | ADMIN 전용, 트랜잭션으로 재발급·폐기, 201/403/503 |
| POST /api/family/invitations/verify | 코드 확인·가족명·정원 제공. 방장 표시명 대기 | JWT 필요, 코드 미소비, 200/400/429/503 |
| POST /api/family/invitations/accept | 코드 단일 필수값, 가입 시 공유 기본 OFF | 정원·중복·소비 원자 처리, 201/400/409/429/503 |
| GET /api/family/sharing-settings | 본인 공유 설정·동의 시각 조회 | JWT 사용자만 조회, 미가입 403 |
| PATCH /api/family/sharing-settings | 본인 동의 버전 확인 및 철회 | 사용자 잠금 후 저장, 200/400/403/503 |
| GET /api/family/sync-settings | 가족 동기화 모드 조회 | 구성원에게만 제공 |
| PATCH /api/family/sync-settings | ADMIN 모드 변경 및 조회 시점 적용. 백그라운드 연동 대기 | DB 관리자 확인 및 그룹 잠금, 200/400/403 |
| GET /api/family/notification-settings | 본인 수신 설정 3종 조회 | 멤버십 기준 본인만 조회 |
| PATCH /api/family/notification-settings | 본인 수신 설정 3종 저장. 실제 알림 발송 대기 | 사용자 잠금 후 자신의 행만 수정, 200/400/403 |

인증 실패는 401이다. 모든 Family 응답은 공통 `{ isSuccess, code, message, result }` 형태를 사용한다. 오류 응답 스키마와 429의 `Retry-After`는 Swagger에 표시한다.
