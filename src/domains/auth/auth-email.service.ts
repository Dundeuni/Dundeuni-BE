import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { ApiError } from '../../common/http/api-error';
import { AuthMailService } from './auth-mail.service';
import { hashRefreshToken } from './auth-token.service';
import { EmailVerificationPurpose } from '@prisma/client';

export const EMAIL_CODE_SECONDS = 180;
export const EMAIL_PROOF_SECONDS = 600;

@Injectable()
export class AuthEmailService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly mail: AuthMailService,
  ) {}

  private hash(email: string, code: string, purpose: EmailVerificationPurpose) {
    const secret = this.config.get<string>('JWT_ACCESS_SECRET');
    if (
      !secret ||
      secret === 'change-me-to-a-long-random-value' ||
      Buffer.byteLength(secret) < 32
    )
      throw new ApiError(500, 'COMMON500', '인증 비밀값 설정이 필요합니다.');
    return createHmac('sha256', secret)
      .update(`email-verification:${purpose}:${email}:${code}`)
      .digest('hex');
  }

  async send(
    email: string,
    purpose: EmailVerificationPurpose = EmailVerificationPurpose.SIGNUP,
  ) {
    const code = randomInt(0, 1000000).toString().padStart(6, '0');
    const codeHash = this.hash(email, code, purpose);
    // Serialize sends for the same email across API instances. SMTP failure rolls
    // back the challenge, so a failed resend does not invalidate the old code.
    await this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${email}, 0))::text`;
        const now = new Date();
        const previous = await tx.emailVerification.findUnique({
          where: { email },
        });
        if (previous && previous.sentAt.getTime() + 60000 > now.getTime())
          throw new ApiError(
            429,
            'AUTH429',
            '인증번호는 60초 후 다시 요청할 수 있습니다.',
          );
        const sameWindow = previous && previous.windowEndsAt > now;
        if (sameWindow && previous.sendCount >= 5)
          throw new ApiError(
            429,
            'AUTH429',
            '이메일 발송 한도를 초과했습니다. 1시간 후 다시 시도해 주세요.',
          );
        const data = {
          purpose,
          codeHash,
          expiresAt: new Date(now.getTime() + EMAIL_CODE_SECONDS * 1000),
          sentAt: now,
          attempts: 0,
          proofHash: null,
          proofExpiresAt: null,
          sendCount: sameWindow ? previous.sendCount + 1 : 1,
          windowEndsAt: sameWindow
            ? previous.windowEndsAt
            : new Date(now.getTime() + 3600000),
        };
        await tx.emailVerification.upsert({
          where: { email },
          create: { email, ...data },
          update: data,
        });
        // Do not disclose whether the reset email belongs to an account.
        if (
          purpose === EmailVerificationPurpose.SIGNUP ||
          (await tx.user.findUnique({ where: { email } }))?.passwordHash
        )
          await this.mail.sendCode(email, code, purpose);
      },
      { timeout: 20000, maxWait: 5000 },
    );
    return { expiresIn: EMAIL_CODE_SECONDS, resendAfter: 60 };
  }

  async verify(
    email: string,
    code: string,
    purpose: EmailVerificationPurpose = EmailVerificationPurpose.SIGNUP,
  ) {
    const codeHash = this.hash(email, code, purpose);
    const token = randomBytes(32).toString('hex');
    const now = new Date();
    const proofExpiresAt = new Date(now.getTime() + EMAIL_PROOF_SECONDS * 1000);
    const verified = await this.prisma.$transaction(async (tx) => {
      // Every submitted code consumes one attempt atomically, including concurrent requests.
      const attempt = await tx.emailVerification.updateMany({
        where: {
          email,
          purpose,
          expiresAt: { gt: now },
          attempts: { lt: 5 },
          proofHash: null,
        },
        data: { attempts: { increment: 1 } },
      });
      if (attempt.count !== 1) return false;
      const result = await tx.emailVerification.updateMany({
        where: {
          email,
          purpose,
          codeHash,
          expiresAt: { gt: now },
          proofHash: null,
        },
        data: { proofHash: hashRefreshToken(token), proofExpiresAt },
      });
      return result.count === 1;
    });
    if (!verified)
      throw new ApiError(
        400,
        'AUTH400',
        '인증번호가 올바르지 않거나 만료되었습니다. 다시 요청해 주세요.',
      );
    return { emailVerificationToken: token, expiresIn: EMAIL_PROOF_SECONDS };
  }
}
