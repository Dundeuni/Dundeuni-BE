import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport } from 'nodemailer';
import { ApiError } from '../../common/http/api-error';
import { EmailVerificationPurpose } from '@prisma/client';

@Injectable()
export class AuthMailService {
  constructor(private readonly config: ConfigService) {}

  async sendCode(
    email: string,
    code: string,
    purpose: EmailVerificationPurpose = EmailVerificationPurpose.SIGNUP,
  ) {
    const host = this.config.get<string>('SMTP_HOST');
    const from = this.config.get<string>('SMTP_FROM');
    const port = Number(this.config.get<string>('SMTP_PORT') ?? '587');
    const user = this.config.get<string>('SMTP_USER');
    const pass = this.config.get<string>('SMTP_PASSWORD');
    if (
      !host ||
      !from ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      !!user !== !!pass
    )
      throw new ApiError(
        503,
        'AUTH503',
        '이메일 발송 설정이 준비되지 않았습니다.',
      );
    const transport = createTransport({
      host,
      port,
      secure: port === 465,
      requireTLS: this.config.get<string>('NODE_ENV') === 'production',
      auth: user && pass ? { user, pass } : undefined,
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10000,
      logger: false,
      debug: false,
    });
    try {
      const action =
        purpose === EmailVerificationPurpose.PASSWORD_RESET
          ? '비밀번호 재설정'
          : '회원가입';
      const result = await transport.sendMail({
        from,
        to: email,
        subject: `[든든이] ${action} 이메일 인증번호`,
        text: `든든이 ${action} 인증번호는 ${code}입니다.\n3분 이내에 입력해 주세요. 본인이 요청하지 않았다면 이 메일을 무시해 주세요.`,
      });
      if (!result.accepted.length || result.rejected.length)
        throw new Error('Recipient rejected');
    } catch {
      throw new ApiError(
        503,
        'AUTH503',
        '이메일을 발송하지 못했습니다. 잠시 후 다시 시도해 주세요.',
      );
    } finally {
      transport.close();
    }
  }
}
