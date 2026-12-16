import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ApiError } from '../../common/http/api-error';
import { SocialProfile } from './social-provider.service';

@Injectable()
export class SocialAuthRepository {
  constructor(private readonly prisma: PrismaService) {}

  async login(
    profile: SocialProfile,
    session: { id: string; tokenHash: string; expiresAt: Date },
    signAccess: (userId: string) => string,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Across processes, simultaneous first logins create only one identity/account.
        const key = `social:${profile.provider}:${profile.subject}`;
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
        const existing = await tx.socialIdentity.findUnique({
          where: {
            provider_subject: {
              provider: profile.provider,
              subject: profile.subject,
            },
          },
          include: { user: true },
        });
        // Provider + stable subject is the identity. Email is never used to auto-link accounts.
        const user =
          existing?.user ??
          (await tx.user.create({
            data: {
              email: profile.email,
              nickname: profile.nickname,
              passwordHash: null,
              socialIdentities: {
                create: {
                  provider: profile.provider,
                  subject: profile.subject,
                },
              },
            },
          }));
        const accessToken = signAccess(user.id);
        await tx.authSession.create({ data: { ...session, userId: user.id } });
        return { user, accessToken };
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw new ApiError(
          409,
          'AUTH409',
          '같은 이메일의 계정이 있습니다. 기존 로그인 방식을 이용해 주세요.',
        );
      throw error;
    }
  }
}
