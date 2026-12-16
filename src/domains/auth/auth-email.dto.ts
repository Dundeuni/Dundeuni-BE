import { Transform } from 'class-transformer';
import { IsEmail, IsString, Matches, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class SendEmailCodeDto {
  @ApiProperty({ example: 'tester@example.com', maxLength: 254 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export class VerifyEmailCodeDto extends SendEmailCodeDto {
  @ApiProperty({ example: '123456', pattern: '^[0-9]{6}$', writeOnly: true })
  @IsString()
  @Matches(/^[0-9]{6}$/)
  code!: string;
}
