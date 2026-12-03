import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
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
            _count: { select: { members: true } },
          },
        },
      },
    });
  }

  members(userId: string) {
    return this.prisma.familyMember.findMany({
      where: { family: { members: { some: { userId } } } },
      orderBy: { slot: 'asc' },
      select: { userId: true, role: true, joinedAt: true },
    });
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
