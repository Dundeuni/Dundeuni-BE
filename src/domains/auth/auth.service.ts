import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { User } from '@prisma/client';
import { ApiError } from '../../common/http/api-error';
import { AuthRepository } from './auth.repository';
import { PasswordService } from './password.service';
import {
  ACCESS_SECONDS,
  REFRESH_SECONDS,
  AuthTokenService,
  hashRefreshToken,
} from './auth-token.service';
import { LoginDto, SignupDto, TokenResultDto } from './auth.dto';
import { ResetPasswordDto } from './reset-password.dto';

@Injectable()
export class AuthService {
  constructor(
    private readonly repository: AuthRepository,
    private readonly passwords: PasswordService,
    private readonly tokens: AuthTokenService,
  ) {}

  private result(
    user: User,
    accessToken: string,
    refreshToken: string,
    refreshExpiresAt: Date,
  ): TokenResultDto {
    const { id, email, nickname, createdAt } = user;
    return {
      user: { id, email, nickname, createdAt },
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: ACCESS_SECONDS,
      refreshExpiresAt,
    };
  }
  async signup(dto: SignupDto) {
    const id = randomUUID();
    const sessionId = randomUUID();
    const accessToken = this.tokens.issueAccess(id, sessionId);
    if (await this.repository.findUser(dto.email))
      throw new ApiError(409, 'AUTH409', '이미 사용 중인 이메일입니다.');
    const passwordHash = await this.passwords.hash(dto.password);
    const refreshToken = this.tokens.refreshToken();
    const expiresAt = new Date(Date.now() + REFRESH_SECONDS * 1000);
    const user = await this.repository.createUser(
      { id, email: dto.email, nickname: dto.nickname, passwordHash },
      { id: sessionId, tokenHash: hashRefreshToken(refreshToken), expiresAt },
      hashRefreshToken(dto.emailVerificationToken),
    );
    return this.result(user, accessToken, refreshToken, expiresAt);
  }
  async login(dto: LoginDto) {
    const sessionId = randomUUID();
    const user = await this.repository.findUser(dto.email);
    const valid = await this.passwords.verify(
      dto.password,
      user?.passwordHash ?? null,
    );
    if (!user || !valid)
      throw new ApiError(
        401,
        'AUTH401',
        '이메일 또는 비밀번호가 올바르지 않습니다.',
      );
    const accessToken = this.tokens.issueAccess(user.id, sessionId);
    const refreshToken = this.tokens.refreshToken();
    const expiresAt = new Date(Date.now() + REFRESH_SECONDS * 1000);
    await this.repository.createSession(
      user.id,
      sessionId,
      hashRefreshToken(refreshToken),
      expiresAt,
      user.passwordHash,
    );
    return this.result(user, accessToken, refreshToken, expiresAt);
  }
  async refresh(token: string) {
    const oldHash = hashRefreshToken(token);
    const session = await this.repository.findSessionByHash(oldHash);
    const now = new Date();
    if (!session || session.revokedAt || session.expiresAt <= now) {
      throw new ApiError(401, 'AUTH401', '유효한 Refresh Token이 필요합니다.');
    }
    const accessToken = this.tokens.issueAccess(session.userId, session.id);
    const refreshToken = this.tokens.refreshToken();
    if (
      !(await this.repository.rotateSession(
        session.id,
        oldHash,
        hashRefreshToken(refreshToken),
        now,
      ))
    ) {
      throw new ApiError(
        401,
        'AUTH401',
        '이미 사용했거나 만료된 Refresh Token입니다.',
      );
    }
    return this.result(
      session.user,
      accessToken,
      refreshToken,
      session.expiresAt,
    );
  }
  async resetPassword(dto: ResetPasswordDto) {
    const proofHash = hashRefreshToken(dto.emailVerificationToken);
    const user = await this.repository.findPasswordResetUser(
      dto.email,
      proofHash,
    );
    if (!user)
      throw new ApiError(
        400,
        'AUTH400',
        '비밀번호 재설정을 위한 이메일 인증이 필요합니다.',
      );
    if (await this.passwords.verify(dto.newPassword, user.passwordHash))
      throw new ApiError(
        400,
        'AUTH400',
        '이전과 다른 새로운 비밀번호를 입력해 주세요.',
      );
    await this.repository.resetPassword(
      user,
      proofHash,
      await this.passwords.hash(dto.newPassword),
    );
  }
  async logout(userId: string, sessionId: string) {
    if (!(await this.repository.revokeSession(sessionId, userId)))
      throw new ApiError(401, 'AUTH401', '유효한 세션이 필요합니다.');
  }
}
