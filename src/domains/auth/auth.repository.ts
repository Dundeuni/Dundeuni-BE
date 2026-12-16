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
    emailProofHash: string,
  ): Promise<User> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const proof = await tx.emailVerification.updateMany({
          where: {
            email: user.email,
            purpose: 'SIGNUP',
            proofHash: emailProofHash,
            proofExpiresAt: { gt: new Date() },
          },
          data: {
            proofHash: null,
            proofExpiresAt: null,
            expiresAt: new Date(0),
          },
        });
        if (proof.count !== 1)
          throw new ApiError(
            400,
            'AUTH400',
            '이메일 인증이 필요하거나 인증이 만료되었습니다.',
          );
        return tx.user.create({
          data: { ...user, sessions: { create: session } },
        });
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
    passwordHash: string | null,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Lock the user row and check the hash again. An old-password login racing
      // a reset must not create a surviving session after global revocation.
      const current = await tx.user.updateMany({
        where: { id: userId, passwordHash },
        data: { passwordHash },
      });
      if (current.count !== 1)
        throw new ApiError(
          401,
          'AUTH401',
          '이메일 또는 비밀번호가 올바르지 않습니다.',
        );
      return tx.authSession.create({
        data: { id, userId, tokenHash, expiresAt },
      });
    });
  }

  async findPasswordResetUser(email: string, proofHash: string) {
    const proof = await this.prisma.emailVerification.findFirst({
      where: {
        email,
        purpose: 'PASSWORD_RESET',
        proofHash,
        proofExpiresAt: { gt: new Date() },
      },
    });
    if (!proof) return null;
    const user = await this.findUser(email);
    return user?.passwordHash ? user : null;
  }

  async resetPassword(user: User, proofHash: string, passwordHash: string) {
    if (!user.email || !user.passwordHash)
      throw new ApiError(
        400,
        'AUTH400',
        '비밀번호 재설정을 위한 로컬 계정이 필요합니다.',
      );
    const email = user.email;
    await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const proof = await tx.emailVerification.updateMany({
        where: {
          email,
          purpose: 'PASSWORD_RESET',
          proofHash,
          proofExpiresAt: { gt: now },
        },
        data: { proofHash: null, proofExpiresAt: null, expiresAt: new Date(0) },
      });
      if (proof.count !== 1)
        throw new ApiError(
          400,
          'AUTH400',
          '비밀번호 재설정을 위한 이메일 인증이 필요합니다.',
        );
      const updated = await tx.user.updateMany({
        where: { id: user.id, passwordHash: user.passwordHash },
        data: { passwordHash },
      });
      if (updated.count !== 1)
        throw new ApiError(
          400,
          'AUTH400',
          '비밀번호가 변경되었습니다. 이메일 인증을 다시 진행해 주세요.',
        );
      await tx.authSession.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now },
      });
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
