import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { ApiError } from '../src/common/http/api-error';
import { AuthModule } from '../src/domains/auth/auth.module';
import {
  AuthRepository,
  SessionUser,
} from '../src/domains/auth/auth.repository';
import { AuthRateLimitGuard } from '../src/domains/auth/auth-rate-limit.guard';
import { hashRefreshToken } from '../src/domains/auth/auth-token.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { User } from '@prisma/client';

// HTTP contract tests use an in-memory repository. Real SQL tests are separate.
class MemoryRepository {
  users = new Map<string, User>();
  sessions = new Map<string, SessionUser>();
  async findUser(email: string) {
    return this.users.get(email) ?? null;
  }
  async createUser(
    user: Omit<User, 'createdAt' | 'updatedAt'> & {
      email: string;
      passwordHash: string;
    },
    session: { id: string; tokenHash: string; expiresAt: Date },
  ) {
    if (this.users.has(user.email))
      throw new ApiError(409, 'AUTH409', '이미 사용 중인 이메일입니다.');
    const row = { ...user, createdAt: new Date(), updatedAt: new Date() };
    this.users.set(row.email, row);
    await this.createSession(
      row.id,
      session.id,
      session.tokenHash,
      session.expiresAt,
    );
    return row;
  }
  async createSession(
    userId: string,
    id: string,
    tokenHash: string,
    expiresAt: Date,
  ) {
    const user = [...this.users.values()].find((row) => row.id === userId)!;
    const row: SessionUser = {
      id,
      userId,
      tokenHash,
      expiresAt,
      revokedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      user,
    };
    this.sessions.set(id, row);
    return row;
  }
  async findSessionByHash(hash: string) {
    return (
      [...this.sessions.values()].find((row) => row.tokenHash === hash) ?? null
    );
  }
  async findSession(id: string) {
    return this.sessions.get(id) ?? null;
  }
  async rotateSession(id: string, hash: string, tokenHash: string, now: Date) {
    const row = this.sessions.get(id);
    if (!row || row.tokenHash !== hash || row.revokedAt || row.expiresAt <= now)
      return false;
    row.tokenHash = tokenHash;
    return true;
  }
  async revokeSession(id: string, userId: string) {
    const row = this.sessions.get(id);
    if (!row || row.userId !== userId || row.expiresAt <= new Date())
      return false;
    row.revokedAt ??= new Date();
    return true;
  }
}
const secret = 'local-auth-test-secret-at-least-32-bytes';
const account = {
  email: 'tester@example.com',
  emailVerificationToken: 'a'.repeat(64),
  password: 'local-password-123',
  nickname: '든든이',
};

describe('Local authentication HTTP contract', () => {
  let app: INestApplication;
  let repo = new MemoryRepository();
  let rate: AuthRateLimitGuard;
  let configuredSecret = secret;
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ ignoreEnvFile: true }), AuthModule],
    })
      .overrideProvider(ConfigService)
      .useValue({ get: () => configuredSecret })
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(AuthRepository)
      .useFactory({ factory: () => repo })
      .overrideGuard(AuthRateLimitGuard)
      .useValue({
        canActivate: (ctx: Parameters<AuthRateLimitGuard['canActivate']>[0]) =>
          rate.canActivate(ctx),
      })
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    await app.init();
  });
  beforeEach(() => {
    // Keep one repository instance, clearing data between HTTP scenarios.
    repo.users.clear();
    repo.sessions.clear();
    rate = new AuthRateLimitGuard();
    configuredSecret = secret;
  });
  afterAll(async () => {
    await app.close();
  });
  const post = (path: string) =>
    request(app.getHttpServer()).post(`/api/auth/${path}`);
  const signup = async () =>
    (await post('signup').send(account).expect(201)).body.result;
  const me = (token: string) =>
    request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);

  it('registers, normalizes email, hashes passwords and returns only public fields', async () => {
    const res = await post('signup')
      .send({
        ...account,
        email: '  TESTER@EXAMPLE.COM  ',
        nickname: ' 든든이 ',
        id: 'spoofed',
      })
      .expect(201);
    const { result } = res.body;
    expect(res.body.code).toBe('AUTH201');
    expect(result.user).toMatchObject({
      email: account.email,
      nickname: account.nickname,
    });
    expect(result.user.id).not.toBe('spoofed');
    expect(result.user.passwordHash).toBeUndefined();
    expect(result.expiresIn).toBe(900);
    const user = repo.users.get(account.email)!;
    expect(user.passwordHash).toMatch(/^scrypt\$/);
    expect(user.passwordHash).not.toContain(account.password);
    expect([...repo.sessions.values()][0].tokenHash).toBe(
      hashRefreshToken(result.refreshToken),
    );
    expect(JSON.stringify([...repo.sessions.values()])).not.toContain(
      result.refreshToken,
    );
    await me(result.accessToken).expect(200);
  });
  it('rejects normalized duplicate emails', async () => {
    await signup();
    const res = await post('signup')
      .send({ ...account, email: 'TESTER@EXAMPLE.COM' })
      .expect(409);
    expect(res.body.code).toBe('AUTH409');
    expect(repo.users.size).toBe(1);
  });
  it('allows exactly one concurrent signup for an email', async () => {
    const res = await Promise.all([
      post('signup').send(account),
      post('signup').send(account),
    ]);
    expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(repo.users.size).toBe(1);
    expect(repo.sessions.size).toBe(1);
  });
  it.each([
    { email: 'bad' },
    { email: 'x'.repeat(250) + '@example.com' },
    { password: 'short' },
    { password: 'Abc123!x' + 'x'.repeat(13) },
    { password: 'no-numbers!' },
    { password: 'NoSymbols123' },
    { password: 'x'.repeat(129) },
    { password: 1234567890 },
    { nickname: ' ' },
    { nickname: 'x'.repeat(31) },
    { nickname: 'a\nb' },
  ])('validates signup input %p', async (patch) => {
    await post('signup')
      .send({ ...account, ...patch })
      .expect(400);
    expect(repo.users.size).toBe(0);
  });
  it('does not trim or truncate passwords', async () => {
    await post('signup')
      .send({ ...account, password: ' password-123 ' })
      .expect(201);
    await post('login')
      .send({ email: account.email, password: 'password-123' })
      .expect(401);
    await post('login')
      .send({ email: account.email, password: ' password-123 ' })
      .expect(200);
  });
  it('accepts an eight-character new password', async () => {
    await post('signup')
      .send({ ...account, password: 'Abc123!x' })
      .expect(201);
    await post('login')
      .send({ email: account.email, password: 'Abc123!x' })
      .expect(200);
  });
  it('logs in an existing account with case-insensitive email', async () => {
    const registered = await signup();
    const res = await post('login')
      .send({ email: ' TESTER@EXAMPLE.COM ', password: account.password })
      .expect(200);
    expect(res.body.result.user.id).toBe(registered.user.id);
    expect(res.body.result.refreshToken).not.toBe(registered.refreshToken);
    expect(repo.sessions.size).toBe(2);
  });
  it('uses the same public error for wrong passwords and missing users', async () => {
    await signup();
    const wrong = await post('login')
      .send({ email: account.email, password: 'wrong-password' })
      .expect(401);
    const absent = await post('login')
      .send({ email: 'missing@example.com', password: 'wrong-password' })
      .expect(401);
    expect(wrong.body).toEqual(absent.body);
    expect(repo.sessions.size).toBe(1);
  });
  it('rotates refresh tokens once and preserves the absolute session expiry', async () => {
    const first = await signup();
    const second = (
      await post('refresh')
        .send({ refreshToken: first.refreshToken })
        .expect(200)
    ).body.result;
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.refreshExpiresAt).toBe(first.refreshExpiresAt);
    await post('refresh')
      .send({ refreshToken: first.refreshToken })
      .expect(401);
    await me(second.accessToken).expect(200);
  });
  it('allows only one concurrent refresh of the same token', async () => {
    const first = await signup();
    const results = await Promise.all([
      post('refresh').send({ refreshToken: first.refreshToken }),
      post('refresh').send({ refreshToken: first.refreshToken }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
  });
  it('immediately revokes both tokens on logout but preserves another login', async () => {
    const first = await signup();
    const second = (await post('login').send(account).expect(200)).body.result;
    await post('logout')
      .set('Authorization', `Bearer ${first.accessToken}`)
      .expect(200);
    await me(first.accessToken).expect(401);
    await post('refresh')
      .send({ refreshToken: first.refreshToken })
      .expect(401);
    await me(second.accessToken).expect(200);
  });
  it('only accepts a valid access JWT for an owned, unexpired logout target', async () => {
    const session = await signup();
    const sid = [...repo.sessions.keys()][0];
    const sign = (
      id: string,
      expiresIn = 900,
      tokenUse = 'access',
      audience = 'dundeuni-app',
    ) =>
      new JwtService().sign(
        { sid: id, tokenUse },
        {
          secret,
          issuer: 'dundeuni',
          audience,
          subject: session.user.id,
          expiresIn,
        },
      );
    const logout = (token: string) =>
      post('logout').set('Authorization', 'Bearer ' + token);
    await post('logout').expect(401);
    const [h, p] = session.accessToken.split('.');
    const invalid = [
      session.refreshToken,
      h + '.' + p + '.' + Buffer.alloc(32).toString('base64url'),
      sign(sid, -1),
      sign(sid, 900, 'refresh'),
      sign(sid, 900, 'access', 'another-app'),
      sign(randomUUID()),
    ];
    for (const token of invalid) await logout(token).expect(401);
    await me(session.accessToken).expect(200);
    await logout(session.accessToken).expect(200);
    for (const token of invalid) await logout(token).expect(401);
    await logout(session.accessToken).expect(200);
    await me(session.accessToken).expect(401);
  });
  it('reports a failed revocation rather than acknowledging logout', async () => {
    const session = await signup();
    const spy = jest
      .spyOn(repo, 'revokeSession')
      .mockRejectedValueOnce(new Error('database unavailable'));
    try {
      await post('logout')
        .set('Authorization', 'Bearer ' + session.accessToken)
        .expect(500);
      await me(session.accessToken).expect(200);
    } finally {
      spy.mockRestore();
    }
  });
  it('rejects expired refresh sessions and access to expired sessions', async () => {
    const first = await signup();
    [...repo.sessions.values()][0].expiresAt = new Date(Date.now() - 1000);
    await post('logout')
      .set('Authorization', 'Bearer ' + first.accessToken)
      .expect(401);
    await post('refresh')
      .send({ refreshToken: first.refreshToken })
      .expect(401);
    await me(first.accessToken).expect(401);
  });
  it('rejects malformed and unknown refresh tokens', async () => {
    await post('refresh').send({ refreshToken: 'invalid' }).expect(400);
    await post('refresh')
      .send({ refreshToken: 'a'.repeat(64) })
      .expect(401);
  });
  it('rejects missing, tampered, expired, wrong-audience and session-less JWTs', async () => {
    const first = await signup();
    const jwt = new JwtService();
    const sid = [...repo.sessions.keys()][0];
    await request(app.getHttpServer()).get('/api/auth/me').expect(401);
    await me(first.refreshToken).expect(401);
    const [h, p] = first.accessToken.split('.');
    await me(`${h}.${p}.${Buffer.alloc(32).toString('base64url')}`).expect(401);
    const make = (
      payload: object,
      audience = 'dundeuni-app',
      expiresIn = 900,
    ) =>
      jwt.sign(payload, {
        secret,
        issuer: 'dundeuni',
        audience,
        subject: first.user.id,
        expiresIn,
      });
    await me(make({ sid, tokenUse: 'access' }, 'other-app')).expect(401);
    await me(make({ sid, tokenUse: 'access' }, 'dundeuni-app', -1)).expect(401);
    await me(make({ sid, tokenUse: 'refresh' })).expect(401);
    await me(make({ tokenUse: 'access' })).expect(401);
    await me(make({ sid: randomUUID(), tokenUse: 'access' })).expect(401);
  });
  it('limits authentication attempts, including malformed requests', async () => {
    for (let i = 0; i < 20; i++) await post('login').send({}).expect(400);
    const res = await post('login').send({}).expect(429);
    expect(res.body.code).toBe('AUTH429');
  });
  it('fails closed on a missing/weak secret without creating a user', async () => {
    configuredSecret = 'weak';
    await post('signup').send(account).expect(500);
    expect(repo.users.size).toBe(0);
  });
  it('documents token schemas and bearer authentication', () => {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    expect(doc.paths['/api/auth/me'].get!.security).toEqual([{ bearer: [] }]);
    expect(doc.paths['/api/auth/signup'].post!.security ?? []).toEqual([]);
    expect(doc.components!.schemas!.TokenResultDto).toBeDefined();
  });
});
