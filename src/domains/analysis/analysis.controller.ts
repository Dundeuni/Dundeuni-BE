import {
  Body,
  Controller,
  HttpCode,
  Post,
  UploadedFile,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import { UploadedImageCleanupInterceptor } from './uploaded-image-cleanup.interceptor';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiExtraModels,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { UseGuards, Req } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import {
  AccessTokenGuard,
  AuthenticatedRequest,
} from '../../common/auth/access-token.guard';
import { ApiErrorFilter } from '../../common/http/api-error';
import { CreateAnalysisDto } from './analysis.dto';
import { ImageModelsPublicResultDto } from './image-analysis-v1.dto';
import { AnalysisService } from './analysis.service';

function errorSchema(code: string) {
  return {
    type: 'object',
    properties: {
      isSuccess: { type: 'boolean', example: false },
      code: { type: 'string', example: code },
      message: { type: 'string' },
      result: { type: 'object', nullable: true, example: null },
    },
  };
}

@ApiExtraModels(ImageModelsPublicResultDto)
@ApiTags('Analysis')
@ApiBearerAuth()
@Controller('analysis')
@UseGuards(AccessTokenGuard)
@UseFilters(ApiErrorFilter)
export class AnalysisController {
  constructor(private readonly service: AnalysisService) {}

  @Post()
  @HttpCode(202)
  @UseInterceptors(UploadedImageCleanupInterceptor, FileInterceptor('file'))
  @ApiOperation({
    summary: '이미지 분석 요청 생성',
    description:
      '요청 유형 SCREEN/IMAGE/TEXT 중 IMAGE만 지원합니다. 점수는 AI 생성·변조 가능성이며 사기 확률이 아닙니다. 실제 Provider 미연동 시 503.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['type', 'file'],
      properties: {
        type: {
          type: 'string',
          enum: ['IMAGE'],
          description: '현재 IMAGE만 허용. SCREEN/TEXT 미구현으로 400 반환.',
        },
        file: {
          type: 'string',
          format: 'binary',
          description: 'JPEG/PNG. ANALYSIS_MAX_FILE_BYTES 크기 제한 적용.',
        },
      },
    },
  })
  @ApiResponse({
    status: 202,
    description: '분석 요청 생성',
    schema: {
      type: 'object',
      properties: {
        isSuccess: { type: 'boolean', example: true },
        code: { type: 'string', example: 'ANALYSIS202' },
        message: { type: 'string', example: '분석 요청 생성에 성공했습니다.' },
        result: {
          type: 'object',
          properties: {
            analysisId: { type: 'string', format: 'uuid' },
            type: { type: 'string', enum: ['IMAGE'] },
            status: {
              type: 'string',
              enum: ['QUEUED', 'ANALYZING', 'COMPLETED', 'FAILED'],
            },
            aiGenerationScore: {
              type: 'number',
              minimum: 0,
              maximum: 100,
              nullable: true,
            },
            aiRiskLevel: {
              type: 'string',
              nullable: true,
              description: 'Provider 계약 미확정. CAUTION 등, 확정 판정 아님.',
            },
            reasons: {
              type: 'array',
              nullable: true,
              items: {
                type: 'object',
                properties: { description: { type: 'string' } },
              },
            },
            modelVersion: { type: 'string', nullable: true },
            errorCode: { type: 'string', nullable: true },
            createdAt: { type: 'string', format: 'date-time' },
            completedAt: {
              type: 'string',
              format: 'date-time',
              nullable: true,
            },
            expiresAt: {
              type: 'string',
              format: 'date-time',
              description:
                'ANALYSIS_RETENTION_SECONDS에 따른 신규 IMAGE 만료 시각. 최대 30일이며 더 짧은 설정은 유지합니다.',
            },
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    schema: errorSchema('COMMON400'),
    description:
      'COMMON400: type/file 누락, 빈 파일, 손상 이미지, SCREEN/TEXT 또는 잘못된 요청',
  })
  @ApiResponse({ status: 401, description: 'AUTH401: 인증 실패' })
  @ApiResponse({
    status: 413,
    description: 'COMMON413: 이미지 크기 초과',
    schema: errorSchema('COMMON413'),
  })
  @ApiResponse({
    status: 415,
    description: 'COMMON415: MIME/확장자/시그니처 불일치',
    schema: errorSchema('COMMON415'),
  })
  @ApiResponse({
    status: 429,
    description: 'USAGE429: 이용량 초과 (Usage 연동 예정)',
  })
  @ApiResponse({
    status: 503,
    description: 'ANALYSIS503: Provider 미연동/장애',
  })
  @ApiResponse({ status: 500, description: 'COMMON500: DB/내부 오류' })
  create(
    @Req() request: AuthenticatedRequest,
    @Body() _body: CreateAnalysisDto,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return this.service.create(request.user.id, file);
  }
}
