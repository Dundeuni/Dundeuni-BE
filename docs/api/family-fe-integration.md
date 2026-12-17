# Family FE integration guide

BE branch: `qa/all-features`. API contract changes are in the current branch commit (see `git rev-parse HEAD` after checkout). No main merge or production deployment is included.

## Local BE

Compose workflow remains supported: use the isolated `compose.local.yml` PostgreSQL service and `npm run local:setup`; that script permits only its fixed local URL and never migrates an arbitrary database.

For macOS Homebrew PostgreSQL without Docker, use PostgreSQL 17 and a separate cluster/data directory and port. Do not reuse the existing 5432 cluster. In this task a PostgreSQL 17.11 test instance was run at `127.0.0.1:55432` with DB/user `dundeuni_test`. Keep `DATABASE_URL` and `FAMILY_TEST_DATABASE_URL` in an untracked, mode-600 temporary env file and load it only for test/server commands. Confirm the target with `psql ... -c 'select current_database(), current_user'` before migration. The existing `local:setup` intentionally accepts only its Compose URL; do not relax that allowlist for a different DB. Apply migrations only after independently confirming the dedicated test target.

Run `npm run start:dev` with test-only `PORT`/`DATABASE_URL` settings. The server API base URL is `http://localhost:<PORT>/api`; Swagger is `/api/docs`. Android emulator uses `http://10.0.2.2:<PORT>/api`. A physical device can use the host LAN address when the server binds to a reachable interface and the firewall allows the port; do not expose it publicly.

Never put real passwords, tokens, or secrets in the repository. This task did not modify `.env`.

## Authentication and response format

Every endpoint requires `Authorization: Bearer <access token>` from the existing login flow and a valid, non-revoked DB session. Responses use `{isSuccess, code, message, result}`. `401 AUTH401` means refresh/login is required. `403 COMMON403` means membership or role is insufficient. `409 COMMON409` means already joined or family capacity conflict. `400 COMMON400` indicates invalid invitation/consent/input. `429 COMMON429` includes `Retry-After` for invitation checks. `503 COMMON503` indicates server configuration or the unavailable safe-code reauthentication verifier.

## API inventory

| Status | Method and endpoint | Access | Purpose |
| --- | --- | --- | --- |
| New | POST `/api/family` | Authenticated, not already a member | Create group; caller becomes ADMIN |
| Existing | GET `/api/family` | Any authenticated user | Family membership or null |
| Changed | GET `/api/family/members` | Family member | Members with `memberId`, `name`, role and shared latest risk |
| Changed | GET `/api/family/dashboard` | Family member | Family capacity and same member list |
| Existing | POST `/api/family/invitations` | ADMIN | Issue or rotate invitation |
| Existing | POST `/api/family/invitations/verify` | Authenticated | Check code without consuming it |
| Existing | POST `/api/family/invitations/accept` | Authenticated non-member | Join; sharing defaults OFF |
| New | DELETE `/api/family/members/{memberId}` | ADMIN | Disconnect a MEMBER of this family |
| New | DELETE `/api/family/membership` | MEMBER | Leave own family |
| Existing | GET/PATCH `/api/family/sharing-settings` | Family member | Own text/image sharing consent |
| Existing | GET/PATCH `/api/family/sync-settings` | GET member, PATCH ADMIN | Synchronization mode |
| Existing | GET/PATCH `/api/family/notification-settings` | Family member | Store notification preferences; no delivery |
| Existing | GET `/api/family/safe-code` | Family member | Read configured/question status only |
| Unavailable | PATCH `/api/family/safe-code` | ADMIN plus fresh reauthentication | Currently returns 503 without auth verifier; do not expose edit as working |

All successful JSON is wrapped. Group creation body: `{"name":"든든이 가족"}`. It returns `familyId`, `familyName`, `role: "ADMIN"`, `memberCount`, `maxMembers`, and `remainingSlots`. Disconnect returns `{disconnected: true|false}`; leave returns `{left: true}`. A disconnected/left member is immediately excluded from family reads; account and personal analysis records remain.

Example member item:

```json
{"memberId":"user-uuid","name":"김민수","role":"MEMBER","joinedAt":"2026-12-18T00:00:00.000Z","recentAnalysisAt":null,"recentRiskLevel":null,"protectionStatus":null}
```

Use `name` only for display. Use `memberId` for stable identity, keys, and the administrator disconnect path. `name` is read from `User.nickname`, not copied into family data.

## UI flow and refresh

1. Call `GET /api/family`; null means show the create/join screen.
2. Creator calls `POST /api/family`, then `POST /api/family/invitations`; show the returned code and expiry.
3. Invitee calls verify with `{"code":"DN-1234-FAM"}`, then accept with the same body.
4. Both users reload family, members, dashboard, and sharing settings. Render ADMIN controls only for `role === "ADMIN"`.
5. Sharing consent is per user and content type. Obtain `requiredConsentVersion` and send it when enabling an individual switch. Joining defaults to OFF. After leave/disconnect and rejoin, request consent again; never restore it in FE.
6. On disconnect or leave success, clear family-scoped cached data and refetch `GET /api/family`. A member may create/join another group. ADMIN cannot leave or be removed under current policy.

The safe-code question/status can be displayed from GET. Hide or disable create/edit: PATCH cannot succeed until the auth reauthentication verifier exists. Never ask FE to send or cache the answer as if it were saved.

## Test accounts and local integration

Use the existing signup/login APIs twice with distinct credentials and nicknames; retain each login's own bearer token. No test-only account creation or auth bypass endpoint exists. Integration scenario: account A creates group and invitation; account B verifies and accepts; both fetch names/roles; B grants consent with the current version and shares a completed analysis if local AI configuration supports it; A confirms only consented risk appears; B withdraws and A confirms it disappears; A disconnects B and B receives 403 on family reads; issue a fresh invitation and rejoin; B leaves and family reads return 403. The real analysis API may depend on external AI services; distinguish fixture coverage from live analysis.

Verified: family PostgreSQL E2E (19/19), full suite (36 suites passed, 11 optional suites skipped; 760 passed, 154 skipped), typecheck, build, and lint. The running server loaded on the isolated test configuration. A two-account live signup/login and full API journey was not completed; email verification in the existing test flow uses an in-process mail mock. Use Mailpit at `http://localhost:8025` for local email verification when configuring a live signup flow. Real AI-backed analysis was not live-tested; sharing query behavior is covered by PostgreSQL fixtures.

## Safe-code follow-up and scope

Safe-code read and existing fail-closed write logic remain. Missing capability is a fresh, single-use reauthentication credential bound to user ID, family ID, and safe-code write action, with expiry, replay prevention, and a verifier provider registered for `FamilyReauthentication`. Future changes should be confined to the auth reauthentication issuance/verification service and module provider wiring in `src/domains/auth/`, plus `src/domains/family/family.module.ts` integration and tests. Expected impact: one new authenticated reauthentication flow and provider binding; no changes to login/session behavior or safe-code hashing. Auth files were not modified in this work.

FCM, push delivery, SOS, billing/subscriptions, invitation links, admin transfer, and family dissolution are excluded. No DB migration or environment variable additions are made by this change.
