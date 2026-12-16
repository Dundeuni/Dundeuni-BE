import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  SocialProviderService,
  SocialProfile,
} from './social-provider.service';
import { SocialAuthRepository } from './social-auth.repository';
import {
  AuthTokenService,
  ACCESS_SECONDS,
  REFRESH_SECONDS,
  hashRefreshToken,
} from './auth-token.service';
import { TokenResultDto } from './auth.dto';

@Injectable()
export class SocialAuthService {
  constructor(
    private readonly providers: SocialProviderService,
    private readonly repository: SocialAuthRepository,
    private readonly tokens: AuthTokenService,
  ) {}
  async kakao(token: string) {
    return this.login(await this.providers.kakao(token));
  }
  async google(token: string) {
    return this.login(await this.providers.googleIdToken(token));
  }

  private async login(profile: SocialProfile): Promise<TokenResultDto> {
    const id = randomUUID();
    const refreshToken = this.tokens.refreshToken();
    const expiresAt = new Date(Date.now() + REFRESH_SECONDS * 1000);
    const { user, accessToken } = await this.repository.login(
      profile,
      { id, tokenHash: hashRefreshToken(refreshToken), expiresAt },
      (userId) => this.tokens.issueAccess(userId, id),
    );
    return {
      user: {
        id: user.id,
        email: user.email,
        nickname: user.nickname,
        createdAt: user.createdAt,
      },
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: ACCESS_SECONDS,
      refreshExpiresAt: expiresAt,
    };
  }
}
