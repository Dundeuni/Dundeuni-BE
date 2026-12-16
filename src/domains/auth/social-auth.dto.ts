import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class KakaoLoginDto {
  @ApiProperty({
    writeOnly: true,
    description:
      'Kakao Android SDK에서 발급받은 Access Token. 사용자 ID나 이메일을 직접 보내지 않습니다.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  @Matches(/^\S+$/)
  accessToken!: string;
}

export class GoogleLoginDto {
  @ApiProperty({
    writeOnly: true,
    description:
      'Credential Manager에서 서버의 Web Client ID로 발급받은 Google ID Token',
  })
  @IsString()
  @MaxLength(8192)
  @Matches(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
  idToken!: string;
}
