import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ApiErrorFilter } from '../../common/http/api-error';
import { AuthService } from './auth.service';
import {
  AuthRequest,
  AuthSessionGuard,
  LogoutGuard,
  LogoutRequest,
} from './auth-session.guard';
import { AuthRateLimitGuard } from './auth-rate-limit.guard';
import {
  LoginDto,
  RefreshTokenDto,
  SignupDto,
  TokenResponseDto,
  UserResponseDto,
} from './auth.dto';

const success = <T>(code: string, message: string, result: T) => ({
  isSuccess: true,
  code,
  message,
  result,
});
@ApiTags('Auth')
@Controller('auth')
@UseFilters(ApiErrorFilter)
@ApiResponse({
  status: 400,
  description: 'COMMON400: 요청 형식/필드 검증 실패',
})
@ApiResponse({
  status: 401,
  description: 'AUTH401: 인증 실패 또는 만료·폐기된 토큰',
})
@ApiResponse({ status: 500, description: 'COMMON500: DB 또는 서버 설정 오류' })
export class AuthController {
  constructor(private readonly service: AuthService) {}

  @Post('signup')
  @HttpCode(201)
  @UseGuards(AuthRateLimitGuard)
  @ApiOperation({
    summary: '이메일 회원가입 및 자동 로그인',
    description: '소셜 로그인·이메일 소유권 인증은 별도 범위입니다.',
  })
  @ApiResponse({ status: 201, type: TokenResponseDto })
  @ApiResponse({ status: 409, description: 'AUTH409: 이미 사용 중인 이메일' })
  @ApiResponse({ status: 429, description: 'AUTH429: 인증 요청 한도 초과' })
  async signup(@Body() dto: SignupDto) {
    return success(
      'AUTH201',
      '회원가입에 성공했습니다.',
      await this.service.signup(dto),
    );
  }

  @Post('login')
  @HttpCode(200)
  @UseGuards(AuthRateLimitGuard)
  @ApiOperation({ summary: '이메일·비밀번호 로그인' })
  @ApiResponse({ status: 200, type: TokenResponseDto })
  @ApiResponse({ status: 429, description: 'AUTH429: 인증 요청 한도 초과' })
  async login(@Body() dto: LoginDto) {
    return success(
      'AUTH200',
      '로그인에 성공했습니다.',
      await this.service.login(dto),
    );
  }

  @Post('refresh')
  @HttpCode(200)
  @UseGuards(AuthRateLimitGuard)
  @ApiOperation({
    summary: '토큰 갱신',
    description:
      'Refresh Token은 1회 사용 후 교체됩니다. 클라이언트는 갱신 요청을 직렬화하고 새 토큰 쌍을 저장해야 합니다.',
  })
  @ApiResponse({ status: 200, type: TokenResponseDto })
  @ApiResponse({ status: 429, description: 'AUTH429: 인증 요청 한도 초과' })
  async refresh(@Body() dto: RefreshTokenDto) {
    return success(
      'AUTH200',
      '토큰을 갱신했습니다.',
      await this.service.refresh(dto.refreshToken),
    );
  }

  @Get('me')
  @UseGuards(AuthSessionGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '내 정보 조회' })
  @ApiResponse({ status: 200, type: UserResponseDto })
  me(@Req() request: AuthRequest) {
    return success('AUTH200', '내 정보를 조회했습니다.', request.user);
  }

  @Post('logout')
  @HttpCode(200)
  @UseGuards(LogoutGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: '현재 기기 로그아웃',
    description:
      '현재 세션의 Access/Refresh Token을 즉시 폐기합니다. 유효 기간 내 같은 세션의 재요청도 200으로 응답합니다. 다른 기기는 유지됩니다.',
  })
  @ApiResponse({
    status: 200,
    description: 'AUTH200: 로그아웃 완료, result는 null',
  })
  async logout(@Req() request: LogoutRequest) {
    const { sub, sid } = request.logoutTarget;
    await this.service.logout(sub, sid);
    return success('AUTH200', '로그아웃했습니다.', null);
  }
}
