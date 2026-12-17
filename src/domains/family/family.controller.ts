import {
  Body,
  Delete,
  Controller,
  Get,
  HttpCode,
  Patch,
  Param,
  Post,
  Req,
  Res,
  Type,
  UseFilters,
  UseGuards,
  applyDecorators,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiOperation,
  ApiResponse,
  ApiResponseOptions,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { Response } from 'express';
import { AuthSessionGuard, AuthRequest } from '../auth/auth-session.guard';
import { ApiError, ApiErrorFilter } from '../../common/http/api-error';
import {
  FamilyDashboardDto,
  FamilyDto,
  FamilyMemberDto,
  InvitationCodeDto,
  IssuedInvitationDto,
  JoinedFamilyDto,
  NotificationSettingsDto,
  SharingSettingsDto,
  SafeCodeDto,
  UpdateSafeCodeDto,
  SyncSettingsDto,
  UpdateSharingSettingsDto,
  VerifiedInvitationDto,
  CreateFamilyDto,
  DisconnectMemberDto,
} from './family.dto';
import { FamilyService } from './family.service';

function familyResult<T>(result: T, status = 200) {
  return {
    isSuccess: true,
    code: `FAMILY${status}`,
    message: '요청이 처리되었습니다.',
    result,
  };
}

function FamilyResponse(
  model: Type<unknown>,
  options: {
    status?: number;
    array?: boolean;
    nullable?: boolean;
  } = {},
) {
  const status = options.status ?? 200;
  const ref = { $ref: getSchemaPath(model) };
  const result = options.array
    ? { type: 'array', items: ref }
    : options.nullable
      ? { type: 'object', nullable: true, allOf: [ref] }
      : ref;
  return applyDecorators(
    ApiExtraModels(model),
    ApiResponse({
      status,
      schema: {
        type: 'object',
        required: ['isSuccess', 'code', 'message', 'result'],
        properties: {
          isSuccess: { type: 'boolean', example: true },
          code: { type: 'string', example: `FAMILY${status}` },
          message: { type: 'string', example: '요청이 처리되었습니다.' },
          result,
        },
      },
    }),
  );
}

function FamilyErrorResponse(options: ApiResponseOptions) {
  return ApiResponse({
    ...options,
    schema: {
      type: 'object',
      required: ['isSuccess', 'code', 'message', 'result'],
      properties: {
        isSuccess: { type: 'boolean', example: false },
        code: { type: 'string' },
        message: { type: 'string' },
        result: { type: 'object', nullable: true, example: null },
      },
    },
  });
}

function InvitationResponses() {
  return applyDecorators(
    FamilyErrorResponse({
      status: 400,
      description: '유효하지 않은 초대 코드',
    }),
    FamilyErrorResponse({
      status: 429,
      description: '계정 또는 IP 요청 한도 초과',
      headers: { 'Retry-After': { schema: { type: 'integer', example: 600 } } },
    }),
    FamilyErrorResponse({
      status: 503,
      description: '초대 코드 설정이 준비되지 않음',
    }),
  );
}

@ApiTags('Family')
@ApiBearerAuth()
@FamilyErrorResponse({
  status: 401,
  description:
    '유효한 Access Token과 폐기·만료되지 않은 본인 DB 세션 필요 (AUTH401)',
})
@Controller('family')
@UseGuards(AuthSessionGuard)
@UseFilters(ApiErrorFilter)
export class FamilyController {
  constructor(private readonly service: FamilyService) {}

  @Get()
  @ApiOperation({
    summary: '내 가족 조회',
    description: '미가입이면 result는 null입니다.',
  })
  @FamilyResponse(FamilyDto, { nullable: true })
  async getFamily(@Req() req: AuthRequest) {
    return familyResult(await this.service.getFamily(req.user.id));
  }

  @Post()
  @ApiOperation({ summary: '가족 그룹 생성 (생성자는 관리자)' })
  @FamilyResponse(FamilyDto, { status: 201 })
  @FamilyErrorResponse({ status: 409, description: '이미 가족에 가입됨' })
  async createFamily(@Req() req: AuthRequest, @Body() body: CreateFamilyDto) {
    return familyResult(await this.service.createFamilyForUser(req.user.id, body.name), 201);
  }

  @Delete('members/:memberId')
  @ApiOperation({ summary: '관리자가 일반 구성원 연결 해제' })
  @FamilyResponse(DisconnectMemberDto)
  @FamilyErrorResponse({ status: 403, description: '가족 관리자 권한 필요' })
  async disconnect(@Req() req: AuthRequest, @Param('memberId') memberId: string) {
    return familyResult({ disconnected: await this.service.disconnectMember(req.user.id, memberId) });
  }

  @Delete('membership')
  @ApiOperation({ summary: '일반 구성원 본인 가족 탈퇴' })
  async leave(@Req() req: AuthRequest) {
    return familyResult(await this.service.leaveFamily(req.user.id));
  }

  @Get('dashboard')
  @ApiOperation({
    summary: '가족 대시보드',
    description:
      '가족 및 정원 정보와 동의한 유형 중 최신 검사 상태. 구독·이용량은 후속 연동 범위입니다.',
  })
  @FamilyResponse(FamilyDashboardDto)
  @FamilyErrorResponse({ status: 403, description: '가족 소속 필요' })
  async dashboard(@Req() req: AuthRequest) {
    return familyResult(await this.service.getDashboard(req.user.id));
  }

  @Get('members')
  @ApiOperation({
    summary: '내 가족 구성원과 동의한 유형 중 최신 검사 상태 조회',
  })
  @FamilyResponse(FamilyMemberDto, { array: true })
  @FamilyErrorResponse({ status: 403, description: '가족 소속 필요' })
  async members(@Req() req: AuthRequest) {
    return familyResult(await this.service.getMembers(req.user.id));
  }

  @Post('invitations')
  @ApiOperation({ summary: '관리자 초대 코드 발급·재발급' })
  @FamilyResponse(IssuedInvitationDto, { status: 201 })
  @FamilyErrorResponse({ status: 403, description: '가족 관리자 권한 필요' })
  @FamilyErrorResponse({ status: 503, description: '초대 코드 발급 불가' })
  async issue(@Req() req: AuthRequest) {
    return familyResult(await this.service.issueInvitation(req.user.id), 201);
  }

  @Post('invitations/verify')
  @HttpCode(200)
  @ApiOperation({
    summary: '초대 코드 확인',
    description: '확인은 초대 코드를 소비하지 않습니다.',
  })
  @FamilyResponse(VerifiedInvitationDto)
  @InvitationResponses()
  async verify(
    @Req() req: AuthRequest,
    @Body() body: InvitationCodeDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const outcome = await this.service.verifyInvitation(
      req.user.id,
      this.clientIp(req),
      body.code,
    );
    const data = this.unwrap(outcome, res);
    return familyResult({
      familyName: data.familyName,
      expiresAt: data.expiresAt,
      ...this.service.capacity(data.memberCount),
    });
  }

  @Post('invitations/accept')
  @ApiOperation({
    summary: '초대 코드로 가족 가입',
    description: '가입 직후 검사 정보 공유는 기본 OFF입니다.',
  })
  @FamilyResponse(JoinedFamilyDto, { status: 201 })
  @InvitationResponses()
  @FamilyErrorResponse({
    status: 409,
    description: '이미 가입했거나 가족 정원 초과',
  })
  async accept(
    @Req() req: AuthRequest,
    @Body() body: InvitationCodeDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const outcome = await this.service.acceptInvitation(
      req.user.id,
      this.clientIp(req),
      body.code,
    );
    const data = this.unwrap(outcome, res);
    const { familyId, role, textSharingEnabled, imageSharingEnabled } = data;
    return familyResult(
      {
        familyId,
        role,
        textSharingEnabled,
        imageSharingEnabled,
        sharingEnabled: textSharingEnabled && imageSharingEnabled,
      },
      201,
    );
  }

  @Get('sharing-settings')
  @ApiOperation({ summary: '내 텍스트·이미지 검사 공유 설정 조회' })
  @FamilyResponse(SharingSettingsDto)
  @FamilyErrorResponse({ status: 403, description: '가족 소속 필요' })
  async getSharing(@Req() req: AuthRequest) {
    return familyResult(await this.service.getSharingSettings(req.user.id));
  }

  @Patch('sharing-settings')
  @ApiOperation({
    summary: '내 텍스트·이미지 검사 공유 설정 변경',
    description:
      '유형별 토글 또는 구형 sharingEnabled 중 한 형식만 전달합니다. 구형 ON으로 새 동의를 만들 수 없습니다. 생략한 유형은 유지하며 true 요청에는 현재 consentVersion이 필요합니다.',
  })
  @FamilyResponse(SharingSettingsDto)
  @FamilyErrorResponse({ status: 400, description: '현재 공유 안내 동의 필요' })
  @FamilyErrorResponse({ status: 403, description: '가족 소속 필요' })
  @FamilyErrorResponse({ status: 503, description: '공유 안내 버전 미설정' })
  async updateSharing(
    @Req() req: AuthRequest,
    @Body() body: UpdateSharingSettingsDto,
  ) {
    return familyResult(
      await this.service.updateSharingSettings(req.user.id, body),
    );
  }

  @Get('sync-settings')
  @ApiOperation({ summary: '가족 동기화 모드 조회' })
  @FamilyResponse(SyncSettingsDto)
  @FamilyErrorResponse({ status: 403, description: '가족 소속 필요' })
  async getSyncSettings(@Req() req: AuthRequest) {
    return familyResult(await this.service.getSyncSettings(req.user.id));
  }

  @Patch('sync-settings')
  @ApiOperation({
    summary: '가족 동기화 모드 저장',
    description: '모드별 공개 기준 시각을 가족 조회에 적용합니다.',
  })
  @FamilyResponse(SyncSettingsDto)
  @FamilyErrorResponse({ status: 400, description: '잘못된 동기화 모드' })
  @FamilyErrorResponse({ status: 403, description: '가족 관리자 권한 필요' })
  async updateSyncSettings(
    @Req() req: AuthRequest,
    @Body() body: SyncSettingsDto,
  ) {
    return familyResult(
      await this.service.setSyncSettings(req.user.id, body.syncMode),
    );
  }

  @Get('notification-settings')
  @ApiOperation({ summary: '내 가족 알림 수신 설정 조회' })
  @FamilyResponse(NotificationSettingsDto)
  @FamilyErrorResponse({ status: 403, description: '가족 소속 필요' })
  async getNotificationSettings(@Req() req: AuthRequest) {
    return familyResult(await this.service.notificationSettings(req.user.id));
  }

  @Patch('notification-settings')
  @ApiOperation({
    summary: '내 가족 알림 수신 설정 변경',
    description: '세 설정을 함께 저장합니다. 알림 발송은 후속 연동 범위입니다.',
  })
  @FamilyResponse(NotificationSettingsDto)
  @FamilyErrorResponse({
    status: 400,
    description: '세 가지 Boolean 설정 필요',
  })
  @FamilyErrorResponse({ status: 403, description: '가족 소속 필요' })
  async updateNotificationSettings(
    @Req() req: AuthRequest,
    @Body()
    {
      dangerNotificationsEnabled,
      cautionNotificationsEnabled,
      sosNotificationsEnabled,
    }: NotificationSettingsDto,
  ) {
    return familyResult(
      await this.service.notificationSettings(req.user.id, {
        dangerNotificationsEnabled,
        cautionNotificationsEnabled,
        sosNotificationsEnabled,
      }),
    );
  }

  @Get('safe-code')
  @ApiOperation({ summary: '가족 암구호 설정 및 질문 조회' })
  @FamilyResponse(SafeCodeDto)
  @FamilyErrorResponse({ status: 403, description: '가족 소속 필요' })
  async getSafeCode(@Req() req: AuthRequest) {
    return familyResult(await this.service.getSafeCode(req.user.id));
  }

  @Patch('safe-code')
  @ApiOperation({
    summary: '관리자 가족 암구호 등록·변경',
    description: '서버 재인증 검증기 연동 전에는 503을 반환합니다.',
  })
  @FamilyResponse(SafeCodeDto)
  @FamilyErrorResponse({ status: 400, description: '질문 또는 정답 입력 오류' })
  @FamilyErrorResponse({
    status: 403,
    description: '가족 관리자 권한 및 재인증 필요',
  })
  @FamilyErrorResponse({ status: 503, description: '재인증 검증기 미연동' })
  async updateSafeCode(
    @Req() req: AuthRequest,
    @Body() body: UpdateSafeCodeDto,
  ) {
    return familyResult(
      await this.service.updateSafeCode(req.user.id, body, req.headers),
    );
  }

  private clientIp(req: AuthRequest) {
    return req.ip ?? req.socket.remoteAddress ?? 'unknown';
  }

  private unwrap<T>(
    outcome:
      | { data: T }
      | { error: 'invalid' | 'alreadyJoined' | 'full' }
      | { retryAfterSeconds: number },
    res: Response,
  ): T {
    if ('retryAfterSeconds' in outcome) {
      res.setHeader('Retry-After', outcome.retryAfterSeconds);
      throw new ApiError(429, 'COMMON429', '잠시 후 다시 시도해 주세요.');
    }
    if ('data' in outcome) return outcome.data;
    if (outcome.error === 'alreadyJoined')
      throw new ApiError(
        409,
        'COMMON409',
        '이미 가족 그룹에 소속되어 있습니다.',
      );
    if (outcome.error === 'full')
      throw new ApiError(409, 'COMMON409', '가족 인원 한도에 도달했습니다.');
    throw new ApiError(400, 'COMMON400', '유효하지 않은 초대 코드입니다.');
  }
}
