import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { familySyncCutoffs } from '../src/domains/family/family-sync';
import { FamilyRepository } from '../src/domains/family/family.repository';
import { FamilyService } from '../src/domains/family/family.service';
import { PrismaService } from '../src/prisma/prisma.service';

const databaseUrl = process.env.FAMILY_TEST_DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase('Family internal services (isolated PostgreSQL)', () => {
  const prisma = new PrismaService({ datasourceUrl: databaseUrl });
  const service = new FamilyService(
    new FamilyRepository(prisma),
    new ConfigService({
      FAMILY_SHARING_CONSENT_VERSION: 'test-v1',
      FAMILY_INVITATION_SECRET: 'integration-test-secret-with-32-bytes',
    }),
  );

  afterAll(async () => prisma.$disconnect());

  it('provisions one group under concurrent payment retries', async () => {
    const owner = randomUUID();
    const groups = await Promise.all(
      Array.from({ length: 4 }, () =>
        service.provisionForVerifiedPayment(owner, '가족'),
      ),
    );
    expect(new Set(groups.map((group) => group.id)).size).toBe(1);
    expect(
      await prisma.familyMember.findUnique({ where: { userId: owner } }),
    ).toMatchObject({
      role: 'ADMIN',
      slot: 1,
      textSharingEnabled: false,
      imageSharingEnabled: false,
    });
  });

  it('revokes on reissue, verifies without consuming, and accepts once under concurrent access', async () => {
    const owner = randomUUID();
    await service.provisionForVerifiedPayment(owner, '가족');
    const first = await service.issueInvitation(owner);
    const start = Date.now();
    const current = await service.issueInvitation(owner);
    expect(current.code).toMatch(/^DN-[0-9]{4}-FAM$/);
    expect(current.expiresAt.getTime() - start).toBeGreaterThanOrEqual(
      86_400_000,
    );
    expect(current.code).not.toBe(first.code);
    const applicant = randomUUID();
    const ip = randomUUID();
    expect(await service.verifyInvitation(applicant, ip, first.code)).toEqual({
      error: 'invalid',
    });
    expect(
      await service.verifyInvitation(applicant, ip, current.code),
    ).toMatchObject({
      data: { memberCount: 1, familyName: '가족' },
    });
    const results = await Promise.all([
      service.acceptInvitation(applicant, ip, current.code),
      service.acceptInvitation(randomUUID(), randomUUID(), current.code),
    ]);
    expect(results.filter((result) => 'data' in result)).toEqual([
      {
        data: expect.objectContaining({
          role: 'MEMBER',
          textSharingEnabled: false,
          imageSharingEnabled: false,
        }),
      },
    ]);
    expect(results.filter((result) => 'error' in result)).toEqual([
      { error: 'invalid' },
    ]);
    const winner = results.find((result) => 'data' in result);
    if (!winner || !('data' in winner) || !winner.data)
      throw new Error('Expected a member');
    await expect(
      service.issueInvitation(winner.data.userId),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.updateSharingSettings(winner.data.userId, {
        imageSharingEnabled: true,
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.updateSharingSettings(winner.data.userId, {
        imageSharingEnabled: true,
        consentVersion: 'test-v1',
      }),
    ).resolves.toMatchObject({
      imageSharingEnabled: true,
      imageSharingConsentedAt: expect.any(Date),
    });
    await expect(
      service.updateSharingSettings(winner.data.userId, {
        imageSharingEnabled: false,
      }),
    ).resolves.toMatchObject({
      textSharingEnabled: false,
      imageSharingEnabled: false,
    });
    await expect(
      service.disconnectMember(owner, winner.data.userId),
    ).resolves.toBe(true);
    await expect(
      service.updateSharingSettings(winner.data.userId, {
        imageSharingEnabled: true,
        consentVersion: 'test-v1',
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('excludes screen crops and unknown text sources when OCR source metadata exists', async () => {
    const userId = randomUUID();
    await prisma.user.create({ data: { id: userId, nickname: '검사 사용자' } });
    await service.provisionForVerifiedPayment(userId, '혼합 검사');
    await service.updateSharingSettings(userId, {
      textSharingEnabled: true,
      consentVersion: 'test-v1',
    });
    await prisma.$transaction(async (tx) => {
      // Shadow only this connection's analysis table with the #33 source format.
      await tx.$executeRaw`CREATE TEMP TABLE analysis_requests
        (LIKE public.analysis_requests INCLUDING DEFAULTS) ON COMMIT DROP`;
      await tx.$executeRaw`ALTER TABLE analysis_requests ADD COLUMN IF NOT EXISTS "textResult" JSONB`;
      await tx.$executeRaw`INSERT INTO analysis_requests
        (id, "userId", type, status, "requestHash", "createdAt", "completedAt", "expiresAt", "aiRiskLevel", "textResult")
        SELECT gen_random_uuid(), ${userId}::uuid, 'TEXT', 'COMPLETED', 'test', now(),
          now() - age * interval '1 second', now() + interval '1 day', risk, result
        FROM (VALUES (4, 'SAFE', '{"sourceType":"TEXT"}'::jsonb),
          (3, 'DANGER', '{"sourceType":"SCREEN_CROP"}'::jsonb),
          (2, 'DANGER', '{"sourceType":"OTHER"}'::jsonb),
          (1, 'DANGER', NULL)) AS records(age, risk, result)`;
      const repository = new FamilyRepository(tx as PrismaService);
      const [member] = await repository.members(
        userId,
        familySyncCutoffs(new Date()),
      );
      expect(member.recentRiskLevel).toBe('SAFE');
    });
  });

  it('limits by account and IP across calls and services', async () => {
    const account = randomUUID();
    const ip = randomUUID();
    for (let i = 0; i < 4; i++) {
      expect(await service.verifyInvitation(account, ip, 'invalid')).toEqual({
        error: 'invalid',
      });
    }
    expect(await service.acceptInvitation(account, ip, 'invalid')).toEqual({
      retryAfterSeconds: 600,
    });
    expect(
      await service.verifyInvitation(account, randomUUID(), 'invalid'),
    ).toMatchObject({
      retryAfterSeconds: expect.any(Number),
    });
    const otherService = new FamilyService(
      new FamilyRepository(prisma),
      new ConfigService({
        FAMILY_INVITATION_SECRET: 'integration-test-secret-with-32-bytes',
      }),
    );
    expect(
      await otherService.verifyInvitation(randomUUID(), ip, 'invalid'),
    ).toMatchObject({
      retryAfterSeconds: expect.any(Number),
    });
  });

  it('enforces four slots and leaves the invitation unconsumed when the group is full', async () => {
    const owner = randomUUID();
    const group = await service.provisionForVerifiedPayment(owner, '가족');
    for (let i = 0; i < 3; i++) {
      const invitation = await service.issueInvitation(owner);
      expect(
        await service.acceptInvitation(
          randomUUID(),
          randomUUID(),
          invitation.code,
        ),
      ).toHaveProperty('data');
    }
    const invitation = await service.issueInvitation(owner);
    expect(
      await service.acceptInvitation(
        randomUUID(),
        randomUUID(),
        invitation.code,
      ),
    ).toEqual({ error: 'full' });
    expect(
      await prisma.familyInvitation.findUnique({
        where: { id: invitation.invitationId },
      }),
    ).toMatchObject({ usedAt: null });
    await expect(
      prisma.familyMember.create({
        data: {
          familyId: group.id,
          userId: randomUUID(),
          slot: 5,
          role: 'MEMBER',
        },
      }),
    ).rejects.toThrow();
  });
});
