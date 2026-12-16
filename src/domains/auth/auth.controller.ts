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
import { AuthEmailService } from './auth-email.service';
import { SendEmailCodeDto, VerifyEmailCodeDto } from './auth-email.dto';
import { ResetPasswordDto } from './reset-password.dto';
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
  constructor(
    private readonly service: AuthService,
    private readonly emailService: AuthEmailService,
  ) {}

  @Post('email/send-code')
  @HttpCode(200)
  @UseGuards(AuthRateLimitGuard)
  @ApiOperation({
    summary: '회원가입·비밀번호 재설정 이메일 인증번호 발송',
    description:
      'purpose: SIGNUP 또는 PASSWORD_RESET. 재설정은 가입 여부와 무관하게 같은 응답이며 가입된 이메일에만 발송합니다.',
  })
  @ApiResponse({
    status: 200,
    description:
      'result: { expiresIn: 180, resendAfter: 60 }. 인증번호는 이메일로만 전송됩니다.',
  })
  @ApiResponse({
    status: 429,
    description: 'AUTH429: 재발송 대기 또는 발송 한도 초과',
  })
  @ApiResponse({
    status: 503,
    description: 'AUTH503: SMTP 미설정 또는 발송 실패',
  })
  async sendEmailCode(@Body() dto: SendEmailCodeDto) {
    return success(
      'AUTH200',
      '인증번호를 발송했습니다.',
      await this.emailService.send(dto.email, dto.purpose),
    );
  }

  @Post('email/verify-code')
  @HttpCode(200)
  @UseGuards(AuthRateLimitGuard)
  @ApiOperation({
    summary: '이메일 인증번호 확인',
    description:
      '발송할 때와 같은 purpose를 제출합니다. 성공 시 10분 동안 해당 용도로 한 번만 사용할 수 있는 emailVerificationToken을 반환합니다.',
  })
  @ApiResponse({
    status: 200,
    description: 'result: { emailVerificationToken: string, expiresIn: 600 }',
  })
  @ApiResponse({
    status: 400,
    description:
      'AUTH400: 잘못된 번호, 만료, 5회 시도 초과 또는 이미 확인한 번호',
  })
  async verifyEmailCode(@Body() dto: VerifyEmailCodeDto) {
    return success(
      'AUTH200',
      '이메일 인증이 완료되었습니다.',
      await this.emailService.verify(dto.email, dto.code, dto.purpose),
    );
  }

  @Post('password/reset')
  @HttpCode(200)
  @UseGuards(AuthRateLimitGuard)
  @ApiOperation({
    summary: '이메일 인증 후 비밀번호 재설정',
    description:
      'PASSWORD_RESET 인증 토큰이 필요합니다. 이전 비밀번호와 달라야 하며, 완료 시 모든 기기의 인증 세션을 즉시 폐기합니다. 다시 로그인해야 합니다.',
  })
  @ApiResponse({
    status: 200,
    description: 'AUTH200: 비밀번호 변경 완료. result: null',
  })
  @ApiResponse({
    status: 400,
    description:
      'AUTH400: 인증 토큰 오류·만료·재사용 또는 이전과 같은 비밀번호. COMMON400: 비밀번호 규칙·확인 불일치',
  })
  async resetPassword(@Body() dto: ResetPasswordDto) {
    await this.service.resetPassword(dto);
    return success(
      'AUTH200',
      '비밀번호가 변경되었습니다. 다시 로그인해 주세요.',
      null,
    );
  }

  @Post('signup')
  @HttpCode(201)
  @UseGuards(AuthRateLimitGuard)
  @ApiOperation({
    summary: '이메일 회원가입 및 자동 로그인',
    description:
      '이메일 인증번호 확인 후 발급받은 emailVerificationToken이 필요합니다. 소셜 로그인은 /auth/kakao 또는 /auth/google을 사용합니다.',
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
