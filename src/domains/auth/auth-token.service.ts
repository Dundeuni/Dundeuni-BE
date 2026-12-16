import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { randomBytes, createHash } from 'node:crypto';
import { ApiError } from '../../common/http/api-error';

export const ACCESS_SECONDS = 15 * 60;
export const REFRESH_SECONDS = 14 * 24 * 60 * 60;
const ISSUER = 'dundeuni';
const AUDIENCE = 'dundeuni-app';
export const hashRefreshToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

@Injectable()
export class AuthTokenService {
  constructor(
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
  ) {}
  private secret(): string {
    const secret = this.config.get<string>('JWT_ACCESS_SECRET');
    if (
      !secret ||
      secret === 'change-me-to-a-long-random-value' ||
      Buffer.byteLength(secret) < 32
    ) {
      throw new ApiError(
        500,
        'COMMON500',
        'JWT_ACCESS_SECRET에 32바이트 이상의 비밀값이 필요합니다.',
      );
    }
    return secret;
  }
  issueAccess(userId: string, sessionId: string) {
    return this.jwt.sign(
      { sid: sessionId, tokenUse: 'access' },
      {
        secret: this.secret(),
        algorithm: 'HS256',
        subject: userId,
        issuer: ISSUER,
        audience: AUDIENCE,
        expiresIn: ACCESS_SECONDS,
      },
    );
  }
  refreshToken() {
    return randomBytes(32).toString('hex');
  }
  async verifyAccess(token: string): Promise<{ sub: string; sid: string }> {
    const secret = this.secret();
    try {
      const claims = await this.jwt.verifyAsync<Record<string, unknown>>(
        token,
        {
          secret,
          algorithms: ['HS256'],
          issuer: ISSUER,
          audience: AUDIENCE,
        },
      );
      const uuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (
        claims.tokenUse !== 'access' ||
        typeof claims.sub !== 'string' ||
        !uuid.test(claims.sub) ||
        typeof claims.sid !== 'string' ||
        !uuid.test(claims.sid) ||
        typeof claims.exp !== 'number' ||
        !Number.isFinite(claims.exp)
      )
        throw new Error();
      return { sub: claims.sub, sid: claims.sid };
    } catch {
      throw new ApiError(401, 'AUTH401', '유효한 Access Token이 필요합니다.');
    }
  }
}
