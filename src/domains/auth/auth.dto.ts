import { Transform } from 'class-transformer';
import { IsEmail, IsString, Length, Matches, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { NewPassword } from './new-password.decorator';

export class LoginDto {
  @ApiProperty({ example: 'tester@example.com', maxLength: 254 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ minLength: 8, maxLength: 128, writeOnly: true })
  @IsString()
  @Length(8, 128)
  password!: string;
}

export class SignupDto extends LoginDto {
  @NewPassword()
  declare password: string;

  @ApiProperty({
    description: '이메일 인증번호 확인 후 받은 일회용 토큰',
    pattern: '^[a-f0-9]{64}$',
    writeOnly: true,
  })
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  emailVerificationToken!: string;

  @ApiProperty({ example: '든든이', minLength: 2, maxLength: 30 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Length(2, 30)
  // eslint-disable-next-line no-control-regex -- Nicknames must exclude ASCII control characters.
  @Matches(/^[^\u0000-\u001f\u007f]+$/)
  nickname!: string;
}

export class RefreshTokenDto {
  @ApiProperty({
    description: '로그인 시 발급한 불투명 Refresh Token',
    writeOnly: true,
    pattern: '^[a-f0-9]{64}$',
  })
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  refreshToken!: string;
}

export class UserDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({
    example: 'tester@example.com',
    type: String,
    nullable: true,
    description: '이메일 미제공 소셜 계정은 null',
  })
  email!: string | null;
  @ApiProperty({ example: '든든이' }) nickname!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
}

export class TokenResultDto {
  @ApiProperty({ type: UserDto }) user!: UserDto;
  @ApiProperty({ example: 'Bearer' }) tokenType!: string;
  @ApiProperty() accessToken!: string;
  @ApiProperty() refreshToken!: string;
  @ApiProperty({ example: 900, description: 'Access Token 유효 기간(초)' })
  expiresIn!: number;
  @ApiProperty({
    format: 'date-time',
    description: '세션 절대 만료 시각. 갱신해도 연장되지 않음.',
  })
  refreshExpiresAt!: Date;
}

export class TokenResponseDto {
  @ApiProperty({ example: true }) isSuccess!: boolean;
  @ApiProperty({ example: 'AUTH200' }) code!: string;
  @ApiProperty() message!: string;
  @ApiProperty({ type: TokenResultDto }) result!: TokenResultDto;
}

export class UserResponseDto {
  @ApiProperty({ example: true }) isSuccess!: boolean;
  @ApiProperty({ example: 'AUTH200' }) code!: string;
  @ApiProperty() message!: string;
  @ApiProperty({ type: UserDto }) result!: UserDto;
}
