import { materialFields } from './history-material';
import { AuthRequest, AuthSessionGuard } from '../auth/auth-session.guard';
import { maskPhone, redactPhoneText } from './phone-privacy.policy';
import {
  Controller,
  Delete,
  Get,
  Header,
  StreamableFile,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiTags,
  ApiProduces,
  ApiQuery,
  ApiOkResponse,
} from '@nestjs/swagger';
import { effectiveModel } from './image-recheck';
import { ApiError, ApiErrorFilter } from '../../common/http/api-error';
import { PrismaService } from '../../prisma/prisma.service';

@ApiTags('History')
@ApiBearerAuth()
@Controller('history')
@UseGuards(AuthSessionGuard)
@UseFilters(ApiErrorFilter)
export class HistoryController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: '이미지·텍스트·전화번호 분석 기록 목록 (최신순)' })
  async list(@Req() request: AuthRequest, @Query('limit') limit?: string) {
    const take = limit === undefined ? 20 : Number(limit);
    if (!Number.isInteger(take) || take < 1 || take > 100)
      throw new ApiError(400, 'COMMON400', 'limit은 1~100 정수여야 합니다.');
    const items = await this.prisma.analysis.findMany({
      where: { userId: request.user.id, expiresAt: { gt: new Date() } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
      select: {
        id: true,
        type: true,
        status: true,
        createdAt: true,
        completedAt: true,
        expiresAt: true,
        textPreview: true,
        errorCode: true,
        material: { select: { analysisId: true } },
        phoneResult: { select: { phoneNumber: true, riskLevel: true } },
      },
    });
    return {
      isSuccess: true,
      code: 'HISTORY200',
      message: '분석 기록 조회에 성공했습니다.',
      result: {
        items: items.map(({ material, ...item }) =>
          item.phoneResult
            ? {
                ...item,
                phoneResult: {
                  riskLevel: item.phoneResult.riskLevel,
                  phoneNumber: maskPhone(item.phoneResult.phoneNumber),
                },
              }
            : { ...item, ...materialFields({ ...item, material }) },
        ),
      },
    };
  }

  @Get(':analysisId/image')
  @ApiOperation({ summary: '본인의 미만료 검사 이미지 또는 썸네일' })
  @ApiProduces('image/webp')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  @ApiQuery({ name: 'size', required: false, enum: ['detail', 'thumbnail'] })
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async image(
    @Req() request: AuthRequest,
    @Param('analysisId', new ParseUUIDPipe()) id: string,
    @Query('size') size = 'detail',
  ) {
    if (size !== 'thumbnail' && size !== 'detail')
      throw new ApiError(
        400,
        'COMMON400',
        '올바른 이미지 크기를 선택해 주세요.',
      );
    const thumbnail = size === 'thumbnail';
    const row = await this.prisma.historyMaterial.findFirst({
      where: {
        analysisId: id,
        analysis: {
          userId: request.user.id,
          type: 'IMAGE',
          status: 'COMPLETED',
          expiresAt: { gt: new Date() },
        },
      },
      select: { thumbnail, image: !thumbnail },
    });
    const bytes = thumbnail ? row?.thumbnail : row?.image;
    if (!bytes)
      throw new ApiError(404, 'COMMON404', '검사 이미지를 찾을 수 없습니다.');
    return new StreamableFile(bytes, {
      type: 'image/webp',
      length: bytes.byteLength,
    });
  }

  @Get(':analysisId')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: '분석 기록 상세: 텍스트 결과·전화번호 결과·이미지 모델 결과',
  })
  async detail(
    @Req() request: AuthRequest,
    @Param('analysisId', new ParseUUIDPipe()) id: string,
  ) {
    const row = await this.prisma.analysis.findFirst({
      where: { id, userId: request.user.id, expiresAt: { gt: new Date() } },
      select: {
        id: true,
        type: true,
        status: true,
        createdAt: true,
        completedAt: true,
        expiresAt: true,
        errorCode: true,
        textPreview: true,
        textResult: true,
        photoSelection: true,
        material: { select: { maskedText: true } },
        aiGenerationScore: true,
        modelResults: {
          select: {
            kind: true,
            recheck: true,
            modelName: true,
            modelVersion: true,
            policyVersion: true,
            status: true,
            decision: true,
            displayScore: true,
            reasons: true,
            limitations: true,
            errorCode: true,
            retryable: true,
          },
        },
        phoneResult: {
          select: {
            phoneNumber: true,
            provider: true,
            riskLevel: true,
            spamType: true,
            reportCount: true,
            reasons: true,
            policyVersion: true,
            analyzedAt: true,
          },
        },
      },
    });
    if (!row)
      throw new ApiError(404, 'COMMON404', '분석 기록을 찾을 수 없습니다.');
    const { material, ...fields } = row;
    return {
      isSuccess: true,
      code: 'HISTORY200',
      message: '분석 기록 조회에 성공했습니다.',
      result: {
        ...fields,
        ...materialFields({ ...fields, material }),
        phoneResult: row.phoneResult
          ? {
              provider: row.phoneResult.provider,
              riskLevel: row.phoneResult.riskLevel,
              reportCount: row.phoneResult.reportCount,
              policyVersion: row.phoneResult.policyVersion,
              analyzedAt: row.phoneResult.analyzedAt,
              phoneNumber: maskPhone(row.phoneResult.phoneNumber),
              spamType: redactPhoneText(row.phoneResult.spamType),
              reasons: Array.isArray(row.phoneResult.reasons)
                ? row.phoneResult.reasons.flatMap(
                    (reason) => redactPhoneText(reason) ?? [],
                  )
                : [],
            }
          : null,
        modelResults: row.modelResults.map(({ recheck, ...model }) =>
          effectiveModel(
            model.kind === 'GENERATION' ? 'generation' : 'manipulation',
            model,
            recheck,
          ),
        ),
      },
    };
  }
}

@ApiTags('History')
@ApiBearerAuth()
@Controller('history')
@UseGuards(AuthSessionGuard)
@UseFilters(ApiErrorFilter)
export class HistoryDeleteController {
  constructor(private readonly prisma: PrismaService) {}

  @Delete(':analysisId')
  @ApiOperation({ summary: '본인 검사 기록 개별 영구 삭제' })
  async deleteOne(
    @Req() request: AuthRequest,
    @Param('analysisId', new ParseUUIDPipe()) id: string,
  ) {
    const { count } = await this.prisma.analysis.deleteMany({
      where: { id, userId: request.user.id },
    });
    if (!count)
      throw new ApiError(
        404,
        'COMMON404',
        '검사 기록이 없거나 조회할 수 없습니다.',
      );
    return {
      isSuccess: true,
      code: 'ANALYSIS200',
      message: '검사 기록 삭제에 성공했습니다.',
      result: { deletedCount: count },
    };
  }

  @Delete()
  @ApiOperation({ summary: '본인 검사 기록 전체 영구 삭제' })
  async deleteAll(@Req() request: AuthRequest) {
    const { count } = await this.prisma.analysis.deleteMany({
      where: { userId: request.user.id },
    });
    return {
      isSuccess: true,
      code: 'ANALYSIS200',
      message: '검사 기록 전체 삭제에 성공했습니다.',
      result: { deletedCount: count },
    };
  }
}
