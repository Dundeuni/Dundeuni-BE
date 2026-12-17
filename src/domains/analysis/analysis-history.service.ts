import { materialFields, previewOf } from './history-material';
import { ImageHistorySummaryService } from './image-history-summary.service';
import { effectiveModel } from './image-recheck';
import { summaryInput } from './image-summary-content';
import { PhoneHistoryService } from './phone-history.service';
import { Injectable } from '@nestjs/common';
import { ApiError } from '../../common/http/api-error';
import {
  AnalysisHistoryRepository,
  StoredHistory,
} from './analysis-history.repository';
import {
  AnalysisHistoryQueryDto,
  AnalysisHistoryListDto,
} from './dto/analysis-history-list.dto';
import { AnalysisHistoryDetailDto } from './dto/analysis-history-detail.dto';

function storedTextDecision(
  value: unknown,
): 'normal' | 'phishing' | 'defer' | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const decision = (value as Record<string, unknown>).decision;
  return decision === 'normal' || decision === 'phishing' || decision === 'defer'
    ? decision
    : null;
}

/** The list and detail share the same stored, recheck-aware image decision. */
function imageHistoryDecision(
  row: Pick<StoredHistory, 'type' | 'status' | 'modelResults'>,
) {
  if (
    row.type !== 'IMAGE' ||
    row.status !== 'COMPLETED' ||
    !row.modelResults?.length
  )
    return {};
  return {
    imageOverallDecision: summaryInput(row.modelResults).overallResult.decision,
  };
}

@Injectable()
export class AnalysisHistoryService {
  constructor(
    private readonly repository: AnalysisHistoryRepository,
    private readonly imageSummaries: ImageHistorySummaryService,
    private readonly phoneHistory: PhoneHistoryService,
  ) {}

  async list(userId: string, query: AnalysisHistoryQueryDto) {
    const { page, limit } = query;
    const skip = (page - 1) * limit;
    if (!Number.isSafeInteger(skip) || skip > 2147483647)
      throw new ApiError(400, 'COMMON400', '페이지 범위가 너무 큽니다.');
    const [rows, total] = await this.repository.list(
      userId,
      skip,
      limit,
      new Date(),
    );
    const result: AnalysisHistoryListDto = {
      items: rows.map((row) => {
        const phone =
          row.type === 'PHONE'
            ? this.phoneHistory.project(row.phoneResult)
            : null;
        const textDecision =
          row.type === 'TEXT' && row.status === 'COMPLETED'
            ? storedTextDecision(row.textResult)
            : null;
        return {
          analysisId: row.id,
          ...materialFields(row),
          type: row.type,
          targetSummary: this.imageSummaries.supports(row.type)
            ? this.imageSummaries.project(row).summary
            : row.type === 'TEXT'
              ? row.textPreview == null
                ? null
                : previewOf(row.textPreview)
              : (phone?.maskedPhoneNumber ?? null),
          status: row.status,
          ...imageHistoryDecision(row),
          ...(textDecision === null ? {} : { textDecision }),
          aiRiskLevel:
            row.type === 'PHONE' ? (phone?.riskLevel ?? null) : row.aiRiskLevel,
          createdAt: row.createdAt.toISOString(),
        };
      }),
      page,
      limit,
      total,
      hasNext: skip + rows.length < total,
    };
    return this.success('검사 기록 목록 조회에 성공했습니다.', result);
  }

  async findOne(userId: string, analysisId: string) {
    const row = await this.repository.findOwnedActive(
      analysisId,
      userId,
      new Date(),
    );
    if (!row) throw this.notFound();
    return this.success(
      '검사 기록 상세 조회에 성공했습니다.',
      this.projectDetail(row),
    );
  }

  async deleteOne(userId: string, analysisId: string) {
    const { count } = await this.repository.deleteOwned(analysisId, userId);
    if (!count) throw this.notFound();
    return this.success('검사 기록 삭제에 성공했습니다.', {
      deletedCount: count,
    });
  }

  async deleteAll(userId: string) {
    const { count } = await this.repository.deleteAllOwned(userId);
    return this.success('검사 기록 전체 삭제에 성공했습니다.', {
      deletedCount: count,
    });
  }

  private projectDetail(row: StoredHistory): AnalysisHistoryDetailDto {
    const phone =
      row.type === 'PHONE' ? this.phoneHistory.project(row.phoneResult) : null;
    return {
      analysisId: row.id,
      ...materialFields(row),
      type: row.type,
      status: row.status,
      ...imageHistoryDecision(row),
      aiGenerationScore: row.type === 'PHONE' ? null : row.aiGenerationScore,
      aiRiskLevel:
        row.type === 'PHONE' ? (phone?.riskLevel ?? null) : row.aiRiskLevel,
      reasons: phone
        ? phone.reasons.map((description) => ({ description }))
        : row.reasons === null
          ? null
          : Array.isArray(row.reasons)
            ? row.reasons.flatMap((reason) =>
                reason &&
                typeof reason === 'object' &&
                !Array.isArray(reason) &&
                typeof reason.description === 'string'
                  ? [{ description: reason.description }]
                  : [],
              )
            : [],
      createdAt: row.createdAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
      expiresAt: row.expiresAt.toISOString(),
      detail: this.imageSummaries.supports(row.type)
        ? {
            ...this.imageSummaries.project(row),
            imageResultStatus: row.imageResultStatus,
            modelResults: row.modelResults.map(({ recheck, ...model }) =>
              effectiveModel(
                model.kind === 'GENERATION' ? 'generation' : 'manipulation',
                model,
                recheck,
              ),
            ),
          }
        : row.type === 'TEXT'
          ? this.textDetail(row)
          : phone,
    };
  }

  /** Only the stored, allowlisted risk fields are returned; never replay arbitrary AI JSON. */
  private textDetail(row: StoredHistory) {
    const value = row.textResult;
    const data =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    const decision = storedTextDecision(data);
    const riskScore =
      typeof data.riskScore === 'number' &&
      Number.isFinite(data.riskScore) &&
      data.riskScore >= 0 &&
      data.riskScore <= 1
        ? data.riskScore
        : null;
    return {
      textPreview: row.textPreview == null ? null : previewOf(row.textPreview),
      decision,
      riskScore,
      scoreMeaning:
        data.scoreMeaning === 'UNCALIBRATED_CLASSIFIER_SCORE'
          ? 'UNCALIBRATED_CLASSIFIER_SCORE'
          : null,
      modelVersion:
        typeof data.modelVersion === 'string' ? data.modelVersion : null,
      policyVersion:
        typeof data.policyVersion === 'string' ? data.policyVersion : null,
      needsReview:
        data.quality &&
        typeof data.quality === 'object' &&
        !Array.isArray(data.quality) &&
        typeof (data.quality as Record<string, unknown>).needsReview ===
          'boolean'
          ? (data.quality as Record<string, boolean>).needsReview
          : null,
    };
  }

  private success<T>(message: string, result: T) {
    return { isSuccess: true, code: 'ANALYSIS200', message, result };
  }
  private notFound() {
    return new ApiError(
      404,
      'COMMON404',
      '검사 기록이 없거나 조회할 수 없습니다.',
    );
  }
}
