# Local Auth/User API

이메일 인증번호 발송·확인과 이메일·비밀번호 인증을 구현한다. 로컬 신규 가입은 이메일 인증이 필수다. 소셜 첫 로그인은 제공자가 검증한 고유 ID로 계정을 만든다. 기존 계정의 로그인은 변경하지 않는다. 카카오·구글 로그인은 아래 소셜 로그인 절차를 지원한다. 회원 탈퇴·소셜 계정 연결/해제는 별도 범위다. 비밀번호 재설정은 가입 이메일 인증 후 새 비밀번호를 설정하는 흐름으로 지원한다. 기존 계정의 이메일은 소유권이 검증됐다고 소급해서 간주하지 않는다. 소셜 로그인은 제공자 고유 ID를 별도로 저장하고 이메일 일치만으로 기존 계정을 자동 연결하지 않아야 한다.

## 로컬 실행

Node.js 20.19+와 실행 중인 Docker Desktop이 필요하다.

```bash
npm ci
npm run local:setup
npm run start:dev
```

- `local:setup`: `.env`가 없을 때만 생성하고 임의 JWT 비밀값을 기록한다. 기존 `.env`는 덮어쓰지 않는다.
- 전용 PostgreSQL: `127.0.0.1:55432`, DB/사용자/개발용 암호 `dundeuni`.
- 기존 `.env`가 전용 로컬 DB와 다르면 setup은 중단한다. 운영·공유 DB에 적용하지 않는다.
- 앱 기본 바인딩: `127.0.0.1:3000`. Android 에뮬레이터에서는 `http://10.0.2.2:3000/api`.
- 실제 폰에서 테스트하려면 `HOST=0.0.0.0`, PC LAN 주소 및 로컬 방화벽을 별도로 설정한다. 운영은 HTTPS 필수.
- Swagger: `http://localhost:3000/api/docs`.
- DB 중지: `npm run local:db:stop`. 볼륨을 삭제하지 않아 계정은 유지된다.

## 엔드포인트

| Method | Path                | 인증                | 동작                        |
| ------ | ------------------- | ------------------- | --------------------------- |
| POST | `/api/auth/email/send-code` | 없음 | 인증번호 발송, 200 |
| POST | `/api/auth/email/verify-code` | 없음 | 인증번호 확인, 200 |
| POST | `/api/auth/kakao` | 없음 (본문에 카카오 Access Token) | 카카오 로그인/첫 가입, 200 |
| POST | `/api/auth/google` | 없음 (본문에 Google ID Token) | 구글 로그인/첫 가입, 200 |
| POST   | `/api/auth/signup`  | 없음                | 회원가입 + 자동 로그인, 201 |
| POST | `/api/auth/password/reset` | PASSWORD_RESET 인증 토큰 | 비밀번호 변경 및 모든 기기 세션 폐기, 200 |
| POST   | `/api/auth/login`   | 없음                | 이메일 로그인, 200          |
| POST   | `/api/auth/refresh` | Refresh Token 본문  | 토큰 쌍 갱신, 200           |
| GET    | `/api/auth/me`      | Bearer Access Token | 현재 사용자, 200            |
| POST   | `/api/auth/logout`  | Bearer Access Token | 현재 세션 폐기, 200         |

### 이메일 인증

1. `POST /api/auth/email/send-code`에 `{ "email": "tester@example.com", "purpose": "SIGNUP" }`을 전송한다.
   성공 응답의 `result`는 `{ "expiresIn": 180, "resendAfter": 60 }`. 번호는 응답이나 로그에 포함하지 않고 이메일로만 발송한다.
2. `POST /api/auth/email/verify-code`에 `{ "email": "tester@example.com", "code": "123456", "purpose": "SIGNUP" }`을 전송한다.
   성공 응답의 `result`는 `{ "emailVerificationToken": "64자리 소문자 16진수", "expiresIn": 600 }`.
3. 가입 요청에 `emailVerificationToken`을 함께 넣는다. 토큰은 해당 이메일에만 유효하며, 사용자·세션 생성과 같은 DB 트랜잭션에서 한 번만 소비된다.

번호 유효 기간은 3분, 잘못된 번호를 포함해 최대 5회 확인 가능하다. 확인된 번호는 재사용할 수 없다. 재발송 간격은 60초, 이메일별 시간당 최대 5회다. DB에 번호는 HMAC-SHA256, 가입 인증 토큰은 SHA-256으로만 보관한다. 재발송은 이전 번호와 가입 인증 토큰을 무효화한다. SMTP 발송 실패 시 DB 변경을 롤백한다. 같은 이메일의 동시 발송은 PostgreSQL 트랜잭션 잠금으로 직렬화한다.

- `400 / AUTH400`: 번호 오류·만료·시도 초과·번호 재사용, 가입 인증 토큰 불일치·만료·사용 완료.
- `400 / COMMON400`: 이메일·번호·토큰 형식 오류.
- `429 / AUTH429`: 60초 재발송 대기, 시간당 발송 한도 또는 IP별 인증 요청 한도.
- `503 / AUTH503`: SMTP 미설정 또는 발송 실패.
- 이메일·토큰·번호를 URL이나 로그에 기록하지 않는다. 기존 IP 제한은 단일 프로세스 기준이며, 외부 공개 시 공유 IP 제한기도 필요하다.
- `email_verifications`는 이메일별 한 행을 유지한다. 만료된 번호는 검증되지 않는다. 개인정보 보관 정책에 따라 시간당 제한 창과 인증 유효 기간이 모두 지난 행을 주기적으로 삭제한다.

#### 로컬에서 메일 확인

기존 `.env`에는 아래 값을 추가한다(`local:setup`은 기존 파일을 덮어쓰지 않는다).

```dotenv
SMTP_HOST=127.0.0.1
SMTP_PORT=1025
SMTP_FROM="든든이 <no-reply@dundeuni.local>"
SMTP_USER=
SMTP_PASSWORD=
```

```bash
docker compose -f compose.local.yml up -d mailpit
npm run prisma:generate
npm run prisma:migrate
npm run start:dev
```

Swagger에서 인증번호를 요청한 후 `http://localhost:8025`에서 메일을 확인한다. Mailpit은 실제 수신함에 전달하지 않는 로컬 SMTP 수신함이다. 실제 이메일 발송 테스트는 `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`, `SMTP_USER`, `SMTP_PASSWORD`를 사용하는 SMTP 제공자 설정으로 변경한다. 포트 465는 TLS, 587은 STARTTLS이며 운영에서는 TLS를 강제한다. TLS 인증서 검증을 해제하지 않는다. 가입 전에 인증 토큰을 받아 전달하도록 프런트도 연결해야 한다.

### 가입

```json
{
  "email": "tester@example.com",
  "password": "local-password-123",
  "nickname": "든든이",
  "emailVerificationToken": "인증번호 확인 API에서 받은 64자리 토큰"
}
```

이메일은 앞뒤 공백 제거·소문자화, 최대 254자. 신규 비밀번호는 8~20자이며 영문·숫자·특수문자를 각각 하나 이상 포함한다. 제어문자는 허용하지 않고 앞뒤 공백은 보존하며 임의 절단하지 않는다. 기존 계정 호환을 위해 로그인은 8~128자를 허용하며 새 비밀번호 조합 규칙을 강제하지 않는다. 닉네임은 앞뒤 공백 제거 후 2~30자, 제어문자 불가. 이미 가입된 이메일은 409. 같은 인증 토큰을 사용한 동시 가입은 한 요청만 성공하며 다른 요청은 400 또는 이미 가입된 경우 409다. 비밀번호·해시·Refresh Token은 로그에 기록하지 않는다.

### 카카오·구글 로그인

Android 앱에서 제공자 SDK 인증을 완료한 후 아래 API로 토큰을 전송한다. 최초 로그인은 회원 생성과 로그인, 이후에는 같은 제공자 고유 ID의 계정으로 로그인한다. 사용자 ID·이메일·닉네임을 클라이언트 입력으로 신뢰하지 않는다. 응답은 기존 `TokenResponseDto`와 동일하며 `/auth/me`, `/auth/refresh`, `/auth/logout`을 그대로 사용한다.

```http
POST /api/auth/kakao
Content-Type: application/json

{ "accessToken": "Kakao Android SDK에서 받은 Access Token" }
```

```http
POST /api/auth/google
Content-Type: application/json

{ "idToken": "Google Credential Manager에서 받은 ID Token" }
```

성공은 `200 / AUTH200`이다. 두 API는 로그인 전 호출하므로 든든이 Bearer 토큰을 붙이지 않는다. 제공자 토큰을 URL·로그·분석 이벤트에 기록하지 않고 HTTPS 본문으로 전송한다. 응답의 든든이 Access/Refresh Token을 기존 앱 세션 저장소에 저장한다.

- 카카오: `/v1/user/access_token_info`에서 만료 여부와 `app_id`를 검사하고 `/v2/user/me`의 사용자 ID가 일치하는지 확인한다. `is_email_valid`와 `is_email_verified`가 모두 true인 이메일만 사용한다. [공식 REST API](https://developers.kakao.com/docs/ko/kakaologin/rest-api)
- 구글: 공식 `google-auth-library`로 서명·issuer·audience·만료를 검증한다. 앱은 **Web OAuth Client ID**를 `serverClientId`로 사용하고, 서버는 같은 값을 허용 audience로 설정한다. `sub`를 계정 식별자로 사용하고 `email_verified=true`인 이메일만 사용한다. [공식 백엔드 검증 안내](https://developers.google.com/identity/sign-in/android/backend-auth)
- 계정 식별 키는 `(provider, subject)`다. 이메일이 나중에 바뀌더라도 같은 제공자 고유 ID는 기존 계정으로 로그인하며, 저장된 이메일을 자동 변경하지 않는다.
- 이메일이 기존 로컬 계정 또는 다른 소셜 계정과 같아도 자동으로 연결하지 않는다. 최초 생성 시 `409 / AUTH409`로 거부하고 기존 로그인 방식을 사용하도록 안내한다. 로그인한 계정에 다른 제공자를 연결하는 API는 이번 범위가 아니다.
- 이메일 미제공 또는 미검증 계정은 `user.email=null`이다. 임의의 이메일·비밀번호를 생성하지 않는다. **프론트는 null 이메일을 표시·마스킹할 때 처리해야 한다.** 닉네임 미제공 시 카카오 사용자/구글 사용자를 사용한다.
- 소셜 계정은 `passwordHash=null`이며 이메일·비밀번호 로그인과 비밀번호 재설정으로 로컬 계정으로 전환할 수 없다. 비밀번호 재설정 발송은 기존과 동일한 200 응답을 주지만 소셜 전용 계정에는 메일을 발송하지 않는다.
- 제공자 토큰은 저장하지 않는다. 제공자 고유 ID와 서비스 세션만 저장한다. 서비스 로그아웃은 든든이 세션만 폐기하며 카카오·구글 계정 로그아웃/연결 해제는 별개다.
- 제공자 고유 ID 단위 DB 잠금으로 동시 첫 로그인 계정 중복을 방지한다. 계정·연결·세션 생성 및 토큰 발급 실패는 한 트랜잭션에서 롤백한다.

| HTTP | 코드 | 의미 |
| --- | --- | --- |
| 400 | COMMON400 | 토큰 필드 누락·형식·길이 오류 |
| 401 | AUTH401 | 무효·만료·위조·다른 앱의 제공자 토큰 |
| 409 | AUTH409 | 같은 이메일의 기존 계정이 있어 자동 가입 불가 |
| 429 | AUTH429 | IP별 인증 요청 한도 초과 |
| 503 | AUTH503 | 앱 설정 없음 또는 제공자 인증·인증서 조회 네트워크 장애 |

#### 개발자 콘솔 설정 및 로컬 테스트

백엔드 `.env`에 아래 값을 설정한다. 빈 값인 경우 해당 소셜 로그인 API만 503으로 실패하며, 로컬 로그인은 계속 사용할 수 있다.

```dotenv
KAKAO_APP_ID=카카오_앱_설정의_숫자_ID
GOOGLE_CLIENT_IDS=Google_Web_OAuth_Client_ID.apps.googleusercontent.com
```

`GOOGLE_CLIENT_IDS`는 필요한 Web Client ID 여러 개를 쉼표로 구분할 수 있다. **Client Secret, 카카오 Admin Key, 네이티브 앱 키를 이 값에 넣지 않는다.** 이 구현은 카카오 Android SDK Access Token과 Google ID Token 교환 방식이므로 백엔드에 OAuth Client Secret이나 리다이렉트 URL을 요구하지 않는다.

1. 팀에 기존 개발자 앱/프로젝트가 있으면 같은 앱을 사용한다. 카카오는 앱 등록 후 Android 패키지명과 각 개발자 디버그 키 해시를 등록하고 카카오 로그인을 활성화한다. 네이티브 앱 키는 프론트의 Kakao SDK 초기화에 사용한다. [카카오 Android 설정](https://developers.kakao.com/docs/en/android/getting-started)
2. 구글은 같은 Cloud 프로젝트에 Android OAuth Client(패키지명+디버그 SHA-1)와 Web OAuth Client를 만든다. 프론트와 백엔드에 **같은 Web Client ID**를 설정한다. 로컬 테스트 기기/에뮬레이터에는 Google 계정으로 로그인해야 한다. [공식 Android 설정](https://codelabs.developers.google.com/sign-in-with-google-android)
3. 현재 Android 앱의 applicationId는 `com.dundueni.app`이다. 디버그 인증서 값은 개발자마다 다르므로 각자 생성한 값을 등록한다. 배포용 인증서 등록은 별도다.
4. `npm ci`, `npm run prisma:generate`, `npm run prisma:migrate` 실행 후 서버를 재시작한다. Android 기본 에뮬레이터에서는 `http://10.0.2.2:3000/api`를 사용한다. 공개 환경은 HTTPS 필수다.
5. 프론트에서 카카오 SDK의 `accessToken` 또는 Credential Manager의 `idToken`을 해당 API로 보내고, 응답의 든든이 세션 토큰을 저장한다. 사용자 취소는 앱에서 처리하고 로그인 API를 호출하지 않는다.

일반 테스트는 제공자 실계정을 사용하지 않는다. Google은 임시 RSA 키로 서명한 토큰과 테스트 인증서로 **실제 공식 검증 로직**을 실행하고, Kakao HTTP 응답은 앱 ID·고유 ID·만료·이메일 검증 상태별로 모의한다. PostgreSQL 테스트는 최초 가입·동시 로그인·이메일 충돌·세션 갱신/로그아웃·실패 롤백을 검증한다. 실제 SDK UI와 제공자 실계정 로그인은 앱 등록 및 프론트 연결 후 별도로 검증해야 한다.

### 비밀번호 재설정

1. 인증번호 발송·확인 API 모두 `purpose: "PASSWORD_RESET"`을 전달한다. 가입 화면은 `SIGNUP`을 사용하며 생략 시에도 `SIGNUP`이다. `null`이나 다른 값은 400이다.
2. 인증 확인에 성공하면 받은 토큰을 아래 요청에 넣는다. 인증번호는 3분, 확인 후 토큰은 10분 유효하다.
3. 성공 후 로그인 화면으로 이동한다. 모든 기기의 Access/Refresh Token은 즉시 무효가 되며 자동 로그인하지 않는다.

```http
POST /api/auth/password/reset
Content-Type: application/json
```

```json
{
  "email": "tester@example.com",
  "emailVerificationToken": "PASSWORD_RESET 인증 확인에서 받은 64자리 토큰",
  "newPassword": "ValidPass123!",
  "confirmPassword": "ValidPass123!"
}
```

성공 응답은 `{ "isSuccess": true, "code": "AUTH200", "message": "비밀번호가 변경되었습니다. 다시 로그인해 주세요.", "result": null }`이다.

- 새 비밀번호는 회원가입과 같은 8~20자·영문·숫자·특수문자 규칙을 사용하며 확인값이 일치해야 한다(`400 / COMMON400`).
- 이전 비밀번호와 같은 값은 `400 / AUTH400`. 인증 토큰은 올바른 변경이 완료될 때만 소비하므로, 입력 오류를 고친 뒤 재시도할 수 있다.
- 토큰은 이메일과 목적에 묶이며 다른 목적으로 전환하거나 재사용할 수 없다(`400 / AUTH400`). 이메일당 활성 인증은 한 개다. 목적이 달라도 재발송 간격·시간당 제한은 공유하며, 새 발송은 기존 인증을 무효화한다.
- 없는 이메일로 재설정 번호를 요청해도 같은 200 응답이지만 메일은 발송하지 않는다. 가입 여부를 응답으로 노출하지 않는다.
- 비밀번호 변경, 인증 토큰 소비, 모든 세션 폐기는 한 트랜잭션이다. 이전 비밀번호로 검증 중이던 로그인도 DB에서 기존 해시를 다시 확인해 재설정 후 세션을 생성하지 못한다.
- 새 migration은 목적 필드를 추가하면서 이전 버전의 진행 중인 이메일 인증을 만료시킨다. 배포 후 번호를 다시 요청해야 한다. 기존 계정의 비밀번호나 세션은 migration 자체로 바뀌지 않는다.

### 로그인

```json
{ "email": "tester@example.com", "password": "local-password-123" }
```

가입 성공과 로그인·갱신 성공은 같은 `result` 구조를 사용한다.

```json
{
  "isSuccess": true,
  "code": "AUTH200",
  "message": "로그인에 성공했습니다.",
  "result": {
    "user": {
      "id": "UUID",
      "email": "tester@example.com",
      "nickname": "든든이",
      "createdAt": "ISO8601"
    },
    "tokenType": "Bearer",
    "accessToken": "JWT",
    "refreshToken": "64-character-random-hex",
    "expiresIn": 900,
    "refreshExpiresAt": "ISO8601"
  }
}
```

가입은 `AUTH201` 코드. `expiresIn`은 초 단위. `GET /me`는 공개 user 필드를 result로 반환하고, 로그아웃의 result는 null.

### 갱신·로그아웃

```json
{ "refreshToken": "로그인에서 받은 64자리 토큰" }
```

- Access Token: HS256, 15분, issuer `dundeuni`, audience `dundeuni-app`, 사용자 sub와 세션 sid 포함.
- JWT 비밀값: `JWT_ACCESS_SECRET`에 최소 32바이트의 임의 값. 예제값은 거부한다.
- Refresh Token: 32바이트 난수, DB에는 SHA-256만 저장. 별도 JWT_REFRESH_SECRET은 사용하지 않는다.
- 세션 절대 유효 기간: 최초 로그인부터 14일. 갱신으로 연장하지 않는다.
- Refresh Token은 매번 교체. 이전 값의 재사용 또는 동시 갱신 중 한 요청은 401. 클라이언트에서 갱신 요청을 직렬화하고 새 토큰 쌍을 저장한다.
- Access Token이 만료돼도 유효한 Refresh Token으로 갱신할 수 있다. 로그아웃 전에 만료됐으면 갱신 후 로그아웃한다.
- 로그아웃은 현재 세션의 Access/Refresh Token을 DB에서 즉시 무효화한다. 다른 기기 로그인은 유지한다.
- 응답을 받지 못했다면 동일한 Bearer Access Token으로 로그아웃을 재시도할 수 있다. 서명과 토큰 만료를 검증하고, 본인의 세션이 만료 전이며 이미 폐기된 경우에도 HTTP 200, `AUTH200`, `result: null`을 반환한다. 최초 폐기 시각은 바뀌지 않는다.
- 만료된 JWT, 존재하지 않거나 만료된 세션, 사용자 불일치는 로그아웃에서도 401 `AUTH401`이다. DB 장애는 성공으로 처리하지 않는다. 갱신과 로그아웃이 겹쳐 갱신이 먼저 성공해도 로그아웃이 완료된 뒤에는 새 토큰 쌍도 사용할 수 없다.
- 클라이언트는 로그아웃 중 내 정보 재조회를 보류하고, 로그아웃 성공 또는 갱신의 401 `AUTH401`로 세션이 종료되면 해당 세션의 로컬 정보만 지운다. 네트워크 오류와 서버 장애는 인증 거절과 구분한다.
- 과거 Access Token은 갱신만으로 폐기되지 않고 원래 15분 TTL까지 사용 가능하다. 로그아웃 후에는 같은 세션의 로그아웃 확인 외 모든 인증 요청이 거부된다. 세션 만료 후에는 로그아웃 확인도 거부된다.
- Android는 토큰을 안전한 저장소에 저장하고 로그에 노출하지 않는다.

## 오류

`{ "isSuccess": false, "code": "...", "message": "...", "result": null }`

| HTTP | code      | 이유                                   |
| ---- | --------- | -------------------------------------- |
| 400  | COMMON400 | 이메일·암호·닉네임·갱신 토큰 형식 오류 |
| 401  | AUTH401   | 잘못된 로그인 또는 토큰/세션 무효      |
| 409  | AUTH409   | 중복 이메일                            |
| 429  | AUTH429   | IP·인증 경로당 1분 20회 초과           |
| 500  | COMMON500 | 서버 비밀값 미설정 또는 DB 오류        |

없는 이메일과 잘못된 비밀번호는 같은 401 응답을 반환한다. 가입 API의 중복 이메일 응답은 계정 존재 여부를 드러낼 수 있다. 단일 프로세스 요청 제한을 적용하며 여러 서버 운영 전에는 공유 제한기를 도입한다. 프록시 뒤에서는 클라이언트가 임의 지정한 X-Forwarded-For를 신뢰하지 말고 신뢰할 프록시만 설정해야 한다.

## 분석 API와 DB 영향

- 기존 `/api/analysis`의 임시 `development-user` 우회를 제거했다. 실제 토큰과 유효한 DB 세션이 필수다.
- 로그인 응답의 Access Token을 `Authorization: Bearer <token>`으로 보내면 해당 사용자의 ID로 저장한다.
- 신규 테이블 `users`, `auth_sessions`만 추가. 기존 분석 행이나 과거 migration을 수정하지 않는다.
- 기존 `development-user` 기록은 새 가입 사용자에게 임의 귀속하지 않는다.
- 인증되지 않은 기존 분석 클라이언트는 이제 401을 받으므로 FE에서 로그인 후 헤더를 연결해야 한다.
- 작업 기준은 현재 `origin/dev`. 다른 기능 브랜치의 History/전화/가족공유를 합칠 때도 AuthSessionGuard로 보호해야 한다. 오래된 AccessTokenGuard만 사용하면 로그아웃 DB 세션 검증이 빠지므로 사용하지 않는다.

## 검증

```bash
npm run typecheck
npm run build
npm test -- --runInBand
```

일반 HTTP 테스트는 in-memory repository로 비밀번호 해시·JWT·갱신·로그아웃·입력 검증·인증 제한·분석 인증을 검증한다. PostgreSQL 검증은 전용 로컬 DB를 지정할 때만 실행하며 임의 이름의 새 테스트 데이터베이스에 모든 migration을 적용한 뒤 해당 테스트 DB만 정리한다. 테스트 연결 사용자는 로컬 DB 생성 권한이 필요하다. 기존 migration에 public 스키마가 명시되어 있으므로 스키마만 바꿔 공유 DB에서 실행하지 않는다.

```bash
AUTH_TEST_DATABASE_URL='postgresql://dundeuni:dundeuni@127.0.0.1:55432/dundeuni?schema=public' npm run test:auth
```

운영 환경은 별도 TLS·DB 백업·접근 제한·배포 비밀값·다중 서버 요청 제한을 갖춘 후 사용한다. 소셜 로그인은 제공자의 실제 토큰 검증이 성공한 경우에만 서비스 토큰을 발급한다. 테스트용 가짜 성공 경로는 운영 코드에 없다.

인증 테스트는 HTTP 계약, SMTP 프로토콜 발송, 실제 PostgreSQL에서 번호 만료·시도 제한·동시 요청·일회용 가입 인증을 검증한다. PostgreSQL 테스트는 위 환경변수를 지정해야 실행된다. 실제 Android 연동·외부 메일 제공자의 수신함 도착·소셜 로그인·운영 배포는 별도 검증이 필요하다.
