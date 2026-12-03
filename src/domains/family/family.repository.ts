import { Injectable } from '@nestjs/common';
import { FamilyRole, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class FamilyRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.prisma.$transaction(work);
  }

  membership(userId: string) {
    return this.prisma.familyMember.findUnique({
      where: { userId },
      select: {
        role: true,
        family: {
          select: {
            id: true,
            name: true,
            syncMode: true,
            _count: { select: { members: true } },
          },
        },
      },
    });
  }

  members(userId: string, familyId?: string) {
    return this.prisma.$queryRaw<
      {
        memberId: string;
        role: FamilyRole;
        joinedAt: Date;
        recentAnalysisAt: Date | null;
      }[]
    >`
      SELECT member."userId" AS "memberId", member.role, member."joinedAt",
        recent."completedAt" AS "recentAnalysisAt"
      FROM family_members AS viewer
      JOIN family_groups AS family ON family.id = viewer."familyId"
      JOIN family_members AS member ON member."familyId" = family.id
      LEFT JOIN LATERAL (
        SELECT analysis."completedAt"
        FROM analysis_requests AS analysis
        WHERE family."syncMode" = 'IMMEDIATE'
          AND member."sharingEnabled"
          AND analysis."userId" = member."userId"
          AND analysis.status = 'COMPLETED'
          AND analysis."completedAt" IS NOT NULL
          AND analysis."expiresAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
        ORDER BY analysis."completedAt" DESC
        LIMIT 1
      ) AS recent ON TRUE
      WHERE viewer."userId" = ${userId}
        ${familyId ? Prisma.sql`AND family.id = ${familyId}::uuid` : Prisma.empty}
      ORDER BY member.slot
    `;
  }

  async lockFamily(tx: Prisma.TransactionClient, familyId: string) {
    await tx.$queryRaw`
      SELECT id FROM family_groups WHERE id = ${familyId}::uuid FOR UPDATE
    `;
  }

  async lockUser(tx: Prisma.TransactionClient, userId: string) {
    await tx.$queryRaw`
      SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${userId}, 34001))
    `;
  }

  async revokeExpired(tx: Prisma.TransactionClient, now: Date) {
    await tx.familyInvitation.updateMany({
      where: { activeGroup: { not: null }, expiresAt: { lte: now } },
      data: { activeGroup: null, revokedAt: now },
    });
    await tx.familyInvitation.updateMany({
      where: { activeCode: { not: null }, expiresAt: { lte: now } },
      data: { activeCode: null },
    });
  }
}
