import {
  SocialProviderService,
  SocialProfile,
} from '../src/domains/auth/social-provider.service';
import { ApiError } from '../src/common/http/api-error';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { Request, Response, NextFunction } from 'express';
import {
  hashRefreshToken,
  AuthTokenService,
} from '../src/domains/auth/auth-token.service';
import { PasswordService } from '../src/domains/auth/password.service';
import { AuthRateLimitGuard } from '../src/domains/auth/auth-rate-limit.guard';
import { AuthRepository } from '../src/domains/auth/auth.repository';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaClient, EmailVerificationPurpose } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import sharp = require('sharp');
import { AppModule } from '../src/app.module';
import { AuthMailService } from '../src/domains/auth/auth-mail.service';
import { PrismaService } from '../src/prisma/prisma.service';

const dbDescribe = process.env.AUTH_TEST_DATABASE_URL
  ? describe
  : describe.skip;

dbDescribe('Local auth with real PostgreSQL (isolated database)', () => {
  let app: INestApplication;
  let db: PrismaClient;
  let admin: PrismaClient;
  const database = `auth_test_${randomUUID().replaceAll('-', '')}`;
  const account = {
    email: 'db@example.com',
    password: 'Db-password-123!',
    nickname: 'DB테스트',
  };
  const delivered = new Map<string, string>();
  let mailFails = false;
  let socialProfile: SocialProfile = {
    provider: 'KAKAO',
    subject: 'initial',
    email: null,
    nickname: '소셜테스트',
  };
  let socialRejected = false;
  const saved: Record<string, string | undefined> = {};
  beforeAll(async () => {
    const url = new URL(process.env.AUTH_TEST_DATABASE_URL!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      throw new Error('Only a local PostgreSQL is allowed');
    admin = new PrismaClient({ datasourceUrl: url.toString() });
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
    url.pathname = `/${database}`;
    url.searchParams.set('schema', 'public');
    for (const key of [
      'DATABASE_URL',
      'JWT_ACCESS_SECRET',
      'ANALYSIS_MAX_FILE_BYTES',
      'ANALYSIS_RETENTION_SECONDS',
      'AI_PROVIDER',
      'GEMINI_SUMMARY_ENABLED',
    ])
      saved[key] = process.env[key];
    Object.assign(process.env, {
      DATABASE_URL: url.toString(),
      JWT_ACCESS_SECRET: 'postgres-auth-test-secret-at-least-32-bytes',
      ANALYSIS_MAX_FILE_BYTES: '10485760',
      ANALYSIS_RETENTION_SECONDS: '86400',
      AI_PROVIDER: 'unavailable',
      GEMINI_SUMMARY_ENABLED: 'false',
    });
    execFileSync(
      process.execPath,
      [path.resolve('node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
      { env: process.env, stdio: 'pipe' },
    );
    db = new PrismaClient({ datasourceUrl: url.toString() });
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideGuard(AuthRateLimitGuard)
      .useValue({ canActivate: () => true })
      .overrideProvider(SocialProviderService)
      .useValue({
        kakao: async () => {
          if (socialRejected) throw new ApiError(401, 'AUTH401', '무효 토큰');
          return { ...socialProfile, provider: 'KAKAO' };
        },
        googleIdToken: async () => {
          if (socialRejected) throw new ApiError(401, 'AUTH401', '무효 토큰');
          return { ...socialProfile, provider: 'GOOGLE' };
        },
      })
      .overrideProvider(AuthMailService)
      .useValue({
        sendCode: async (email: string, code: string) => {
          if (mailFails) throw new Error('SMTP unavailable');
          delivered.set(email, code);
        },
      })
      .overrideProvider(PrismaService)
      .useValue(db)
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    // Drop the socket only when the controller tries to send a successful response.
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (
        req.path === '/api/auth/logout' &&
        req.headers['x-test-drop'] === '1'
      ) {
        const send = res.send.bind(res);
        res.send = (body) => {
          if (res.statusCode !== 200) return send(body);
          res.destroy();
          return res;
        };
      }
      next();
    });
    await app.init();
  }, 60000);
  afterAll(async () => {
    if (app) await app.close();
    if (db) await db.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}"`);
      await admin.$disconnect();
    }
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const post = (route: string) =>
    request(app.getHttpServer()).post(`/api/auth/${route}`);
  const emailProof = async (
    email: string,
    purpose: EmailVerificationPurpose = EmailVerificationPurpose.SIGNUP,
  ) => {
    await post('email/send-code').send({ email, purpose }).expect(200);
    const res = await post('email/verify-code')
      .send({ email, purpose, code: delivered.get(email.toLowerCase()) })
      .expect(200);
    return res.body.result.emailVerificationToken as string;
  };
  let first: {
    accessToken: string;
    refreshToken: string;
    user: { id: string };
  };
  it('applies all migrations without editing the existing migration history', async () => {
    const rows = await db.$queryRawUnsafe<Array<{ migration_name: string }>>(
      'SELECT migration_name FROM "_prisma_migrations" ORDER BY migration_name',
    );
    expect(rows).toHaveLength(
      readdirSync('prisma/migrations').filter((x) => /^\d/.test(x)).length,
    );
    expect(
      readFileSync(
        'prisma/migrations/20261202000000_local_auth/migration.sql',
        'utf8',
      ),
    ).toContain('users_email_normalized_check');
  });
  it('persists a user and hashed session through actual HTTP signup', async () => {
    const emailVerificationToken = await emailProof(account.email);
    first = (
      await post('signup')
        .send({ ...account, emailVerificationToken })
        .expect(201)
    ).body.result;
    const proof = await db.emailVerification.findUniqueOrThrow({
      where: { email: account.email },
    });
    expect(proof.proofHash).toBeNull();
    const user = await db.user.findUniqueOrThrow({
      where: { email: account.email },
    });
    expect(user.id).toBe(first.user.id);
    expect(user.passwordHash).not.toBe(account.password);
    const session = await db.authSession.findFirstOrThrow({
      where: { userId: user.id },
    });
    expect(session.tokenHash).not.toBe(first.refreshToken);
    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${first.accessToken}`)
      .expect(200);
  });
  it('allows one concurrent normalized registration per email proof without orphan sessions', async () => {
    const dto = {
      ...account,
      email: 'race@example.com',
      emailVerificationToken: await emailProof('race@example.com'),
    };
    const results = await Promise.all([
      post('signup').send(dto),
      post('signup').send({ ...dto, email: 'RACE@EXAMPLE.COM' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
    const user = await db.user.findUniqueOrThrow({
      where: { email: dto.email },
    });
    expect(await db.authSession.count({ where: { userId: user.id } })).toBe(1);
  });
  it('rejects non-normalized direct DB inserts', async () => {
    await expect(
      db.user.create({
        data: {
          email: 'UPPER@EXAMPLE.COM',
          nickname: '잘못된값',
          passwordHash: 'not-a-real-password',
        },
      }),
    ).rejects.toThrow();
  });
  it('atomically consumes a refresh token once under concurrent database requests', async () => {
    const results = await Promise.all([
      post('refresh').send({ refreshToken: first.refreshToken }),
      post('refresh').send({ refreshToken: first.refreshToken }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    first = results.find((r) => r.status === 200)!.body.result;
  });
  it('revokes tokens persistently and rejects subsequent access/refresh', async () => {
    await post('logout')
      .set('Authorization', `Bearer ${first.accessToken}`)
      .expect(200);
    expect(
      (
        await db.authSession.findFirstOrThrow({
          where: { userId: first.user.id },
        })
      ).revokedAt,
    ).not.toBeNull();
    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${first.accessToken}`)
      .expect(401);
    await post('refresh')
      .send({ refreshToken: first.refreshToken })
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/analysis')
      .set('Authorization', `Bearer ${first.accessToken}`)
      .expect(401);
  });
  it('rejects revoked sessions on paginated history, photo uploads and paid phone lookup', async () => {
    const api = request(app.getHttpServer());
    for (const call of [
      () => api.get('/api/analysis/history'),
      () => api.get('/api/analysis/image-uploads/' + randomUUID()),
      () =>
        api.post('/api/analyses/phone').send({ phoneNumber: '01000000000' }),
    ]) {
      await call()
        .set('Authorization', 'Bearer ' + first.accessToken)
        .expect(401);
    }
  });
  it('authenticates a new login against the stored password after logout', async () => {
    const res = await post('login')
      .send({ email: account.email, password: account.password })
      .expect(200);
    expect(res.body.result.user.id).toBe(first.user.id);
    const png = await sharp({
      create: { width: 32, height: 32, channels: 3, background: '#ffffff' },
    })
      .png()
      .toBuffer();
    // With no AI provider configured, failure is expected, but ownership must be real.
    await request(app.getHttpServer())
      .post('/api/analysis')
      .set('Authorization', `Bearer ${res.body.result.accessToken}`)
      .field('type', 'IMAGE')
      .attach('file', png, 'sample.png')
      .expect(503);
    const analysis = await db.analysis.findFirstOrThrow({
      where: { userId: first.user.id },
    });
    expect(analysis.userId).not.toBe('development-user');
    expect(analysis.status).toBe('FAILED');

    await post('login')
      .send({ email: account.email, password: 'incorrect-password' })
      .expect(401);
  });

  const login = async (): Promise<typeof first> =>
    (await post('login').send(account).expect(200)).body.result;
  const logout = (access: string) =>
    post('logout').set('Authorization', 'Bearer ' + access);
  const get = (path: string, access: string) =>
    request(app.getHttpServer())
      .get('/api/' + path)
      .set('Authorization', 'Bearer ' + access);
  const refresh = (refreshToken: string) =>
    post('refresh').send({ refreshToken });
  const success = {
    isSuccess: true,
    code: 'AUTH200',
    message: '로그아웃했습니다.',
    result: null,
  };
  async function blocked(session: typeof first) {
    for (const path of ['auth/me', 'history', 'family/dashboard']) {
      const res = await get(path, session.accessToken).expect(401);
      expect(res.body.code).toBe('AUTH401');
    }
    await request(app.getHttpServer())
      .delete('/api/history/' + randomUUID())
      .set('Authorization', 'Bearer ' + session.accessToken)
      .expect(401);
    await refresh(session.refreshToken).expect(401);
  }
  it('rejects a valid access token after its database session expires before any image write', async () => {
    const session = await login();
    const where = { tokenHash: hashRefreshToken(session.refreshToken) };
    await get('history', session.accessToken).expect(200);
    await db.authSession.update({
      where,
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const before = await db.analysis.count();
    const api = request(app.getHttpServer());
    const id = randomUUID();
    for (const action of [
      () =>
        api
          .post('/api/analysis')
          .field('type', 'IMAGE')
          .attach('file', Buffer.from('invalid image'), 'input.png'),
      () => api.post('/api/analysis/image-uploads'),
      () => api.get('/api/analysis/image-uploads/' + id),
      () => api.get('/api/analysis/' + id),
      () => api.get('/api/analysis/' + id + '/summary'),
      () => api.get('/api/analysis/history'),
    ]) {
      const response = await action()
        .set('Authorization', 'Bearer ' + session.accessToken)
        .expect(401);
      expect(response.body.code).toBe('AUTH401');
    }
    await blocked(session);
    expect(await db.analysis.count()).toBe(before);
  });
  it('acknowledges a lost logout response without restoring access or changing revocation time', async () => {
    const current = await login(),
      other = await login();
    const where = { tokenHash: hashRefreshToken(current.refreshToken) };
    const profile = await get('auth/me', current.accessToken).expect(200);
    expect(profile.body.result).toEqual(current.user);
    await expect(
      logout(current.accessToken)
        .set('x-test-drop', '1')
        .then((r) => r.status),
    ).rejects.toMatchObject({ code: 'ECONNRESET' });
    const row = await db.authSession.findUniqueOrThrow({ where });
    expect(row.revokedAt).not.toBeNull();
    await blocked(current);
    await logout(current.accessToken).expect(200, success);
    expect(
      (await db.authSession.findUniqueOrThrow({ where })).revokedAt,
    ).toEqual(row.revokedAt);
    await blocked(current);
    await get('auth/me', other.accessToken).expect(200);
    await refresh(other.refreshToken).expect(200);
  });
  it('handles parallel duplicate logout requests', async () => {
    const session = await login();
    await Promise.all(
      Array.from({ length: 4 }, () =>
        logout(session.accessToken).expect(200, success),
      ),
    );
    await blocked(session);
  });
  it('does not resurrect a session when logout wins after refresh has read it', async () => {
    const session = await login();
    const repo = app.get(AuthRepository);
    const rotate = repo.rotateSession.bind(repo);
    const spy = jest
      .spyOn(repo, 'rotateSession')
      .mockImplementationOnce(async (...args) => {
        await logout(session.accessToken).expect(200, success);
        return rotate(...args);
      });
    try {
      await refresh(session.refreshToken).expect(401);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
    await blocked(session);
  });
  it('invalidates both token pairs when refresh wins during logout', async () => {
    const session = await login();
    const repo = app.get(AuthRepository);
    const revoke = repo.revokeSession.bind(repo);
    let rotated: typeof first | undefined;
    const spy = jest
      .spyOn(repo, 'revokeSession')
      .mockImplementationOnce(async (...args) => {
        rotated = (await refresh(session.refreshToken).expect(200)).body.result;
        return revoke(...args);
      });
    try {
      await logout(session.accessToken).expect(200, success);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
    await blocked(session);
    await blocked(rotated!);
    await logout(rotated!.accessToken).expect(200, success);
  });
  it('requires refresh before logout with an expired access token', async () => {
    const session = await login();
    const row = await db.authSession.findUniqueOrThrow({
      where: { tokenHash: hashRefreshToken(session.refreshToken) },
    });
    const expired = new JwtService().sign(
      { sid: row.id, tokenUse: 'access' },
      {
        subject: session.user.id,
        secret: process.env.JWT_ACCESS_SECRET,
        issuer: 'dundeuni',
        audience: 'dundeuni-app',
        expiresIn: -1,
      },
    );
    await get('auth/me', expired).expect(401);
    await logout(expired).expect(401);
    const renewed = (await refresh(session.refreshToken).expect(200)).body
      .result;
    await get('auth/me', renewed.accessToken).expect(200);
    await logout(renewed.accessToken).expect(200, success);
    await logout(expired).expect(401);
    await blocked(renewed);
  });
  it('rejects a different subject and an expired session even on replay', async () => {
    const session = await login();
    const where = { tokenHash: hashRefreshToken(session.refreshToken) };
    const row = await db.authSession.findUniqueOrThrow({ where });
    const wrong = app.get(AuthTokenService).issueAccess(randomUUID(), row.id);
    await logout(wrong).expect(401);
    await get('auth/me', session.accessToken).expect(200);
    await logout(session.accessToken).expect(200, success);
    await logout(wrong).expect(401);
    await db.authSession.update({
      where,
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await logout(session.accessToken).expect(401);
  });
  it('requires email proof, binds it to the email and rejects expired proof', async () => {
    const email = 'proof@example.com';
    const dto = { ...account, email };
    await post('signup').send(dto).expect(400);
    await post('signup')
      .send({ ...dto, emailVerificationToken: '0'.repeat(64) })
      .expect(400);
    const token = await emailProof(email);
    await post('signup')
      .send({
        ...dto,
        email: 'other@example.com',
        emailVerificationToken: token,
      })
      .expect(400);
    await db.emailVerification.update({
      where: { email },
      data: { proofExpiresAt: new Date(0) },
    });
    await post('signup')
      .send({ ...dto, emailVerificationToken: token })
      .expect(400);
    expect(await db.user.findUnique({ where: { email } })).toBeNull();
  });
  it('normalizes delivery, stores only hashes, limits resend and rejects code reuse', async () => {
    const email = 'delivery@example.com';
    const sent = await post('email/send-code')
      .send({ email: ' DELIVERY@EXAMPLE.COM ' })
      .expect(200);
    expect(sent.body.result).toEqual({ expiresIn: 180, resendAfter: 60 });
    const code = delivered.get(email)!;
    expect(code).toMatch(/^[0-9]{6}$/);
    const row = await db.emailVerification.findUniqueOrThrow({
      where: { email },
    });
    expect(row.codeHash).not.toBe(code);
    expect(row.codeHash).toHaveLength(64);
    await post('email/send-code').send({ email }).expect(429);
    const proof = await post('email/verify-code')
      .send({ email, code })
      .expect(200);
    expect(proof.body.result.emailVerificationToken).toMatch(/^[a-f0-9]{64}$/);
    await post('email/verify-code').send({ email, code }).expect(400);
  });
  it('commits failed attempts and blocks the correct code after five wrong guesses', async () => {
    const email = 'attempts@example.com';
    await post('email/send-code').send({ email }).expect(200);
    const code = delivered.get(email)!;
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++)
      await post('email/verify-code').send({ email, code: wrong }).expect(400);
    await post('email/verify-code').send({ email, code }).expect(400);
    expect(
      (await db.emailVerification.findUniqueOrThrow({ where: { email } }))
        .attempts,
    ).toBe(5);
  });
  it('rejects expired codes and invalidates old proof on resend', async () => {
    const email = 'resend@example.com';
    const proof = await emailProof(email);
    await db.emailVerification.update({
      where: { email },
      data: { sentAt: new Date(0) },
    });
    await post('email/send-code').send({ email }).expect(200);
    await post('signup')
      .send({ ...account, email, emailVerificationToken: proof })
      .expect(400);
    await db.emailVerification.update({
      where: { email },
      data: { expiresAt: new Date(0) },
    });
    await post('email/verify-code')
      .send({ email, code: delivered.get(email) })
      .expect(400);
  });
  it('serializes concurrent send and verification requests', async () => {
    const email = 'parallel@example.com';
    const sends = await Promise.all([
      post('email/send-code').send({ email }),
      post('email/send-code').send({ email }),
    ]);
    expect(sends.map((r) => r.status).sort()).toEqual([200, 429]);
    const verifies = await Promise.all(
      [0, 1].map(() =>
        post('email/verify-code').send({ email, code: delivered.get(email) }),
      ),
    );
    expect(verifies.map((r) => r.status).sort()).toEqual([200, 400]);
  });
  it('rolls back a failed mail delivery and enforces the hourly email limit', async () => {
    const email = 'failure@example.com';
    const proof = await emailProof(email);
    await db.emailVerification.update({
      where: { email },
      data: { sentAt: new Date(0) },
    });
    mailFails = true;
    try {
      await post('email/send-code').send({ email }).expect(500);
    } finally {
      mailFails = false;
    }
    expect(
      (await db.emailVerification.findUniqueOrThrow({ where: { email } }))
        .proofHash,
    ).toBe(hashRefreshToken(proof));
    await db.emailVerification.update({
      where: { email },
      data: { sendCount: 5 },
    });
    await post('email/send-code').send({ email }).expect(429);
  });
  const resetUser = async () => {
    const email = `reset-${randomUUID()}@example.com`;
    const password = 'Before123!';
    const user = await db.user.create({
      data: {
        email,
        nickname: '재설정',
        passwordHash: await app.get(PasswordService).hash(password),
      },
    });
    return { email, password, user };
  };
  const resetProof = (email: string) =>
    emailProof(email, EmailVerificationPurpose.PASSWORD_RESET);
  const resetBody = (email: string, token: string, password = 'After123!') => ({
    email,
    emailVerificationToken: token,
    newPassword: password,
    confirmPassword: password,
  });
  it('resets a password once and revokes every device while keeping other users signed in', async () => {
    const owner = await resetUser();
    const other = await resetUser();
    const signIn = async (who: typeof owner) =>
      (await post('login').send(who).expect(200)).body.result;
    const a = await signIn(owner);
    const b = await signIn(owner);
    const c = await signIn(other);
    const token = await resetProof(owner.email);
    const changed = await post('password/reset')
      .send(resetBody(owner.email, token))
      .expect(200);
    expect(changed.body.result).toBeNull();
    expect(
      await db.authSession.count({
        where: { userId: owner.user.id, revokedAt: null },
      }),
    ).toBe(0);
    for (const session of [a, b]) {
      await request(app.getHttpServer())
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${session.accessToken}`)
        .expect(401);
      await post('refresh')
        .send({ refreshToken: session.refreshToken })
        .expect(401);
    }
    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${c.accessToken}`)
      .expect(200);
    await post('login')
      .send({ email: owner.email, password: owner.password })
      .expect(401);
    await post('login')
      .send({ email: owner.email, password: 'After123!' })
      .expect(200);
    await post('password/reset')
      .send(resetBody(owner.email, token, 'Another123!'))
      .expect(400);
  });
  it('rejects the previous password and enforces confirmation and the new password policy', async () => {
    const owner = await resetUser();
    const token = await resetProof(owner.email);
    await post('password/reset')
      .send(resetBody(owner.email, token, owner.password))
      .expect(400);
    for (const password of [
      'Abc12!x',
      'Abc123!' + 'x'.repeat(14),
      'abcdefgh!',
      '12345678!',
      'Abc12345',
    ]) {
      await post('password/reset')
        .send(resetBody(owner.email, token, password))
        .expect(400);
    }
    await post('password/reset')
      .send({
        ...resetBody(owner.email, token),
        confirmPassword: 'Different123!',
      })
      .expect(400);
    await post('password/reset')
      .send(resetBody(owner.email, token, 'Abc123!x'))
      .expect(200);
    await post('login')
      .send({ email: owner.email, password: 'Abc123!x' })
      .expect(200);
  });
  it('binds verification codes and proofs to their purpose and email', async () => {
    const owner = await resetUser();
    await post('email/send-code')
      .send({ email: owner.email, purpose: 'PASSWORD_RESET' })
      .expect(200);
    const code = delivered.get(owner.email);
    await post('email/verify-code')
      .send({ email: owner.email, code, purpose: 'SIGNUP' })
      .expect(400);
    const verified = await post('email/verify-code')
      .send({ email: owner.email, code, purpose: 'PASSWORD_RESET' })
      .expect(200);
    const token = verified.body.result.emailVerificationToken;
    await post('password/reset')
      .send(resetBody('wrong@example.com', token))
      .expect(400);
    await post('password/reset')
      .send(resetBody(owner.email, token))
      .expect(200);
    const signupEmail = `purpose-${randomUUID()}@example.com`;
    const signupProof = await emailProof(signupEmail);
    await post('password/reset')
      .send(resetBody(signupEmail, signupProof))
      .expect(400);
    // A reset proof also cannot authorize signup if the original account is removed.
    const removed = await resetUser();
    const resetToken = await resetProof(removed.email);
    await db.user.delete({ where: { id: removed.user.id } });
    await post('signup')
      .send({
        ...account,
        email: removed.email,
        emailVerificationToken: resetToken,
      })
      .expect(400);
  });
  it('does not disclose or deliver reset codes for unknown accounts', async () => {
    const email = `unknown-${randomUUID()}@example.com`;
    const res = await post('email/send-code')
      .send({ email, purpose: 'PASSWORD_RESET' })
      .expect(200);
    expect(res.body.result).toEqual({ expiresIn: 180, resendAfter: 60 });
    expect(delivered.has(email)).toBe(false);
    await post('email/send-code').send({ email, purpose: null }).expect(400);
    await post('email/send-code').send({ email, purpose: 'LOGIN' }).expect(400);
  });
  it('allows exactly one simultaneous reset and rejects an old-password login after it', async () => {
    const owner = await resetUser();
    const proof = await resetProof(owner.email);
    const results = await Promise.all(
      ['After123!', 'Other123!'].map((password) =>
        post('password/reset').send(resetBody(owner.email, proof, password)),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    await expect(
      app
        .get(AuthRepository)
        .createSession(
          owner.user.id,
          randomUUID(),
          hashRefreshToken(randomUUID()),
          new Date(Date.now() + 60000),
          owner.user.passwordHash,
        ),
    ).rejects.toMatchObject({ status: 401 });
    expect(
      await db.authSession.count({
        where: { userId: owner.user.id, revokedAt: null },
      }),
    ).toBe(0);
  });
  it('rejects expired reset proof and invalidates it on a new purpose send', async () => {
    const owner = await resetUser();
    const proof = await resetProof(owner.email);
    await db.emailVerification.update({
      where: { email: owner.email },
      data: { proofExpiresAt: new Date(0), sentAt: new Date(0) },
    });
    await post('password/reset')
      .send(resetBody(owner.email, proof))
      .expect(400);
    await post('email/send-code')
      .send({ email: owner.email, purpose: 'SIGNUP' })
      .expect(200);
    await post('password/reset')
      .send(resetBody(owner.email, proof))
      .expect(400);
    expect(
      (await db.user.findUniqueOrThrow({ where: { id: owner.user.id } }))
        .passwordHash,
    ).toBe(owner.user.passwordHash);
  });
  const socialLogin = (provider: 'kakao' | 'google') =>
    post(provider).send(
      provider === 'kakao'
        ? { accessToken: 'provider-fixture-token' }
        : { idToken: 'header.payload.signature' },
    );
  it('creates a social account and returns the same service tokens used by local login', async () => {
    socialProfile = {
      provider: 'KAKAO',
      subject: randomUUID(),
      email: `social-${randomUUID()}@example.com`,
      nickname: '카카오사용자',
    };
    const res = await post('kakao')
      .send({
        accessToken: 'provider-fixture-token',
        email: 'spoof@example.com',
        nickname: 'spoof',
      })
      .expect(200);
    const result = res.body.result;
    expect(res.body.code).toBe('AUTH200');
    expect(result.user.email).toBe(socialProfile.email);
    expect(result.user.nickname).toBe(socialProfile.nickname);
    expect(result.user.passwordHash).toBeUndefined();
    const user = await db.user.findUniqueOrThrow({
      where: { id: result.user.id },
    });
    expect(user.passwordHash).toBeNull();
    expect(
      await db.socialIdentity.count({
        where: {
          userId: user.id,
          provider: 'KAKAO',
          subject: socialProfile.subject,
        },
      }),
    ).toBe(1);
    const saved = await db.authSession.findUniqueOrThrow({
      where: { tokenHash: hashRefreshToken(result.refreshToken) },
    });
    expect(saved.userId).toBe(user.id);
    expect(JSON.stringify(saved)).not.toContain(result.refreshToken);
    expect(JSON.stringify(saved)).not.toContain('provider-fixture-token');
    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${result.accessToken}`)
      .expect(200);
    const renewed = (
      await post('refresh')
        .send({ refreshToken: result.refreshToken })
        .expect(200)
    ).body.result;
    await post('logout')
      .set('Authorization', `Bearer ${renewed.accessToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${renewed.accessToken}`)
      .expect(401);
    await post('login')
      .send({ email: user.email, password: 'Wrong123!' })
      .expect(401);
    await post('email/send-code')
      .send({ email: user.email, purpose: 'PASSWORD_RESET' })
      .expect(200);
    expect(delivered.has(user.email!)).toBe(false);
  });
  it('uses the provider subject even if the provider email changes later', async () => {
    socialProfile = {
      provider: 'GOOGLE',
      subject: randomUUID(),
      email: `first-${randomUUID()}@example.com`,
      nickname: '구글사용자',
    };
    const first = (await socialLogin('google').expect(200)).body.result;
    socialProfile.email = `changed-${randomUUID()}@example.com`;
    const next = (await socialLogin('google').expect(200)).body.result;
    expect(next.user.id).toBe(first.user.id);
    expect(next.user.email).toBe(first.user.email);
    expect(
      await db.socialIdentity.count({
        where: { provider: 'GOOGLE', subject: socialProfile.subject },
      }),
    ).toBe(1);
  });
  it('keeps provider namespaces separate and permits accounts without email', async () => {
    socialProfile = {
      provider: 'KAKAO',
      subject: randomUUID(),
      email: null,
      nickname: '이메일미제공',
    };
    const a = (await socialLogin('kakao').expect(200)).body.result;
    const b = (await socialLogin('google').expect(200)).body.result;
    expect(a.user.email).toBeNull();
    expect(b.user.email).toBeNull();
    expect(a.user.id).not.toBe(b.user.id);
  });
  it('does not merge a social identity into a local account with the same email', async () => {
    socialProfile = {
      provider: 'GOOGLE',
      subject: randomUUID(),
      email: account.email,
      nickname: '연결거부',
    };
    const user = await db.user.findUniqueOrThrow({
      where: { email: account.email },
    });
    const count = await db.authSession.count({ where: { userId: user.id } });
    await socialLogin('google').expect(409);
    expect(
      await db.socialIdentity.count({
        where: { provider: 'GOOGLE', subject: socialProfile.subject },
      }),
    ).toBe(0);
    expect(await db.authSession.count({ where: { userId: user.id } })).toBe(
      count,
    );
    expect(
      (await db.user.findUniqueOrThrow({ where: { id: user.id } }))
        .passwordHash,
    ).toBe(user.passwordHash);
  });
  it('serializes concurrent first social logins without duplicate users', async () => {
    socialProfile = {
      provider: 'KAKAO',
      subject: randomUUID(),
      email: `parallel-${randomUUID()}@example.com`,
      nickname: '동시로그인',
    };
    const results = await Promise.all([
      socialLogin('kakao'),
      socialLogin('kakao'),
    ]);
    expect(results.map((result) => result.status)).toEqual([200, 200]);
    expect(results[0].body.result.user.id).toBe(results[1].body.result.user.id);
    expect(await db.user.count({ where: { email: socialProfile.email } })).toBe(
      1,
    );
    expect(
      await db.authSession.count({
        where: { userId: results[0].body.result.user.id },
      }),
    ).toBe(2);
  });
  it('rejects invalid provider tokens or input without creating any accounts or sessions', async () => {
    const before = await db.user.count();
    await post('kakao').send({ accessToken: '' }).expect(400);
    await post('kakao').send({ accessToken: 'has whitespace' }).expect(400);
    await post('google').send({ idToken: 'plain-user-id' }).expect(400);
    socialRejected = true;
    try {
      await socialLogin('google').expect(401);
      await socialLogin('kakao').expect(401);
    } finally {
      socialRejected = false;
    }
    expect(await db.user.count()).toBe(before);
  });
  it('rolls back both social registration and session creation when token issuance fails', async () => {
    const repo = app.get(
      (await import('../src/domains/auth/social-auth.repository'))
        .SocialAuthRepository,
    );
    const profile: SocialProfile = {
      provider: 'GOOGLE',
      subject: randomUUID(),
      email: null,
      nickname: '롤백',
    };
    await expect(
      repo.login(
        profile,
        {
          id: randomUUID(),
          tokenHash: hashRefreshToken(randomUUID()),
          expiresAt: new Date(Date.now() + 60000),
        },
        () => {
          throw new Error('signing unavailable');
        },
      ),
    ).rejects.toThrow('signing unavailable');
    expect(
      await db.socialIdentity.count({
        where: { provider: 'GOOGLE', subject: profile.subject },
      }),
    ).toBe(0);
  });
});
