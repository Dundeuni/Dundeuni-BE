import { ApiError } from '../../src/common/http/api-error';
import {
  AuthRepository,
  SessionUser,
} from '../../src/domains/auth/auth.repository';
import { User } from '@prisma/client';
import { JwtService } from '@nestjs/jwt';
import { AuthTokenService } from '../../src/domains/auth/auth-token.service';
import { AuthService } from '../../src/domains/auth/auth.service';
import { PasswordService } from '../../src/domains/auth/password.service';
import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
// HTTP contract tests use an in-memory repository. Real SQL tests are separate.
export class MemoryRepository {
  users = new Map<string, User>();
  sessions = new Map<string, SessionUser>();
  async findUser(email: string) {
    return this.users.get(email) ?? null;
  }
  async createUser(
    user: Omit<User, 'createdAt' | 'updatedAt'> & {
      email: string;
      passwordHash: string;
    },
    session: { id: string; tokenHash: string; expiresAt: Date },
  ) {
    if (this.users.has(user.email))
      throw new ApiError(409, 'AUTH409', '이미 사용 중인 이메일입니다.');
    const row = { ...user, createdAt: new Date(), updatedAt: new Date() };
    this.users.set(row.email, row);
    await this.createSession(
      row.id,
      session.id,
      session.tokenHash,
      session.expiresAt,
    );
    return row;
  }
  async createSession(
    userId: string,
    id: string,
    tokenHash: string,
    expiresAt: Date,
  ) {
    const user = [...this.users.values()].find((row) => row.id === userId)!;
    const row: SessionUser = {
      id,
      userId,
      tokenHash,
      expiresAt,
      revokedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      user,
    };
    this.sessions.set(id, row);
    return row;
  }
  async findSessionByHash(hash: string) {
    return (
      [...this.sessions.values()].find((row) => row.tokenHash === hash) ?? null
    );
  }
  async findSession(id: string) {
    return this.sessions.get(id) ?? null;
  }
  async rotateSession(id: string, hash: string, tokenHash: string, now: Date) {
    const row = this.sessions.get(id);
    if (!row || row.tokenHash !== hash || row.revokedAt || row.expiresAt <= now)
      return false;
    row.tokenHash = tokenHash;
    return true;
  }
  async revokeSession(id: string, userId: string) {
    const row = this.sessions.get(id);
    if (!row || row.userId !== userId || row.expiresAt <= new Date())
      return false;
    row.revokedAt ??= new Date();
    return true;
  }
}

export const memoryAuthProviders = [
  JwtService,
  AuthTokenService,
  PasswordService,
  AuthService,
  { provide: AuthRepository, useClass: MemoryRepository },
];

// Controller-only tests use the real token service and session guard with an in-memory repository.
export async function memoryLogin(app: INestApplication) {
  const auth = app.get(AuthService);
  const email = randomUUID() + '@example.com';
  const password = 'Qa1!' + randomUUID().slice(0, 12);
  await auth.signup({
    email,
    password,
    nickname: '테스트',
    emailVerificationToken: 'a'.repeat(64),
  });
  const login = await auth.login({ email, password });
  return {
    userId: login.user.id,
    authorization: 'Bearer ' + login.accessToken,
  };
}
