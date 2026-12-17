import { emailProof } from './fixtures/email-proof';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AuthTokenService } from '../src/domains/auth/auth-token.service';
import { JwtService } from '@nestjs/jwt';
import { AppModule } from '../src/app.module';
import { FamilyReauthentication } from '../src/domains/family/family-reauthentication';
import { FamilyRepository } from '../src/domains/family/family.repository';
import { ConfigService } from '@nestjs/config';
import { familySyncCutoffs } from '../src/domains/family/family-sync';
import { FamilyService } from '../src/domains/family/family.service';
import { PrismaService } from '../src/prisma/prisma.service';

const databaseUrl = process.env.FAMILY_TEST_DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase('Family HTTP API (PostgreSQL)', () => {
  const jwtSecret = randomUUID();
  let app: INestApplication;
  let family: FamilyService;
  let prisma: PrismaService;

  const sign = async (userId: string) => {
    const id = randomUUID();
    await prisma.user.upsert({
      where: { id: userId },
      update: {},
      create: {
        id: userId,
        email: userId + '@example.com',
        nickname: '가족',
        passwordHash: 'unused',
      },
    });
    await prisma.authSession.create({
      data: {
        id,
        userId,
        tokenHash: randomUUID().replaceAll('-', '').repeat(2),
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    return 'Bearer ' + app.get(AuthTokenService).issueAccess(userId, id);
  };
  const api = () => request(app.getHttpServer());
  const ensureUser = (id: string, nickname = '가족') =>
    prisma.user.upsert({
      where: { id },
      update: { nickname },
      create: { id, nickname },
    });
  const provision = async (id: string, name: string) => {
    await ensureUser(id);
    return family.provisionForVerifiedPayment(id, name);
  };
  const accept = async (id: string, ip: string, code: string) => {
    await ensureUser(id);
    return family.acceptInvitation(id, ip, code);
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    process.env.JWT_ACCESS_SECRET = jwtSecret;
    process.env.ANALYSIS_MAX_FILE_BYTES = '10485760';
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    await app.init();
    family = app.get(FamilyService);
    prisma = app.get(PrismaService);
  });

  beforeEach(() => {
    process.env.FAMILY_SHARING_CONSENT_VERSION = 'test-v1';
    process.env.FAMILY_INVITATION_SECRET = randomUUID();
  });

  afterAll(async () => app?.close());

  it('requires JWT on all six routes and rejects expired tokens', async () => {
    for (const path of ['', '/dashboard', '/members'])
      await api().get(`/api/family${path}`).expect(401);
    for (const path of ['', '/verify', '/accept'])
      await api().post(`/api/family/invitations${path}`).expect(401);
    await api()
      .get('/api/family')
      .set(
        'Authorization',
        'Bearer ' +
          new JwtService().sign(
            {
              sub: randomUUID(),
              sid: randomUUID(),
              tokenUse: 'access',
              iss: 'dundeuni',
              aud: 'dundeuni-app',
              exp: 1,
            },
            { secret: jwtSecret },
          ),
      )
      .expect(401);
  });

  const expectBlocked = async (token: string) => {
    for (const call of [
      () => api().get('/api/family/dashboard'),
      () => api().get('/api/family/sharing-settings'),
      () =>
        api()
          .patch('/api/family/sharing-settings')
          .send({ textSharingEnabled: false }),
    ]) {
      await call()
        .set('Authorization', token)
        .expect(401)
        .expect(({ body }) => expect(body.code).toBe('AUTH401'));
    }
  };

  it('blocks reads and writes immediately after HTTP logout, preserving the other session', async () => {
    const account = {
      email: randomUUID() + '@example.com',
      password: 'test-password-123',
      nickname: '가족테스트',
    };
    const emailVerificationToken = await emailProof(app, account.email);
    const {
      body: { result },
    } = await api()
      .post('/api/auth/signup')
      .send({
        ...account,
        emailVerificationToken,
      })
      .expect(201);
    const token = 'Bearer ' + result.accessToken;
    await provision(result.user.id, '로그아웃 가족');
    const second = await sign(result.user.id);
    await api()
      .get('/api/family/dashboard')
      .set('Authorization', token)
      .expect(200);
    await api()
      .patch('/api/family/sharing-settings')
      .set('Authorization', token)
      .send({ textSharingEnabled: false })
      .expect(200);
    await api()
      .post('/api/auth/logout')
      .set('Authorization', token)
      .expect(200);
    expect(
      await prisma.authSession.count({
        where: { userId: result.user.id, revokedAt: { not: null } },
      }),
    ).toBe(1);
    await expectBlocked(token);
    await api()
      .get('/api/family/dashboard')
      .set('Authorization', second)
      .expect(200);
  });

  it('rejects missing, mismatched, expired and revoked database sessions with valid JWTs', async () => {
    const userId = randomUUID();
    const token = await sign(userId);
    const { id } = await prisma.authSession.findFirstOrThrow({
      where: { userId },
    });
    const issue = (sub: string, sid: string) =>
      'Bearer ' + app.get(AuthTokenService).issueAccess(sub, sid);
    await expectBlocked(issue(userId, randomUUID()));
    await expectBlocked(issue(randomUUID(), id));
    await prisma.authSession.update({
      where: { id },
      data: { expiresAt: new Date(0) },
    });
    await expectBlocked(token);
    await prisma.authSession.update({
      where: { id },
      data: { expiresAt: new Date(Date.now() + 60000), revokedAt: new Date() },
    });
    await expectBlocked(token);
  });

  it('shows unjoined state and restricts dashboard and members to the caller’s family', async () => {
    const ownerId = randomUUID();
    const group = await provision(
      ownerId,
      '공유 가족',
    );
    const outsider = await sign(randomUUID());
    const owner = await sign(ownerId);
    await api()
      .get('/api/family')
      .set('Authorization', outsider)
      .expect(200)
      .expect(({ body }) => expect(body.result).toBeNull());
    for (const path of ['dashboard', 'members'])
      await api()
        .get(`/api/family/${path}?familyId=${group.id}`)
        .set('Authorization', outsider)
        .expect(403);

    await api()
      .get('/api/family/dashboard')
      .set('Authorization', owner)
      .expect(200)
      .expect(({ body }) =>
        expect(body.result).toEqual({
          familyId: group.id,
          familyName: '공유 가족',
          role: 'ADMIN',
          memberCount: 1,
          maxMembers: 4,
          remainingSlots: 3,
          members: [
            {
              memberId: ownerId,
              name: '가족',
              role: 'ADMIN',
              joinedAt: expect.any(String),
              recentAnalysisAt: null,
              recentRiskLevel: null,
              protectionStatus: null,
            },
          ],
        }),
      );
    await api()
      .get('/api/family/members')
      .set('Authorization', owner)
      .expect(200)
      .expect(({ body }) =>
        expect(body.result).toEqual([
          {
            memberId: ownerId,
            name: '가족',
            role: 'ADMIN',
            joinedAt: expect.any(String),
            recentAnalysisAt: null,
            recentRiskLevel: null,
            protectionStatus: null,
          },
        ]),
      );
  });

  it('reissues, verifies without consuming, and accepts exactly once over HTTP', async () => {
    const ownerId = randomUUID();
    const group = await provision(
      ownerId,
      '초대 가족',
    );
    const owner = await sign(ownerId);
    const applicant = await sign(randomUUID());
    const other = await sign(randomUUID());
    const first = await api()
      .post('/api/family/invitations')
      .set('Authorization', owner)
      .expect(201);
    const current = await api()
      .post('/api/family/invitations')
      .set('Authorization', owner)
      .expect(201);
    const { code, invitationId, expiresAt } = current.body.result;
    expect(code).toMatch(/^DN-[0-9]{4}-FAM$/);
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(86_390_000);
    expect(code).not.toBe(first.body.result.code);
    await api()
      .post('/api/family/invitations/verify')
      .set('Authorization', applicant)
      .send({ code: first.body.result.code })
      .expect(400);
    await api()
      .post('/api/family/invitations/verify')
      .set('Authorization', applicant)
      .send({ code })
      .expect(200)
      .expect(({ body }) =>
        expect(body.result).toEqual({
          familyName: '초대 가족',
          memberCount: 1,
          maxMembers: 4,
          remainingSlots: 3,
          expiresAt,
        }),
      );
    expect(
      await prisma.familyInvitation.findUnique({ where: { id: invitationId } }),
    ).toMatchObject({ usedAt: null });

    const attempts = await Promise.all(
      [applicant, other].map((token) =>
        api()
          .post('/api/family/invitations/accept')
          .set('Authorization', token)
          .send({ code }),
      ),
    );
    expect(attempts.map(({ status }) => status).sort()).toEqual([201, 400]);
    expect(attempts.find(({ status }) => status === 201)?.body.result).toEqual({
      familyId: group.id,
      role: 'MEMBER',
      sharingEnabled: false,
      textSharingEnabled: false,
      imageSharingEnabled: false,
    });
    const winner = attempts[0].status === 201 ? applicant : other;
    await api()
      .post('/api/family/invitations')
      .set('Authorization', winner)
      .expect(403);
    const next = await api()
      .post('/api/family/invitations')
      .set('Authorization', owner)
      .expect(201);
    await api()
      .post('/api/family/invitations/accept')
      .set('Authorization', winner)
      .send({ code: next.body.result.code })
      .expect(409);
    expect(
      await prisma.familyMember.count({ where: { familyId: group.id } }),
    ).toBe(2);
  });

  it('rejects expired codes like unknown codes and sends Retry-After at five failures', async () => {
    const ownerId = randomUUID();
    await provision(ownerId, '만료 가족');
    const invitation = await family.issueInvitation(ownerId);
    await prisma.familyInvitation.update({
      where: { id: invitation.invitationId },
      data: { expiresAt: new Date(0) },
    });
    const auth = await sign(randomUUID());
    const verify = (code: string) =>
      api()
        .post('/api/family/invitations/verify')
        .set('Authorization', auth)
        .send({ code });
    const expired = await verify(invitation.code).expect(400);
    const malformed = await verify('invalid').expect(400);
    expect(malformed.body).toEqual(expired.body);
    await verify('invalid').expect(400);
    await verify('invalid').expect(400);
    await verify('invalid').expect(429).expect('Retry-After', '600');
    await api()
      .post('/api/family/invitations/verify')
      .set('Authorization', await sign(randomUUID()))
      .set('X-Forwarded-For', '192.0.2.1')
      .send({ code: 'invalid' })
      .expect(429);
  });

  it('records only the caller’s consent and keeps the first timestamp after disabling', async () => {
    const ownerId = randomUUID();
    await provision(ownerId, '공유 설정');
    process.env.FAMILY_SHARING_CONSENT_VERSION = 'family-test-v1';
    const auth = await sign(ownerId);
    const path = '/api/family/sharing-settings';
    const update = (body: object) =>
      api().patch(path).set('Authorization', auth).send(body);
    try {
      await api()
        .get(path)
        .set('Authorization', auth)
        .expect(200)
        .expect(({ body }) =>
          expect(body.result).toEqual({
            sharingEnabled: false,
            consentedAt: null,
            textSharingEnabled: false,
            imageSharingEnabled: false,
            textSharingConsentedAt: null,
            imageSharingConsentedAt: null,
            requiredConsentVersion: 'family-test-v1',
          }),
        );
      await api().get(path).expect(401);
      await api().patch(path).send({ textSharingEnabled: false }).expect(401);
      const outsider = await sign(randomUUID());
      await api().get(path).set('Authorization', outsider).expect(403);
      await api()
        .patch(path)
        .set('Authorization', outsider)
        .send({ imageSharingEnabled: false })
        .expect(403);
      for (const body of [
        {},
        { sharingEnabled: true },
        { textSharingEnabled: null, imageSharingEnabled: false },
        { imageSharingEnabled: 'false' },
        { textSharingEnabled: true },
        { imageSharingEnabled: false, consentVersion: null },
      ])
        await update(body).expect(400);
      await update({ textSharingEnabled: true, consentVersion: 'old' }).expect(
        400,
      );
      const enabled = await update({
        textSharingEnabled: true,
        consentVersion: 'family-test-v1',
      }).expect(200);
      expect(enabled.body.result.textSharingConsentedAt).toEqual(
        expect.any(String),
      );
      await update({ textSharingEnabled: false, imageSharingEnabled: false })
        .expect(200)
        .expect(({ body }) =>
          expect(body.result).toMatchObject({
            textSharingEnabled: false,
            imageSharingEnabled: false,
            textSharingConsentedAt: enabled.body.result.textSharingConsentedAt,
          }),
        );
    } finally {
      delete process.env.FAMILY_SHARING_CONSENT_VERSION;
    }
  });

  it('keeps legacy reads and withdrawal compatible without granting either scope', async () => {
    const owner = randomUUID();
    await provision(owner, '기존 앱');
    const auth = await sign(owner);
    const path = '/api/family/sharing-settings';
    const patch = (data: object) =>
      api().patch(path).set('Authorization', auth).send(data);
    const get = () => api().get(path).set('Authorization', auth).expect(200);
    const consentVersion = 'test-v1';
    const legacyOn = { sharingEnabled: true, consentVersion };
    for (const invalid of [
      legacyOn,
      { sharingEnabled: 'false' },
      { sharingEnabled: null },
      { sharingEnabled: false, textSharingEnabled: true, consentVersion },
      { sharingEnabled: true, imageSharingEnabled: false, consentVersion },
    ])
      await patch(invalid).expect(400);
    await patch({ textSharingEnabled: true, consentVersion }).expect(200);
    expect((await get()).body.result).toMatchObject({
      sharingEnabled: false,
      textSharingEnabled: true,
      imageSharingEnabled: false,
    });
    await patch(legacyOn).expect(400);
    const both = await patch({
      imageSharingEnabled: true,
      consentVersion,
    }).expect(200);
    expect(both.body.result).toMatchObject({
      sharingEnabled: true,
      textSharingEnabled: true,
      imageSharingEnabled: true,
      consentedAt: null,
    });
    expect((await get()).body.result).toEqual(both.body.result);
    await patch({ sharingEnabled: true }).expect(400);
    await patch({ sharingEnabled: true, consentVersion: 'old' }).expect(400);
    expect((await patch(legacyOn).expect(200)).body.result).toEqual(
      both.body.result,
    );
    process.env.FAMILY_SHARING_CONSENT_VERSION = 'test-v2';
    await patch({ sharingEnabled: true, consentVersion: 'test-v2' }).expect(
      400,
    );
    delete process.env.FAMILY_SHARING_CONSENT_VERSION;
    await patch(legacyOn).expect(503);
    const off = await patch({ sharingEnabled: false }).expect(200);
    expect(off.body.result).toMatchObject({
      sharingEnabled: false,
      textSharingEnabled: false,
      imageSharingEnabled: false,
      textSharingConsentedAt: both.body.result.textSharingConsentedAt,
      imageSharingConsentedAt: both.body.result.imageSharingConsentedAt,
    });
    process.env.FAMILY_SHARING_CONSENT_VERSION = consentVersion;
    await patch(legacyOn).expect(400);
    expect((await get()).body.result).toMatchObject({
      sharingEnabled: false,
      textSharingEnabled: false,
      imageSharingEnabled: false,
    });
  });

  it('filters both family views before selecting the latest record and revokes each scope immediately', async () => {
    const admin = randomUUID();
    const userId = randomUUID();
    await provision(admin, '유형별 공유');
    const { code } = await family.issueInvitation(admin);
    await accept(userId, randomUUID(), code);
    const path = '/api/family/sharing-settings';
    const consentVersion = 'test-v1';
    await api()
      .patch(path)
      .set('Authorization', await sign(admin))
      .send({
        userId,
        memberId: userId,
        textSharingEnabled: true,
        consentVersion,
      })
      .expect(200);
    expect(await family.getSharingSettings(userId)).toMatchObject({
      textSharingEnabled: false,
      imageSharingEnabled: false,
    });

    const now = Date.now();
    const common = {
      userId,
      status: 'COMPLETED' as const,
      requestHash: 'private',
      expiresAt: new Date(now + 60000),
    };
    const text = new Date(now - 5000);
    const image = new Date(now - 4000);
    await prisma.analysis.createMany({
      data: [
        {
          ...common,
          type: 'TEXT',
          textResult: { sourceType: 'TEXT' },
          completedAt: text,
          aiRiskLevel: 'SAFE',
        },
        {
          ...common,
          type: 'IMAGE',
          completedAt: image,
          aiRiskLevel: 'CAUTION',
        },
        {
          ...common,
          type: 'TEXT',
          imageResultStatus: 'COMPLETED',
          completedAt: new Date(now - 3000),
          aiRiskLevel: 'DANGER',
        },
        {
          ...common,
          type: 'URL',
          completedAt: new Date(now - 2000),
          aiRiskLevel: 'DANGER',
        },
      ],
    });
    const check = async (at: Date | null, risk: string | null) => {
      for (const route of ['members', 'dashboard']) {
        const { body } = await api()
          .get('/api/family/' + route)
          .set('Authorization', await sign(admin))
          .expect(200);
        const members = route === 'members' ? body.result : body.result.members;
        expect(members[1]).toMatchObject({
          memberId: userId,
          recentAnalysisAt: at?.toISOString() ?? null,
          recentRiskLevel: risk,
          protectionStatus: risk === 'SAFE' ? 'PROTECTED' : risk,
        });
      }
    };
    const memberToken = await sign(userId);
    const patch = (data: object) =>
      api()
        .patch(path)
        .set('Authorization', memberToken)
        .send(data)
        .expect(200);
    await check(null, null);
    const first = await patch({ textSharingEnabled: true, consentVersion });
    await check(text, 'SAFE');
    process.env.FAMILY_SHARING_CONSENT_VERSION = 'test-v2';
    const both = await patch({
      imageSharingEnabled: true,
      consentVersion: 'test-v2',
    });
    expect(both.body.result).toMatchObject({
      textSharingEnabled: true,
      imageSharingEnabled: true,
      textSharingConsentedAt: first.body.result.textSharingConsentedAt,
      imageSharingConsentedAt: expect.any(String),
    });
    expect(
      await prisma.familyMember.findUnique({ where: { userId } }),
    ).toMatchObject({
      textSharingConsentVersion: consentVersion,
      imageSharingConsentVersion: 'test-v2',
    });
    await check(image, 'CAUTION');
    await patch({ textSharingEnabled: false });
    await prisma.analysis.create({
      data: {
        ...common,
        type: 'TEXT',
        completedAt: new Date(now - 1000),
        aiRiskLevel: 'DANGER',
      },
    });
    await check(image, 'CAUTION');
    await patch({ imageSharingEnabled: false });
    await prisma.analysis.create({
      data: {
        ...common,
        type: 'IMAGE',
        completedAt: new Date(now),
        aiRiskLevel: 'DANGER',
      },
    });
    await check(null, null);
    expect(await prisma.analysis.count({ where: { userId } })).toBe(6);
  });

  it('returns only the latest unexpired shared completion time and hides it immediately on opt-out', async () => {
    const ownerId = randomUUID();
    const memberId = randomUUID();
    await provision(ownerId, '검사 상태');
    const invitation = await family.issueInvitation(ownerId);
    await accept(
      memberId,
      'analysis-test-ip',
      invitation.code,
    );
    const completedAt = new Date(Date.now() - 30_000);
    await prisma.analysis.createMany({
      data: [
        {
          userId: memberId,
          type: 'IMAGE',
          status: 'COMPLETED',
          requestHash: 'private',
          summary: 'private',
          aiRiskLevel: 'CAUTION',
          completedAt,
          expiresAt: new Date(Date.now() + 60_000),
        },
        {
          userId: memberId,
          type: 'IMAGE',
          status: 'COMPLETED',
          requestHash: 'expired',
          completedAt: new Date(),
          expiresAt: new Date(0),
        },
      ],
    });
    const ownerToken = await sign(ownerId);
    const list = () =>
      api().get('/api/family/members').set('Authorization', ownerToken);
    await list()
      .expect(200)
      .expect(({ body }) => expect(body.result[1].recentAnalysisAt).toBeNull());
    await family.updateSharingSettings(memberId, {
      imageSharingEnabled: true,
      consentVersion: 'test-v1',
    });
    await list()
      .expect(200)
      .expect(({ body }) =>
        expect(body.result[1]).toEqual({
          memberId,
          name: '가족',
          role: 'MEMBER',
          joinedAt: expect.any(String),
          recentAnalysisAt: completedAt.toISOString(),
          recentRiskLevel: 'CAUTION',
          protectionStatus: 'CAUTION',
        }),
      );
    await family.updateSharingSettings(memberId, {
      imageSharingEnabled: false,
    });
    await list()
      .expect(200)
      .expect(({ body }) => expect(body.result[1].recentAnalysisAt).toBeNull());
  });

  it('persists group sync modes for admins and personal alert preferences for each member', async () => {
    const ownerId = randomUUID();
    const memberId = randomUUID();
    await provision(ownerId, '알림 설정');
    const invitation = await family.issueInvitation(ownerId);
    const joined = await accept(
      memberId,
      'settings-test-ip',
      invitation.code,
    );
    expect(joined).toHaveProperty('data');

    const admin = await sign(ownerId);
    const member = await sign(memberId);
    const sync = '/api/family/sync-settings';
    await api()
      .patch(sync)
      .set('Authorization', member)
      .send({ syncMode: 'DAILY' })
      .expect(403);
    await api()
      .patch(sync)
      .set('Authorization', admin)
      .send({ syncMode: 'WEEKLY' })
      .expect(400);
    for (const syncMode of ['HOURLY', 'DAILY', 'IMMEDIATE']) {
      await api()
        .patch(sync)
        .set('Authorization', admin)
        .send({ syncMode })
        .expect(200);
      await api()
        .get(sync)
        .set('Authorization', member)
        .expect(200)
        .expect(({ body }) => expect(body.result).toEqual({ syncMode }));
    }

    const path = '/api/family/notification-settings';
    const preferences = {
      dangerNotificationsEnabled: true,
      cautionNotificationsEnabled: false,
      sosNotificationsEnabled: true,
    };
    await api()
      .patch(path)
      .set('Authorization', member)
      .send({ ...preferences, userId: ownerId })
      .expect(200)
      .expect(({ body }) => expect(body.result).toEqual(preferences));
    await api()
      .get(path)
      .set('Authorization', member)
      .expect(200)
      .expect(({ body }) => expect(body.result).toEqual(preferences));
    await api()
      .get(path)
      .set('Authorization', admin)
      .expect(200)
      .expect(({ body }) =>
        expect(body.result).toEqual({
          dangerNotificationsEnabled: false,
          cautionNotificationsEnabled: false,
          sosNotificationsEnabled: false,
        }),
      );
  });

  it('reads safe-code status as a member and fails closed without a reauthentication provider', async () => {
    const ownerId = randomUUID();
    const memberId = randomUUID();
    const group = await provision(ownerId, '암구호');
    const invitation = await family.issueInvitation(ownerId);
    await accept(
      memberId,
      'safe-code-test-ip',
      invitation.code,
    );
    const path = '/api/family/safe-code';
    const data = {
      questionId: 'q1',
      questionText: '가족이 정한 질문',
      answer: 'secret',
    };
    await api().get(path).expect(401);
    await api()
      .get(path)
      .set('Authorization', await sign(randomUUID()))
      .expect(403);
    await api()
      .get(path)
      .set('Authorization', await sign(memberId))
      .expect(200)
      .expect(({ body }) =>
        expect(body.result).toEqual({
          configured: false,
          questionId: null,
          questionText: null,
          updatedAt: null,
          syncMode: 'IMMEDIATE',
        }),
      );
    await api()
      .patch(path)
      .set('Authorization', await sign(memberId))
      .send(data)
      .expect(403);
    await api()
      .patch(path)
      .set('Authorization', await sign(ownerId))
      .send(data)
      .expect(503);
    expect(
      await prisma.familySafeCode.count({ where: { familyId: group.id } }),
    ).toBe(0);

    const reauthentication: FamilyReauthentication = {
      verifySafeCodeWrite: jest
        .fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(true),
    };
    const connected = new FamilyService(
      new FamilyRepository(prisma),
      app.get(ConfigService),
      reauthentication,
    );
    await expect(
      connected.updateSafeCode(ownerId, data, {}),
    ).rejects.toMatchObject({ status: 403 });
    await connected.updateSafeCode(ownerId, data, {});
    const record = await prisma.familySafeCode.findUniqueOrThrow({
      where: { familyId: group.id },
    });
    expect(record.answerHash).toMatch(/^scrypt-v1:[a-f0-9]{32}:[a-f0-9]{128}$/);
    expect(record.answerHash).not.toContain(data.answer);
    const replacement = { ...data, questionId: 'q2', questionText: '새 질문' };
    await connected.updateSafeCode(ownerId, replacement, {});
    const updated = await prisma.familySafeCode.findUniqueOrThrow({
      where: { familyId: group.id },
    });
    expect(updated.answerHash).not.toBe(record.answerHash);
    await api()
      .get(path)
      .set('Authorization', await sign(memberId))
      .expect(200)
      .expect(({ body }) =>
        expect(body.result).toEqual({
          configured: true,
          questionId: 'q2',
          questionText: '새 질문',
          updatedAt: expect.any(String),
          syncMode: 'IMMEDIATE',
        }),
      );
  });

  it('applies hourly and KST daily visibility cutoffs and masks unrecognized provider values', async () => {
    const ownerId = randomUUID();
    await provision(ownerId, '예약 공개');
    await family.updateSharingSettings(ownerId, {
      imageSharingEnabled: true,
      consentVersion: 'test-v1',
    });
    process.env.FAMILY_DAILY_SYNC_HOUR_KST = '20';
    try {
      const expiry = new Date(Date.now() + 86_400_000);
      const { hourly, daily } = familySyncCutoffs(new Date(), '20');
      if (!daily) throw new Error('Expected daily cutoff');
      const lastDaily = new Date(daily.getTime() - 1000);
      const lastHourly = new Date(hourly.getTime() - 500);
      const current = new Date(hourly.getTime() + 1);
      await prisma.analysis.createMany({
        data: [
          {
            userId: ownerId,
            type: 'IMAGE',
            status: 'COMPLETED',
            requestHash: 'test',
            aiRiskLevel: 'SAFE',
            expiresAt: expiry,
            completedAt: lastDaily,
          },
          {
            userId: ownerId,
            type: 'IMAGE',
            status: 'COMPLETED',
            requestHash: 'test',
            aiRiskLevel: 'DANGER',
            expiresAt: expiry,
            completedAt: lastHourly,
          },
          {
            userId: ownerId,
            type: 'IMAGE',
            status: 'COMPLETED',
            requestHash: 'test',
            aiRiskLevel: 'raw provider payload',
            expiresAt: expiry,
            completedAt: current,
          },
        ],
      });
      const ownerToken = await sign(ownerId);
      const list = () =>
        api().get('/api/family/members').set('Authorization', ownerToken);
      await list()
        .expect(200)
        .expect(({ body }) =>
          expect(body.result[0]).toMatchObject({
            recentAnalysisAt: current.toISOString(),
            recentRiskLevel: null,
            protectionStatus: null,
          }),
        );
      await family.setSyncSettings(ownerId, 'HOURLY');
      await list()
        .expect(200)
        .expect(({ body }) =>
          expect(body.result[0]).toMatchObject({
            recentAnalysisAt: lastHourly.toISOString(),
            recentRiskLevel: 'DANGER',
            protectionStatus: 'DANGER',
          }),
        );
      await family.setSyncSettings(ownerId, 'DAILY');
      const expected =
        lastHourly <= daily
          ? {
              recentAnalysisAt: lastHourly.toISOString(),
              recentRiskLevel: 'DANGER',
              protectionStatus: 'DANGER',
            }
          : {
              recentAnalysisAt: lastDaily.toISOString(),
              recentRiskLevel: 'SAFE',
              protectionStatus: 'PROTECTED',
            };
      await list()
        .expect(200)
        .expect(({ body }) => expect(body.result[0]).toMatchObject(expected));
      await family.updateSharingSettings(ownerId, {
        imageSharingEnabled: false,
      });
      await list()
        .expect(200)
        .expect(({ body }) =>
          expect(body.result[0]).toMatchObject({
            recentAnalysisAt: null,
            recentRiskLevel: null,
            protectionStatus: null,
          }),
        );
    } finally {
      delete process.env.FAMILY_DAILY_SYNC_HOUR_KST;
    }
  });

  it('publishes request, result and bearer-auth schemas in Swagger', () => {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    const familyPaths = Object.keys(doc.paths).filter(
      (path) => path === '/api/family' || path.startsWith('/api/family/'),
    );
    expect(familyPaths).toHaveLength(12);
    for (const path of familyPaths) {
      const operations = doc.paths[path];
      for (const operation of [
        operations.get,
        operations.post,
        operations.patch,
      ]) {
        if (operation) expect(operation.security).toEqual([{ bearer: [] }]);
      }
    }
    expect(doc.components?.schemas?.UpdateSafeCodeDto).toMatchObject({
      required: ['questionId', 'questionText', 'answer'],
      properties: { answer: { writeOnly: true } },
    });
    expect(doc.components?.schemas?.SafeCodeDto).not.toHaveProperty(
      'properties.answer',
    );
    expect(
      doc.paths['/api/family/safe-code'].patch?.responses['503'],
    ).toMatchObject({
      content: {
        'application/json': {
          schema: { required: ['isSuccess', 'code', 'message', 'result'] },
        },
      },
    });
    expect(doc.components?.schemas?.InvitationCodeDto).toMatchObject({
      required: ['code'],
      properties: { code: { pattern: '^DN-[0-9]{4}-FAM$' } },
    });
    expect(
      doc.paths['/api/family/invitations/accept'].post?.responses['201'],
    ).toMatchObject({
      content: {
        'application/json': {
          schema: {
            properties: {
              result: { $ref: '#/components/schemas/JoinedFamilyDto' },
            },
          },
        },
      },
    });
  });
});
