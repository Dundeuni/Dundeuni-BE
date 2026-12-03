# Family API (#34)

Swagger는 `/api/docs`에서 제공한다. 모든 라우트는 `Authorization: Bearer <access token>`이 필요하다. 응답은 `{ isSuccess, code, message, result }` 형식을 사용한다.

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

IMMEDIATE 모드에서는 대시보드와 구성원 목록에 공유에 동의한 구성원의 보관 기간 내 완료 검사 시각만 `recentAnalysisAt`으로 제공한다. 공유 철회 시 즉시 null로 응답한다. HOURLY/DAILY는 모드 저장까지만 지원하며 예약 집계 연동 전에는 해당 필드가 null이다. 위험 라벨과 실제 푸시 발송은 후속 연동 범위다. 세이프 암구호는 검증된 재인증 및 변경 알림 경로가 필요하다.
