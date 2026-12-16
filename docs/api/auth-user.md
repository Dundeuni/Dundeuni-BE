# Local Auth/User API

이메일·비밀번호 인증을 구현한다. 카카오/구글 로그인, 이메일 소유권 인증, 비밀번호 재설정, 회원 탈퇴는 이번 범위가 아니다. 이메일 인증 전에는 가족 초대 등에서 이메일 소유권을 신뢰하지 않는다. 소셜 로그인은 제공자 고유 ID를 별도로 저장하고 이메일 일치만으로 기존 계정을 자동 연결하지 않아야 한다.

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
| POST   | `/api/auth/signup`  | 없음                | 회원가입 + 자동 로그인, 201 |
| POST   | `/api/auth/login`   | 없음                | 이메일 로그인, 200          |
| POST   | `/api/auth/refresh` | Refresh Token 본문  | 토큰 쌍 갱신, 200           |
| GET    | `/api/auth/me`      | Bearer Access Token | 현재 사용자, 200            |
| POST   | `/api/auth/logout`  | Bearer Access Token | 현재 세션 폐기, 200         |

### 가입

```json
{
  "email": "tester@example.com",
  "password": "local-password-123",
  "nickname": "든든이"
}
```

이메일은 앞뒤 공백 제거·소문자화, 최대 254자. 비밀번호는 10~128자로 앞뒤 공백을 보존하며 임의 절단하지 않는다. 닉네임은 앞뒤 공백 제거 후 2~30자, 제어문자 불가. 이메일 UNIQUE 충돌은 동시 가입에서도 409. 비밀번호·해시·Refresh Token은 로그에 기록하지 않는다.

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

운영 환경은 별도 TLS·DB 백업·접근 제한·배포 비밀값·다중 서버 요청 제한을 갖춘 후 사용한다. 카카오·구글은 실제로 구현하지 않았고 가짜 토큰이나 성공 응답도 제공하지 않는다.

검증 환경에서 TypeScript 검사, Nest 빌드, HTTP·실제 PostgreSQL 테스트 96개가 통과했다. 기존 `V1_DB_TEST` 전용 11개는 별도 활성화 조건으로 제외했다. 저장소의 ESLint 9 설정 파일이 없어 기존 `npm run lint`는 실행되지 않으며, 변경 파일은 Prettier 검사를 통과했다. 실제 Android 연동·소셜 로그인·운영 배포는 검증 범위에 포함하지 않는다.
