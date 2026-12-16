import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthRepository } from './auth.repository';
import { AuthTokenService } from './auth-token.service';
import { PasswordService } from './password.service';
import { AuthSessionGuard, LogoutGuard } from './auth-session.guard';
import { AuthRateLimitGuard } from './auth-rate-limit.guard';
import { AuthEmailService } from './auth-email.service';
import { AuthMailService } from './auth-mail.service';

@Module({
  imports: [ConfigModule, JwtModule.register({})],
  controllers: [AuthController],
  providers: [
    PrismaService,
    AuthService,
    AuthEmailService,
    AuthMailService,
    AuthRepository,
    AuthTokenService,
    PasswordService,
    AuthSessionGuard,
    LogoutGuard,
    AuthRateLimitGuard,
  ],
  exports: [AuthSessionGuard, AuthRepository, AuthTokenService],
})
export class AuthModule {}
