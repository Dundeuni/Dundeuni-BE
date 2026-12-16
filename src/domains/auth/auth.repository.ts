import { Injectable } from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ApiError } from '../../common/http/api-error';

export type SessionUser = Prisma.AuthSessionGetPayload<{
  include: { user: true };
}>;
@Injectable()
export class AuthRepository {
  constructor(private readonly prisma: PrismaService) {}

  findUser(email: string) {
    return this.prisma.user.findUnique({ where: { email } });
  }

  async createUser(
    user: { id: string; email: string; nickname: string; passwordHash: string },
    session: { id: string; tokenHash: string; expiresAt: Date },
  ): Promise<User> {
    try {
      return await this.prisma.user.create({
        data: { ...user, sessions: { create: session } },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ApiError(409, 'AUTH409', '이미 사용 중인 이메일입니다.');
      }
      throw error;
    }
  }

  createSession(
    userId: string,
    id: string,
    tokenHash: string,
    expiresAt: Date,
  ) {
    return this.prisma.authSession.create({
      data: { id, userId, tokenHash, expiresAt },
    });
  }
  findSessionByHash(tokenHash: string) {
    return this.prisma.authSession.findUnique({
      where: { tokenHash },
      include: { user: true },
    });
  }
  findSession(id: string) {
    return this.prisma.authSession.findUnique({
      where: { id },
      include: { user: true },
    });
  }
  // Compare-and-swap makes each refresh token single-use, including concurrent requests.
  async rotateSession(
    id: string,
    previousHash: string,
    tokenHash: string,
    now: Date,
  ) {
    const result = await this.prisma.authSession.updateMany({
      where: {
        id,
        tokenHash: previousHash,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      data: { tokenHash },
    });
    return result.count === 1;
  }
  async revokeSession(id: string, userId: string): Promise<boolean> {
    const now = new Date();
    // Match the session, not its rotating refresh hash. Never overwrite the
    // original revocation timestamp when a concurrent request wins.
    const result = await this.prisma.authSession.updateMany({
      where: { id, userId, revokedAt: null, expiresAt: { gt: now } },
      data: { revokedAt: now },
    });
    if (result.count === 1) return true;
    const revoked = await this.prisma.authSession.findFirst({
      where: {
        id,
        userId,
        revokedAt: { not: null },
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    return revoked !== null;
  }
}
