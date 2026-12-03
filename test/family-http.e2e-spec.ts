import { INestApplication, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { FamilyService } from '../src/domains/family/family.service';
import { PrismaService } from '../src/prisma/prisma.service';

const databaseUrl = process.env.FAMILY_TEST_DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase('Family HTTP API (PostgreSQL)', () => {
  const jwtSecret = randomUUID();
  let app: INestApplication;
  let family: FamilyService;
  let prisma: PrismaService;

  const sign = (sub: string, exp = Math.floor(Date.now() / 1000) + 60) => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString(
      'base64url',
    );
    const payload = Buffer.from(JSON.stringify({ sub, exp })).toString(
      'base64url',
    );
    const signature = createHmac('sha256', jwtSecret)
      .update(`${header}.${payload}`)
      .digest('base64url');
    return `Bearer ${header}.${payload}.${signature}`;
  };
  const api = () => request(app.getHttpServer());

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
      .set('Authorization', sign(randomUUID(), 1))
      .expect(401);
  });

  it('shows unjoined state and restricts dashboard and members to the caller’s family', async () => {
    const ownerId = randomUUID();
    const group = await family.provisionForVerifiedPayment(
      ownerId,
      '공유 가족',
    );
    const outsider = sign(randomUUID());
    const owner = sign(ownerId);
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
              role: 'ADMIN',
              joinedAt: expect.any(String),
              recentAnalysisAt: null,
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
            role: 'ADMIN',
            joinedAt: expect.any(String),
            recentAnalysisAt: null,
          },
        ]),
      );
  });

  it('reissues, verifies without consuming, and accepts exactly once over HTTP', async () => {
    const ownerId = randomUUID();
    const group = await family.provisionForVerifiedPayment(
      ownerId,
      '초대 가족',
    );
    const owner = sign(ownerId);
    const applicant = sign(randomUUID());
    const other = sign(randomUUID());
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
    await family.provisionForVerifiedPayment(ownerId, '만료 가족');
    const invitation = await family.issueInvitation(ownerId);
    await prisma.familyInvitation.update({
      where: { id: invitation.invitationId },
      data: { expiresAt: new Date(0) },
    });
    const auth = sign(randomUUID());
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
      .set('Authorization', sign(randomUUID()))
      .set('X-Forwarded-For', '192.0.2.1')
      .send({ code: 'invalid' })
      .expect(429);
  });

  it('records only the caller’s consent and keeps the first timestamp after disabling', async () => {
    const ownerId = randomUUID();
    await family.provisionForVerifiedPayment(ownerId, '공유 설정');
    process.env.FAMILY_SHARING_CONSENT_VERSION = 'family-test-v1';
    const auth = sign(ownerId);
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
            requiredConsentVersion: 'family-test-v1',
          }),
        );
      await update({ sharingEnabled: true, consentVersion: 'old' }).expect(400);
      const enabled = await update({
        sharingEnabled: true,
        consentVersion: 'family-test-v1',
      }).expect(200);
      expect(enabled.body.result.consentedAt).toEqual(expect.any(String));
      await update({ sharingEnabled: false })
        .expect(200)
        .expect(({ body }) =>
          expect(body.result).toMatchObject({
            sharingEnabled: false,
            consentedAt: enabled.body.result.consentedAt,
          }),
        );
    } finally {
      delete process.env.FAMILY_SHARING_CONSENT_VERSION;
    }
  });

  it('returns only the latest unexpired shared completion time and hides it immediately on opt-out', async () => {
    const ownerId = randomUUID();
    const memberId = randomUUID();
    await family.provisionForVerifiedPayment(ownerId, '검사 상태');
    const invitation = await family.issueInvitation(ownerId);
    await family.acceptInvitation(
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
    const list = () =>
      api().get('/api/family/members').set('Authorization', sign(ownerId));
    await list()
      .expect(200)
      .expect(({ body }) => expect(body.result[1].recentAnalysisAt).toBeNull());
    await family.setSharing(memberId, true, 'test-v1');
    await list()
      .expect(200)
      .expect(({ body }) =>
        expect(body.result[1]).toEqual({
          memberId,
          role: 'MEMBER',
          joinedAt: expect.any(String),
          recentAnalysisAt: completedAt.toISOString(),
        }),
      );
    await family.setSharing(memberId, false);
    await list()
      .expect(200)
      .expect(({ body }) => expect(body.result[1].recentAnalysisAt).toBeNull());
  });

  it('persists group sync modes for admins and personal alert preferences for each member', async () => {
    const ownerId = randomUUID();
    const memberId = randomUUID();
    await family.provisionForVerifiedPayment(ownerId, '알림 설정');
    const invitation = await family.issueInvitation(ownerId);
    const joined = await family.acceptInvitation(
      memberId,
      'settings-test-ip',
      invitation.code,
    );
    expect(joined).toHaveProperty('data');

    const admin = sign(ownerId);
    const member = sign(memberId);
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

  it('publishes request, result and bearer-auth schemas in Swagger', () => {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    const familyPaths = Object.keys(doc.paths).filter(
      (path) => path === '/api/family' || path.startsWith('/api/family/'),
    );
    expect(familyPaths).toHaveLength(9);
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
