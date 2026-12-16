import { ApiProperty } from '@nestjs/swagger';
import {
  IsString,
  Matches,
  MaxLength,
  ValidateBy,
  ValidationArguments,
} from 'class-validator';
import { EmailAddressDto } from './auth-email.dto';
import { NewPassword } from './new-password.decorator';

export class ResetPasswordDto extends EmailAddressDto {
  @ApiProperty({
    pattern: '^[a-f0-9]{64}$',
    writeOnly: true,
    description: 'PASSWORD_RESET 용도로 인증번호 확인 후 받은 토큰',
  })
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  emailVerificationToken!: string;

  @NewPassword()
  newPassword!: string;

  @ApiProperty({ writeOnly: true, description: '새 비밀번호 확인' })
  @IsString()
  @MaxLength(20)
  @ValidateBy({
    name: 'matchesNewPassword',
    validator: {
      validate: (value: unknown, args?: ValidationArguments) =>
        value === (args?.object as ResetPasswordDto | undefined)?.newPassword,
      defaultMessage: () => '새 비밀번호와 비밀번호 확인이 일치하지 않습니다.',
    },
  })
  confirmPassword!: string;
}
