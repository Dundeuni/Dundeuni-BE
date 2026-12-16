import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthSessionGuard } from '../../domains/auth/auth-session.guard';
import { AuthenticatedRequest } from './access-token.guard';

export const DEVELOPMENT_USER_ID = 'development-user';

@Injectable()
export class RequestUserGuard implements CanActivate {
  constructor(
    private readonly environment: ConfigService,
    private readonly sessions: AuthSessionGuard,
  ) {}

  canActivate(context: ExecutionContext): boolean | Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    // Only anonymous analysis fixtures use the development identity.
    if (
      request.headers.authorization === undefined &&
      process.env.NODE_ENV !== 'production' &&
      this.environment.get<string>('NODE_ENV') === 'development'
    ) {
      request.user = { id: DEVELOPMENT_USER_ID };
      return true;
    }
    return this.sessions.canActivate(context);
  }
}
