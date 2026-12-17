import { Injectable } from '@nestjs/common';
import { FamilyRole, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { familySyncCutoffs } from './family-sync';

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

  safeCode(userId: string) {
    return this.prisma.familyMember.findUnique({
      where: { userId },
      select: {
        family: {
          select: {
            syncMode: true,
            safeCode: {
              select: { questionId: true, questionText: true, updatedAt: true },
            },
          },
        },
      },
    });
  }

  members(
    userId: string,
    { hourly, daily, dailyStart }: ReturnType<typeof familySyncCutoffs>,
    familyId?: string,
  ) {
    return this.prisma.$queryRaw<
      {
        memberId: string;
        name: string;
        role: FamilyRole;
        joinedAt: Date;
        recentAnalysisAt: Date | null;
        recentRiskLevel: 'SAFE' | 'CAUTION' | 'DANGER' | null;
        protectionStatus: 'PROTECTED' | 'CAUTION' | 'DANGER' | null;
      }[]
    >`
      SELECT member."userId" AS "memberId", users.nickname AS name, member.role, member."joinedAt",
        recent."completedAt" AS "recentAnalysisAt",
        recent.risk AS "recentRiskLevel",
        CASE recent.risk WHEN 'SAFE' THEN 'PROTECTED' ELSE recent.risk END AS "protectionStatus"
      FROM family_members AS viewer
      JOIN family_groups AS family ON family.id = viewer."familyId"
      JOIN family_members AS member ON member."familyId" = family.id
      JOIN users ON users.id::text = member."userId"
      LEFT JOIN LATERAL (
        SELECT analysis."completedAt",
          CASE WHEN analysis."aiRiskLevel" IN ('SAFE', 'CAUTION', 'DANGER')
            THEN analysis."aiRiskLevel" END AS risk
        FROM analysis_requests AS analysis
        WHERE (
            (member."textSharingEnabled" AND analysis.type = 'TEXT'
              -- #33 stores OCR as TEXT. Until its column lands, only the enum exists.
              -- With that column, require an explicit direct-text source.
              AND (to_jsonb(analysis)->'textResult' IS NULL
                OR to_jsonb(analysis)#>>'{textResult,sourceType}' = 'TEXT')
              AND analysis."imageResultStatus" IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM analysis_model_results AS model
                WHERE model."analysisId" = analysis.id
              ))
            OR (member."imageSharingEnabled" AND analysis.type = 'IMAGE')
          )
          AND (
            family."syncMode" = 'IMMEDIATE'
            OR (family."syncMode" = 'HOURLY'
              AND analysis."completedAt" <= ${hourly}::timestamptz AT TIME ZONE 'UTC')
            OR (family."syncMode" = 'DAILY'
              AND analysis."completedAt" <= ${daily}::timestamptz AT TIME ZONE 'UTC'
              AND analysis."completedAt" > ${dailyStart}::timestamptz AT TIME ZONE 'UTC')
          )
          AND analysis."userId" = member."userId"::text
          AND analysis.status = 'COMPLETED'
          AND analysis."completedAt" IS NOT NULL
          AND analysis."expiresAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
        ORDER BY analysis."completedAt" DESC, analysis.id DESC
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
