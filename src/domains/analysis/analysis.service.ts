import {
  imageMaterial,
  maskHistoryText,
  previewOf,
  materialFields,
} from './history-material';
import { bindAnalysis, traceAnalysis, traceFailure } from './analysis-trace';
import { effectiveModel } from './image-recheck';
import { publicSummary } from './image-summary-content';
import { AnalysisSummaryRepository } from './analysis-summary.repository';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Analysis, AnalysisModelResult } from '@prisma/client';
import { AnalysisResultResponseDto } from './analysis-result.dto';
import { ImageModelPublicResultDto } from './image-analysis-v1.dto';
import { calculateOverallResult } from './image-analysis-policy';
import {
  normalizeReasons,
  normalizeTexts,
  resultGuides,
} from './analysis-result.normalizer';
import { analysisExpiresAt } from './analysis-retention.policy';
import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import sharp = require('sharp');
import { ApiError } from '../../common/http/api-error';
import { AnalysisRepository } from './analysis.repository';
import { PhotoSelectionMetadata } from './photo-selection.dto';
import { AnalysisUsageService } from './analysis-usage.service';
import { ImageAnalysisService } from './image-analysis.service';
import { extractPhoneNumbers } from './phone-number-extraction.service';
import { normalizeTextInput } from './text-analysis.input';
import { TextAiWorkflowService } from './text-ai-workflow.service';

const IMAGE_DETAIL_LABELS = {
  GENERATION_OR_MANIPULATION_SUSPECTED: '위험',
  INCONCLUSIVE: '주의',
  NO_CLEAR_SIGNAL: '안전',
} as const;

@Injectable()
export class AnalysisService {
  private readonly logger = new Logger(AnalysisService.name);
  constructor(
    private readonly repository: AnalysisRepository,
    private readonly imageAnalysis: ImageAnalysisService,
    private readonly usage: AnalysisUsageService,
    private readonly config: ConfigService,
    @Optional() private readonly summaries?: AnalysisSummaryRepository,
    @Optional() private readonly textAi?: TextAiWorkflowService,
  ) {}

  async createText(
    userId: string,
    input: unknown,
    key?: string,
    retain = false,
  ) {
    const text = normalizeTextInput(input);
    if (this.config.get<string>('TEXT_AI_PROVIDER') === 'http') {
      if (!this.textAi)
        throw new ApiError(
          503,
          'ANALYSIS503',
          'TEXT AI Provider가 연결되지 않았습니다.',
        );
      return this.textAi.create(userId, text, key, retain);
    }
    if (key !== undefined)
      throw new ApiError(
        400,
        'COMMON400',
        'TEXT AI 비활성 모드에서는 Idempotency-Key를 지원하지 않습니다.',
      );
    const requestHash = createHash('sha256')
      .update('TEXT\0')
      .update(text)
      .digest('hex');
    const textPreview = retain ? previewOf(maskHistoryText(text)) : '';
    try {
      const analysis = await this.repository.createText(
        userId,
        requestHash,
        textPreview,
      );
      return {
        isSuccess: true,
        code: 'ANALYSIS202',
        message: '분석 요청 생성에 성공했습니다.',
        result: {
          analysisId: analysis.id,
          type: analysis.type,
          status: analysis.status,
          textPreview: analysis.textPreview,
          extractedPhoneNumbers: extractPhoneNumbers(text, 'TEXT'),
          createdAt: analysis.createdAt.toISOString(),
          updatedAt: analysis.updatedAt.toISOString(),
          expiresAt: analysis.expiresAt.toISOString(),
        },
      };
    } catch {
      throw new ApiError(500, 'COMMON500', '분석 요청 저장에 실패했습니다.');
    }
  }

  async create(
    userId: string,
    file: Express.Multer.File | undefined,
    idempotencyKey?: string,
    photoSelection?: PhotoSelectionMetadata,
    startedAt = Date.now(),
    retain = false,
  ) {
    const recheck = this.config.get('DUNDEUNI_RECHECK') === '1';
    try {
      if (
        idempotencyKey !== undefined &&
        !/^[\x21-\x7e]{1,128}$/.test(idempotencyKey)
      )
        throw new ApiError(
          400,
          'COMMON400',
          'Idempotency-Key는 1~128자의 공백 없는 ASCII 문자열이어야 합니다.',
        );
      if (!file)
        throw new ApiError(400, 'COMMON400', '이미지 파일이 필요합니다.');
      await this.validateImage(file);
      const hash = createHash('sha256')
        .update('IMAGE\0')
        .update(file.mimetype)
        .update('\0')
        .update(file.buffer)
        .digest('hex');
      const expiresAt = analysisExpiresAt(
        this.positiveConfig('ANALYSIS_RETENTION_SECONDS'),
      );
      const claim =
        idempotencyKey === undefined
          ? {
              analysis: await this.repository.create(
                userId,
                hash,
                expiresAt,
                photoSelection,
              ),
              claimed: true,
            }
          : await this.repository.claim(
              userId,
              hash,
              expiresAt,
              idempotencyKey,
            );
      let analysis = claim.analysis;
      bindAnalysis(analysis.id);
      traceAnalysis(claim.claimed ? 'IMAGE_CREATED' : 'IMAGE_REPLAY');
      if (!claim.claimed) {
        if (analysis.requestHash !== hash)
          throw new ApiError(
            409,
            'COMMON409',
            '같은 멱등성 키로 다른 요청을 보낼 수 없습니다.',
          );
        if (analysis.expiresAt.getTime() <= Date.now())
          throw new ApiError(
            409,
            'COMMON409',
            '만료된 분석 요청입니다. 새 멱등성 키를 사용해 주세요.',
          );
        const timeoutMs = Number(
          this.config.get<string>('AI_REQUEST_TIMEOUT_MS') ?? 30000,
        );
        if (
          !Number.isSafeInteger(timeoutMs) ||
          timeoutMs <= 0 ||
          timeoutMs > 2147483647
        )
          throw new ApiError(
            500,
            'COMMON500',
            'AI 제한 시간 설정이 올바르지 않습니다.',
          );
        // Includes a minute for DB/usage work in addition to the bounded AI request.
        const cutoff = new Date(Date.now() - timeoutMs - 60000);
        if (
          ['QUEUED', 'ANALYZING'].includes(analysis.status) &&
          analysis.createdAt <= cutoff
        )
          analysis = await this.repository.terminateStale(analysis.id, cutoff);
        if (analysis.status === 'COMPLETED') return this.response(analysis);
        if (analysis.status === 'FAILED') {
          const statuses: Record<string, number> = {
            COMMON400: 400,
            COMMON413: 413,
            COMMON415: 415,
            USAGE429: 429,
            ANALYSIS503: 503,
            COMMON500: 500,
          };
          const code =
            analysis.errorCode && statuses[analysis.errorCode]
              ? analysis.errorCode
              : 'COMMON500';
          throw new ApiError(
            statuses[code],
            code,
            '이전 분석 요청이 실패했습니다. 새 분석에는 새 멱등성 키를 사용해 주세요.',
          );
        }
        throw new ApiError(
          409,
          'COMMON409',
          '분석 처리 중입니다. 잠시 후 같은 키로 다시 요청해 주세요.',
        );
      }
      let reserved = false;
      let modelFailureSaved = false;
      try {
        await this.usage.reserveAiUsage(userId, analysis.id);
        reserved = true;
        await this.repository.analyzing(analysis.id);
        const timeoutMs = Number(
          this.config.get<string>('AI_REQUEST_TIMEOUT_MS') ?? 30000,
        );
        if (
          !Number.isSafeInteger(timeoutMs) ||
          timeoutMs <= 0 ||
          timeoutMs > 2147483647
        )
          throw new ApiError(
            500,
            'COMMON500',
            'AI 제한 시간 설정이 올바르지 않습니다.',
          );
        const elementId = photoSelection?.elementId ?? randomUUID();
        const requestId = randomUUID();
        bindAnalysis(analysis.id, requestId, elementId);
        const deadlineAt = new Date(
          recheck
            ? startedAt + Math.min(105000, timeoutMs)
            : Date.now() + timeoutMs,
        ).toISOString();
        traceAnalysis('IMAGE_AI_BUDGET', {
          deadlineAt,
          remainingBudgetMs: Math.max(0, Date.parse(deadlineAt) - Date.now()),
          recheckRequested: recheck,
        });
        const result = await this.imageAnalysis.analyze(file, {
          file,
          analysisId: analysis.id,
          elementId,
          requestId,
          sourceType:
            photoSelection?.selectionType === 'PHOTO_REGION'
              ? 'SCREEN_CROP'
              : 'IMAGE',
          recheck,
          models: 'ALL',
          deadlineAt,
        });
        if ('format' in result) {
          traceAnalysis('IMAGE_VALIDATED', {
            generationReview: result.reviews?.generation?.validation,
            manipulationReview: result.reviews?.manipulation?.validation,
          });
          analysis = await this.repository.completeV1(
            analysis.id,
            result.models,
            result.completedAt,
            result.reviews,
            ...(retain && result.models.status !== 'FAILED'
              ? [await imageMaterial(file.buffer)]
              : []),
          );
          traceAnalysis('IMAGE_DB_SAVED', { state: analysis.status });
          await this.summaries?.enqueueSafely(analysis.id);
          if (result.models.status === 'FAILED') {
            modelFailureSaved = true;
            throw new ApiError(
              503,
              'ANALYSIS503',
              '이미지 분석을 수행할 수 없습니다.',
            );
          }
        } else {
          analysis = await this.repository.complete(
            analysis.id,
            result,
            ...(retain ? [await imageMaterial(file.buffer)] : []),
          );
        }
        return this.response(analysis);
      } catch (error) {
        traceFailure('IMAGE_PROCESS_FAILED', error);
        const apiError =
          error instanceof ApiError
            ? error
            : new ApiError(500, 'COMMON500', '분석 요청 처리에 실패했습니다.');
        const body = apiError.getResponse() as { code: string };
        try {
          if (!modelFailureSaved)
            await this.repository.fail(analysis.id, body.code);
        } catch (dbError) {
          traceFailure('IMAGE_DB_FAILURE_NOT_SAVED', dbError);
          this.logger.error('Failed to persist analysis failure state');
        }
        if (reserved) {
          try {
            await this.usage.releaseAiUsage(userId, analysis.id);
          } catch {
            this.logger.error('Failed to release analysis usage reservation');
          }
        }
        throw apiError;
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
      traceFailure('IMAGE_CLAIM_FAILED', error);
      throw new ApiError(
        500,
        'COMMON500',
        '분석 요청 저장 또는 처리에 실패했습니다.',
      );
    } finally {
      // 메모리 업로드만 사용한다. 응답/실패 경로 모두 원본 버퍼를 정리한다.
      if (Buffer.isBuffer(file?.buffer)) file.buffer.fill(0);
    }
  }

  async findOne(
    userId: string,
    id: string,
  ): Promise<AnalysisResultResponseDto> {
    bindAnalysis(id);
    const row = await this.repository
      .findWithModelResults(id)
      .catch((error: unknown) => {
        traceFailure('DETAIL_DB_FAILED', error);
        throw error;
      });
    if (!row || row.userId !== userId || row.expiresAt <= new Date())
      throw new ApiError(404, 'COMMON404', '분석 기록을 찾을 수 없습니다.');
    traceAnalysis('DETAIL_FOUND', { state: row.status });
    const generation = this.publicModel(
      row.modelResults.find((model) => model.kind === 'GENERATION'),
    );
    const manipulation = this.publicModel(
      row.modelResults.find((model) => model.kind === 'MANIPULATION'),
    );
    const overallResult = calculateOverallResult(generation, manipulation);
    return {
      isSuccess: true,
      code: 'ANALYSIS200',
      message: '분석 결과 조회에 성공했습니다.',
      result: {
        ...this.response(row).result,
        ...materialFields(row),
        textResult: row.textResult ?? null,
        textPreview: row.textPreview ?? null,
        photoSelection: row.photoSelection ?? null,
        models:
          row.imageResultStatus === null
            ? null
            : {
                status: row.imageResultStatus,
                generation,
                manipulation,
              },
        overallResult:
          row.type === 'IMAGE' &&
          row.status === 'COMPLETED' &&
          (row.imageResultStatus === 'COMPLETED' ||
            row.imageResultStatus === 'PARTIAL_FAILED') &&
          (generation?.status === 'SUCCEEDED' ||
            manipulation?.status === 'SUCCEEDED')
            ? {
                ...overallResult,
                decisionLabel: IMAGE_DETAIL_LABELS[overallResult.decision],
              }
            : overallResult,
        guides: resultGuides(overallResult, generation, manipulation),
        ...publicSummary(row),
      },
    };
  }
  private publicModel(
    row: AnalysisModelResult | undefined,
  ): ImageModelPublicResultDto | null {
    if (!row) return null;
    const kind = row.kind === 'GENERATION' ? 'generation' : 'manipulation';
    const model = effectiveModel(kind, row, row.recheck);
    traceAnalysis('IMAGE_DETAIL_SCORE', {
      kind,
      primaryDecision: row.decision,
      primaryDisplayScore: row.displayScore,
      finalDecision: model.status === 'FAILED' ? null : model.decision,
      finalDisplayScore: model.status === 'FAILED' ? null : model.displayScore,
    });
    return {
      modelName: model.modelName,
      modelVersion: model.modelVersion,
      policyVersion: model.policyVersion,
      status: model.status,
      decision: model.status === 'FAILED' ? null : model.decision,
      displayScore: model.status === 'FAILED' ? null : model.displayScore,
      reasons: model.status === 'FAILED' ? [] : normalizeReasons(model.reasons),
      limitations: normalizeTexts(model.limitations),
      errorCode: model.errorCode,
      retryable: model.retryable,
    };
  }

  async createCapture(
    userId: string,
    file: Express.Multer.File,
    key?: string,
    retain = false,
  ) {
    try {
      if (file.buffer.length > 10 * 1024 * 1024)
        throw new ApiError(
          413,
          'COMMON413',
          'OCR 이미지는 10MiB 이하여야 합니다.',
        );
      await this.validateImage(file, true);
      if (
        this.config.get<string>('TEXT_AI_PROVIDER') !== 'http' ||
        !this.textAi
      )
        throw new ApiError(
          503,
          'ANALYSIS503',
          'OCR 분석 Provider가 연결되지 않았습니다.',
        );
      return await this.textAi.createCapture(userId, file, key, retain);
    } finally {
      file.buffer.fill(0);
    }
  }

  private async validateImage(file: Express.Multer.File, ocr = false) {
    if (file.size === 0)
      throw new ApiError(400, 'COMMON400', '이미지 파일이 필요합니다.');
    const maxSize = this.positiveConfig('ANALYSIS_MAX_FILE_BYTES');
    if (file.size > maxSize)
      throw new ApiError(413, 'COMMON413', '이미지 크기 제한을 초과했습니다.');
    const extension = extname(file.originalname).toLowerCase();
    const jpeg =
      file.mimetype === 'image/jpeg' &&
      ['.jpg', '.jpeg'].includes(extension) &&
      file.buffer.length >= 4 &&
      file.buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    const png =
      file.mimetype === 'image/png' &&
      extension === '.png' &&
      file.buffer.length >= 8 &&
      file.buffer
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (!jpeg && !png)
      throw new ApiError(
        415,
        'COMMON415',
        'JPEG 또는 PNG 이미지와 일치하는 MIME/확장자/시그니처가 필요합니다.',
      );
    try {
      // metadata() alone accepts truncated files; decode all pixels before side effects.
      const image = sharp(file.buffer, { failOn: 'warning' });
      if (ocr) {
        const { width, height, pages } = await image.metadata();
        if (
          !width ||
          !height ||
          width < 32 ||
          height < 32 ||
          width > 8192 ||
          height > 8192 ||
          width * height > 16_000_000 ||
          (pages ?? 1) !== 1
        )
          throw new ApiError(
            400,
            'COMMON400',
            '단일 프레임 32~8192px, 1600만 픽셀 이하 이미지를 선택해 주세요.',
          );
      }
      await image.stats();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(
        400,
        'COMMON400',
        '손상되었거나 읽을 수 없는 이미지 파일입니다.',
      );
    }
  }

  private positiveConfig(name: string): number {
    const value = Number(this.config.get<string>(name));
    if (!Number.isSafeInteger(value) || value <= 0)
      throw new ApiError(500, 'COMMON500', '분석 정책 설정이 필요합니다.');
    return value;
  }
  private response(analysis: Analysis) {
    return {
      isSuccess: true,
      code: 'ANALYSIS202',
      message: '분석 요청 생성에 성공했습니다.',
      result: {
        analysisId: analysis.id,
        type: analysis.type,
        status: analysis.status,
        aiGenerationScore: analysis.aiGenerationScore,
        aiRiskLevel: analysis.aiRiskLevel,
        reasons:
          analysis.reasons === null ? null : normalizeReasons(analysis.reasons),
        modelVersion: analysis.modelVersion,
        errorCode: analysis.errorCode,
        createdAt: analysis.createdAt.toISOString(),
        completedAt: analysis.completedAt?.toISOString() ?? null,
        expiresAt: analysis.expiresAt.toISOString(),
      },
    };
  }
}
