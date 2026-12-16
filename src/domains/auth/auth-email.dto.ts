import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { EmailVerificationPurpose } from '@prisma/client';

export class EmailAddressDto {
  @ApiProperty({ example: 'tester@example.com', maxLength: 254 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export class SendEmailCodeDto extends EmailAddressDto {
  @ApiPropertyOptional({
    enum: EmailVerificationPurpose,
    default: EmailVerificationPurpose.SIGNUP,
    description:
      '회원가입 SIGNUP / 비밀번호 재설정 PASSWORD_RESET. 생략 시 SIGNUP.',
  })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsEnum(EmailVerificationPurpose)
  purpose: EmailVerificationPurpose = EmailVerificationPurpose.SIGNUP;
}

export class VerifyEmailCodeDto extends SendEmailCodeDto {
  @ApiProperty({ example: '123456', pattern: '^[0-9]{6}$', writeOnly: true })
  @IsString()
  @Matches(/^[0-9]{6}$/)
  code!: string;
}
