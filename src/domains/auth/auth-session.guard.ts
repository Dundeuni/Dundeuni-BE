import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Request } from 'express';
import { ApiError } from '../../common/http/api-error';
import { AuthTokenService } from './auth-token.service';
import { AuthRepository } from './auth.repository';
import { UserDto } from './auth.dto';

export type AuthRequest = Request & { user: UserDto; authSessionId: string };
@Injectable()
export class AuthSessionGuard implements CanActivate {
  constructor(
    private readonly tokens: AuthTokenService,
    private readonly repository: AuthRepository,
  ) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const match =
      /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(
        request.headers.authorization ?? '',
      );
    if (!match || match[1].length > 4096)
      throw new ApiError(401, 'AUTH401', 'Access Token이 필요합니다.');
    const claims = await this.tokens.verifyAccess(match[1]);
    const session = await this.repository.findSession(claims.sid);
    if (
      !session ||
      session.userId !== claims.sub ||
      session.revokedAt ||
      session.expiresAt <= new Date()
    ) {
      throw new ApiError(401, 'AUTH401', '만료되었거나 로그아웃한 세션입니다.');
    }
    const { id, email, nickname, createdAt } = session.user;
    request.user = { id, email, nickname, createdAt };
    request.authSessionId = session.id;
    return true;
  }
}
