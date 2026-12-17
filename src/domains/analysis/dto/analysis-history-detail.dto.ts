import { PhoneHistoryDetailDto } from './phone-history-detail.dto';
import { ImageHistorySummaryDto } from './image-history-summary.dto';
import {
  ApiPropertyOptional,
  ApiProperty,
  getSchemaPath,
} from '@nestjs/swagger';
import { AnalysisStatus, AnalysisType } from '@prisma/client';

export class AnalysisHistoryReasonDto {
  @ApiProperty() description!: string;
}

export class AnalysisHistoryDetailDto {
  @ApiPropertyOptional({ description: '본인 인증이 필요한 WebP 이미지 경로' })
  imagePath?: string;
  @ApiPropertyOptional({ description: '본인 인증이 필요한 WebP 썸네일 경로' })
  thumbnailPath?: string;
  @ApiPropertyOptional({
    description: '보관 동의한 직접 입력 또는 OCR 마스킹 본문',
  })
  maskedText?: string;

  @ApiProperty({ format: 'uuid' }) analysisId!: string;
  @ApiProperty({ enum: AnalysisType }) type!: AnalysisType;
  @ApiProperty({ enum: AnalysisStatus }) status!: AnalysisStatus;
  @ApiPropertyOptional({ type: String })
  imageOverallDecision?: string;
  @ApiProperty({ type: Number, nullable: true }) aiGenerationScore!:
    number | null;
  @ApiProperty({ type: String, nullable: true }) aiRiskLevel!: string | null;
  @ApiProperty({ type: [AnalysisHistoryReasonDto], nullable: true }) reasons!:
    AnalysisHistoryReasonDto[] | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  completedAt!: string | null;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    oneOf: [
      { $ref: getSchemaPath(ImageHistorySummaryDto) },
      { $ref: getSchemaPath(PhoneHistoryDetailDto) },
      {
        type: 'object',
        required: ['textPreview', 'decision', 'riskScore'],
        properties: {
          textPreview: { type: 'string', nullable: true, maxLength: 200 },
          decision: {
            type: 'string',
            nullable: true,
            enum: ['normal', 'phishing', 'defer'],
          },
          riskScore: { type: 'number', nullable: true, minimum: 0, maximum: 1 },
        },
      },
    ],
    nullable: true,
    description:
      'IMAGE는 저장된 Gemini 요약과 모델별 상세 결과를 반환합니다. TEXT는 위험 판정, PHONE은 마스킹된 번호와 저장된 결과를 제공합니다.',
  })
  detail!:
    | PhoneHistoryDetailDto
    | ImageHistorySummaryDto
    | Record<string, unknown>
    | null;
}

export class AnalysisHistoryDetailResponseDto {
  @ApiProperty({ example: true }) isSuccess!: boolean;
  @ApiProperty({ example: 'ANALYSIS200' }) code!: string;
  @ApiProperty({ example: '검사 기록 상세 조회에 성공했습니다.' })
  message!: string;
  @ApiProperty({ type: AnalysisHistoryDetailDto })
  result!: AnalysisHistoryDetailDto;
}

export class AnalysisHistoryDeleteResultDto {
  @ApiProperty({ minimum: 0 }) deletedCount!: number;
}

export class AnalysisHistoryDeleteResponseDto {
  @ApiProperty({ example: true }) isSuccess!: boolean;
  @ApiProperty({ example: 'ANALYSIS200' }) code!: string;
  @ApiProperty({ example: '검사 기록 삭제에 성공했습니다.' }) message!: string;
  @ApiProperty({ type: AnalysisHistoryDeleteResultDto })
  result!: AnalysisHistoryDeleteResultDto;
}

export class AnalysisHistoryErrorResponseDto {
  @ApiProperty({ example: false }) isSuccess!: boolean;
  @ApiProperty({ example: 'COMMON404' }) code!: string;
  @ApiProperty() message!: string;
  @ApiProperty({
    type: 'object',
    additionalProperties: false,
    nullable: true,
    example: null,
  })
  result!: null;
}
