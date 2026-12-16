import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Request } from 'express';
import { ApiError } from '../../common/http/api-error';

/** Single-process limit for local deployment; use a shared limiter before horizontal scaling. */
@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  private readonly buckets = new Map<
    string,
    { count: number; until: number }
  >();
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const now = Date.now();
    for (const [key, value] of this.buckets)
      if (value.until <= now) this.buckets.delete(key);
    // Do not trust a client-supplied X-Forwarded-For header.
    const key = `${request.ip ?? request.socket.remoteAddress}:${request.path}`;
    const bucket = this.buckets.get(key);
    if (!bucket && this.buckets.size >= 10000)
      throw new ApiError(429, 'AUTH429', '잠시 후 다시 시도해 주세요.');
    const current = bucket ?? { count: 0, until: now + 60_000 };
    if (current.count >= 20)
      throw new ApiError(
        429,
        'AUTH429',
        '인증 요청이 너무 많습니다. 1분 후 다시 시도해 주세요.',
      );
    current.count++;
    this.buckets.set(key, current);
    return true;
  }
}
