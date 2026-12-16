import {
  Body,
  Controller,
  HttpCode,
  Post,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiErrorFilter } from '../../common/http/api-error';
import { AuthRateLimitGuard } from './auth-rate-limit.guard';
import { TokenResponseDto } from './auth.dto';
import { GoogleLoginDto, KakaoLoginDto } from './social-auth.dto';
import { SocialAuthService } from './social-auth.service';

@ApiTags('Auth')
@Controller('auth')
@UseFilters(ApiErrorFilter)
@UseGuards(AuthRateLimitGuard)
@ApiResponse({ status: 400, description: 'COMMON400: 잘못된 토큰 형식' })
@ApiResponse({ status: 401, description: 'AUTH401: 무효·만료·다른 앱의 토큰' })
@ApiResponse({
  status: 409,
  description: 'AUTH409: 같은 이메일의 기존 계정이 있음. 기존 로그인 방식 사용',
})
@ApiResponse({ status: 429, description: 'AUTH429: 인증 요청 한도 초과' })
@ApiResponse({
  status: 503,
  description: 'AUTH503: 제공자 설정 미완료 또는 일시적 인증 서비스 장애',
})
export class SocialAuthController {
  constructor(private readonly service: SocialAuthService) {}

  @Post('kakao')
  @HttpCode(200)
  @ApiOperation({
    summary: '카카오 로그인 및 첫 로그인 회원 생성',
    description:
      'Kakao Android SDK의 Access Token을 검증하고 든든이 세션을 발급합니다. 제공자 토큰은 저장하지 않습니다.',
  })
  @ApiResponse({ status: 200, type: TokenResponseDto })
  async kakao(@Body() dto: KakaoLoginDto) {
    return {
      isSuccess: true,
      code: 'AUTH200',
      message: '로그인에 성공했습니다.',
      result: await this.service.kakao(dto.accessToken),
    };
  }

  @Post('google')
  @HttpCode(200)
  @ApiOperation({
    summary: '구글 로그인 및 첫 로그인 회원 생성',
    description:
      '서버의 Web Client ID로 발급받은 Google ID Token을 검증하고 든든이 세션을 발급합니다.',
  })
  @ApiResponse({ status: 200, type: TokenResponseDto })
  async google(@Body() dto: GoogleLoginDto) {
    return {
      isSuccess: true,
      code: 'AUTH200',
      message: '로그인에 성공했습니다.',
      result: await this.service.google(dto.idToken),
    };
  }
}
