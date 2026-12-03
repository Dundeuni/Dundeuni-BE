import {
  Body,
  Controller,
  Get,
  HttpCode,
  Patch,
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
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { Response } from 'express';
import {
  AccessTokenGuard,
  AuthenticatedRequest,
} from '../../common/auth/access-token.guard';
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
  SyncSettingsDto,
  UpdateSharingSettingsDto,
  VerifiedInvitationDto,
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

function InvitationResponses() {
  return applyDecorators(
    ApiResponse({ status: 400, description: '유효하지 않은 초대 코드' }),
    ApiResponse({
      status: 429,
      description: '계정 또는 IP 요청 한도 초과',
      headers: { 'Retry-After': { schema: { type: 'integer', example: 600 } } },
    }),
    ApiResponse({ status: 503, description: '초대 코드 설정이 준비되지 않음' }),
  );
}

@ApiTags('Family')
@ApiBearerAuth()
@ApiResponse({ status: 401, description: '유효한 Access Token 필요' })
@Controller('family')
@UseGuards(AccessTokenGuard)
@UseFilters(ApiErrorFilter)
export class FamilyController {
  constructor(private readonly service: FamilyService) {}

  @Get()
  @ApiOperation({
    summary: '내 가족 조회',
    description: '미가입이면 result는 null입니다.',
  })
  @FamilyResponse(FamilyDto, { nullable: true })
  async getFamily(@Req() req: AuthenticatedRequest) {
    return familyResult(await this.service.getFamily(req.user.id));
  }

  @Get('dashboard')
  @ApiOperation({
    summary: '가족 대시보드',
    description:
      '가족 및 정원 정보와 공유된 최신 검사 시각. 구독·이용량·위험 라벨은 후속 연동 범위입니다.',
  })
  @FamilyResponse(FamilyDashboardDto)
  @ApiResponse({ status: 403, description: '가족 소속 필요' })
  async dashboard(@Req() req: AuthenticatedRequest) {
    return familyResult(await this.service.getDashboard(req.user.id));
  }

  @Get('members')
  @ApiOperation({ summary: '내 가족 구성원 조회' })
  @FamilyResponse(FamilyMemberDto, { array: true })
  @ApiResponse({ status: 403, description: '가족 소속 필요' })
  async members(@Req() req: AuthenticatedRequest) {
    return familyResult(await this.service.getMembers(req.user.id));
  }

  @Post('invitations')
  @ApiOperation({ summary: '관리자 초대 코드 발급·재발급' })
  @FamilyResponse(IssuedInvitationDto, { status: 201 })
  @ApiResponse({ status: 403, description: '가족 관리자 권한 필요' })
  @ApiResponse({ status: 503, description: '초대 코드 발급 불가' })
  async issue(@Req() req: AuthenticatedRequest) {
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
    @Req() req: AuthenticatedRequest,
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
  @ApiResponse({ status: 409, description: '이미 가입했거나 가족 정원 초과' })
  async accept(
    @Req() req: AuthenticatedRequest,
    @Body() body: InvitationCodeDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const outcome = await this.service.acceptInvitation(
      req.user.id,
      this.clientIp(req),
      body.code,
    );
    const data = this.unwrap(outcome, res);
    const { familyId, role, sharingEnabled } = data;
    return familyResult({ familyId, role, sharingEnabled }, 201);
  }

  @Get('sharing-settings')
  @ApiOperation({ summary: '내 검사 정보 공유 설정 조회' })
  @FamilyResponse(SharingSettingsDto)
  @ApiResponse({ status: 403, description: '가족 소속 필요' })
  async getSharing(@Req() req: AuthenticatedRequest) {
    return familyResult(await this.service.getSharingSettings(req.user.id));
  }

  @Patch('sharing-settings')
  @ApiOperation({ summary: '내 검사 정보 공유 설정 변경' })
  @FamilyResponse(SharingSettingsDto)
  @ApiResponse({ status: 400, description: '현재 공유 안내 동의 필요' })
  @ApiResponse({ status: 403, description: '가족 소속 필요' })
  @ApiResponse({ status: 503, description: '공유 안내 버전 미설정' })
  async updateSharing(
    @Req() req: AuthenticatedRequest,
    @Body() body: UpdateSharingSettingsDto,
  ) {
    return familyResult(
      await this.service.updateSharingSettings(
        req.user.id,
        body.sharingEnabled,
        body.consentVersion,
      ),
    );
  }

  @Get('sync-settings')
  @ApiOperation({ summary: '가족 동기화 모드 조회' })
  @FamilyResponse(SyncSettingsDto)
  @ApiResponse({ status: 403, description: '가족 소속 필요' })
  async getSyncSettings(@Req() req: AuthenticatedRequest) {
    return familyResult(await this.service.getSyncSettings(req.user.id));
  }

  @Patch('sync-settings')
  @ApiOperation({
    summary: '가족 동기화 모드 저장',
    description: '예약 실행은 후속 연동 범위입니다.',
  })
  @FamilyResponse(SyncSettingsDto)
  @ApiResponse({ status: 403, description: '가족 관리자 권한 필요' })
  async updateSyncSettings(
    @Req() req: AuthenticatedRequest,
    @Body() body: SyncSettingsDto,
  ) {
    return familyResult(
      await this.service.setSyncSettings(req.user.id, body.syncMode),
    );
  }

  @Get('notification-settings')
  @ApiOperation({ summary: '내 가족 알림 수신 설정 조회' })
  @FamilyResponse(NotificationSettingsDto)
  @ApiResponse({ status: 403, description: '가족 소속 필요' })
  async getNotificationSettings(@Req() req: AuthenticatedRequest) {
    return familyResult(await this.service.notificationSettings(req.user.id));
  }

  @Patch('notification-settings')
  @ApiOperation({
    summary: '내 가족 알림 수신 설정 변경',
    description: '세 설정을 함께 저장합니다. 알림 발송은 후속 연동 범위입니다.',
  })
  @FamilyResponse(NotificationSettingsDto)
  @ApiResponse({ status: 403, description: '가족 소속 필요' })
  async updateNotificationSettings(
    @Req() req: AuthenticatedRequest,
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

  private clientIp(req: AuthenticatedRequest) {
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
