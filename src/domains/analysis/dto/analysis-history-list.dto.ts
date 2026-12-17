import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AnalysisStatus, AnalysisType } from '@prisma/client';

export class AnalysisHistoryQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 2147483647 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  page = 1;

  @ApiPropertyOptional({
    default: 20,
    minimum: 1,
    maximum: 100,
    description: '페이지 크기이며 요금제별 기록 개수 제한이 아닙니다.',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
}

export class AnalysisHistoryItemDto {
  @ApiPropertyOptional({ description: '본인 인증이 필요한 WebP 이미지 경로' })
  imagePath?: string;
  @ApiPropertyOptional({ description: '본인 인증이 필요한 WebP 썸네일 경로' })
  thumbnailPath?: string;

  @ApiProperty({ format: 'uuid' }) analysisId!: string;
  @ApiProperty({ enum: AnalysisType }) type!: AnalysisType;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'IMAGE는 COMPLETED인 저장 요약본을 사용합니다. TEXT는 최대 200자 미리보기, PHONE은 마스킹된 번호를 제공합니다.',
  })
  targetSummary!: string | null;
  @ApiProperty({ enum: AnalysisStatus }) status!: AnalysisStatus;
  @ApiProperty({ type: String, nullable: true }) aiRiskLevel!: string | null;
  @ApiPropertyOptional({ type: String })
  imageOverallDecision?: string;
  @ApiPropertyOptional({
    enum: ['normal', 'phishing', 'defer'],
    description: '완료된 TEXT 검사의 저장된 분류 판정',
  })
  textDecision?: 'normal' | 'phishing' | 'defer';

  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class AnalysisHistoryListDto {
  @ApiProperty({ type: [AnalysisHistoryItemDto] })
  items!: AnalysisHistoryItemDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
  @ApiProperty() hasNext!: boolean;
}

export class AnalysisHistoryListResponseDto {
  @ApiProperty({ example: true }) isSuccess!: boolean;
  @ApiProperty({ example: 'ANALYSIS200' }) code!: string;
  @ApiProperty({ example: '검사 기록 목록 조회에 성공했습니다.' })
  message!: string;
  @ApiProperty({ type: AnalysisHistoryListDto })
  result!: AnalysisHistoryListDto;
}
