import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SocialProvider } from '@prisma/client';
import { OAuth2Client } from 'google-auth-library';
import { isEmail } from 'class-validator';
import { ApiError } from '../../common/http/api-error';

export interface SocialProfile {
  provider: SocialProvider;
  subject: string;
  email: string | null;
  nickname: string;
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function email(value: unknown, verified: boolean): string | null {
  if (!verified || typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return normalized.length <= 254 && isEmail(normalized) ? normalized : null;
}
function nickname(value: unknown, fallback: string): string {
  const cleaned =
    typeof value === 'string'
      ? // eslint-disable-next-line no-control-regex -- Strip control characters from external profile names.
        Array.from(value.replace(/[\u0000-\u001f\u007f]/g, '').trim())
          .slice(0, 30)
          .join('')
      : '';
  return Array.from(cleaned).length >= 2 ? cleaned : fallback;
}
const invalid = () =>
  new ApiError(401, 'AUTH401', '유효한 소셜 로그인 토큰이 필요합니다.');
const unavailable = () =>
  new ApiError(
    503,
    'AUTH503',
    '소셜 로그인 서비스를 이용할 수 없습니다. 잠시 후 다시 시도해 주세요.',
  );

@Injectable()
export class SocialProviderService {
  private readonly google = new OAuth2Client({
    transporterOptions: { timeout: 5000, retry: false },
  });
  constructor(private readonly config: ConfigService) {}

  private async kakaoGet(
    path: string,
    token: string,
  ): Promise<Record<string, unknown>> {
    try {
      const response = await fetch(`https://kapi.kakao.com${path}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      });
      if ([400, 401, 403].includes(response.status)) {
        await response.body?.cancel();
        throw invalid();
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw unavailable();
      }
      return object(await response.json());
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw unavailable();
    }
  }

  async kakao(token: string): Promise<SocialProfile> {
    const appId = this.config.get<string>('KAKAO_APP_ID')?.trim();
    if (!appId || !/^[1-9][0-9]*$/.test(appId))
      throw new ApiError(503, 'AUTH503', '카카오 로그인 앱 설정이 필요합니다.');
    const info = await this.kakaoGet('/v1/user/access_token_info', token);
    if (
      String(info.app_id) !== appId ||
      !Number.isSafeInteger(info.id) ||
      Number(info.id) <= 0 ||
      typeof info.expires_in !== 'number' ||
      info.expires_in <= 0
    )
      throw invalid();
    const user = await this.kakaoGet('/v2/user/me', token);
    if (user.id !== info.id) throw invalid();
    const account = object(user.kakao_account);
    return {
      provider: 'KAKAO',
      subject: String(info.id),
      email: email(
        account.email,
        account.is_email_valid === true && account.is_email_verified === true,
      ),
      nickname: nickname(object(account.profile).nickname, '카카오 사용자'),
    };
  }

  async googleIdToken(idToken: string): Promise<SocialProfile> {
    const audience = (this.config.get<string>('GOOGLE_CLIENT_IDS') ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    if (
      !audience.length ||
      audience.some(
        (value) =>
          !/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(value),
      )
    )
      throw new ApiError(
        503,
        'AUTH503',
        '구글 로그인 클라이언트 설정이 필요합니다.',
      );
    try {
      // The official verifier validates Google's signature, issuer, audience and expiry.
      const ticket = await this.google.verifyIdToken({ idToken, audience });
      const payload = ticket.getPayload();
      if (
        !payload ||
        typeof payload.sub !== 'string' ||
        !payload.sub ||
        payload.sub.length > 255
      )
        throw invalid();
      return {
        provider: 'GOOGLE',
        subject: payload.sub,
        email: email(payload.email, payload.email_verified === true),
        nickname: nickname(payload.name, '구글 사용자'),
      };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      // Certificate/network failures are service failures, never invalid credentials.
      const upstream = object(error);
      if (
        upstream.name === 'GaxiosError' ||
        upstream.response ||
        [
          'ETIMEDOUT',
          'ECONNRESET',
          'ENOTFOUND',
          'EAI_AGAIN',
          'ECONNREFUSED',
        ].includes(String(upstream.code))
      )
        throw unavailable();
      throw invalid();
    }
  }
}
