import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { Request, Response, NextFunction } from 'express';
import {
  hashRefreshToken,
  AuthTokenService,
} from '../src/domains/auth/auth-token.service';
import { AuthRepository } from '../src/domains/auth/auth.repository';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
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
    password: 'database-password-123',
    nickname: 'DB테스트',
  };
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
    ])
      saved[key] = process.env[key];
    Object.assign(process.env, {
      DATABASE_URL: url.toString(),
      JWT_ACCESS_SECRET: 'postgres-auth-test-secret-at-least-32-bytes',
      ANALYSIS_MAX_FILE_BYTES: '10485760',
      ANALYSIS_RETENTION_SECONDS: '86400',
    });
    execFileSync(
      process.execPath,
      [path.resolve('node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
      { env: process.env, stdio: 'pipe' },
    );
    db = new PrismaClient({ datasourceUrl: url.toString() });
    const module = await Test.createTestingModule({ imports: [AppModule] })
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
    first = (await post('signup').send(account).expect(201)).body.result;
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
  it('returns 409 for concurrent normalized duplicate registrations without orphan sessions', async () => {
    const dto = { ...account, email: 'race@example.com' };
    const results = await Promise.all([
      post('signup').send(dto),
      post('signup').send({ ...dto, email: 'RACE@EXAMPLE.COM' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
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
  it('authenticates a new login against the stored password after logout', async () => {
    const res = await post('login')
      .send({ email: account.email, password: account.password })
      .expect(200);
    expect(res.body.result.user.id).toBe(first.user.id);
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWP4//8/AAX+Av5Y8msOAAAAAElFTkSuQmCC',
      'base64',
    );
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
});
