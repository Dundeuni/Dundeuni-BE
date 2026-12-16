import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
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
    ).toMatchObject({ role: 'ADMIN', slot: 1, sharingEnabled: false });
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
          sharingEnabled: false,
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
      service.setSharing(winner.data.userId, true),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.setSharing(winner.data.userId, true, 'test-v1'),
    ).resolves.toMatchObject({
      sharingEnabled: true,
      consentedAt: expect.any(Date),
    });
    await expect(
      service.setSharing(winner.data.userId, false),
    ).resolves.toMatchObject({ sharingEnabled: false });
    await expect(
      service.disconnectMember(owner, winner.data.userId),
    ).resolves.toBe(true);
    await expect(
      service.setSharing(winner.data.userId, true, 'test-v1'),
    ).rejects.toMatchObject({ status: 403 });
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
