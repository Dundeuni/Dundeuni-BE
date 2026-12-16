import {
  consentVersion,
  imageMaterial,
  maskHistoryText,
  previewOf,
} from './history-material';
import { effectiveModel, Reviews } from './image-recheck';
import { Injectable } from '@nestjs/common';
import {
  Analysis,
  AnalysisType,
  Prisma,
  ImageResultStatus,
  ImageModelKind,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ImageModelsPublicResultDto,
  ImageModelPublicResultDto,
} from './image-analysis-v1.dto';
import { ImageAnalysisResult } from './image-analysis.service';
import { PhotoSelectionMetadata } from './photo-selection.dto';
import { TEXT_RETENTION_MS } from './text-analysis.input';
import { StoredTextRiskResult } from './text-risk.dto';

@Injectable()
export class AnalysisRepository {
  constructor(private readonly prisma: PrismaService) {}
  createText(
    userId: string,
    requestHash: string,
    textPreview: string,
    sourceType?: 'SCREEN_CROP',
  ) {
    const createdAt = new Date();
    return this.prisma.analysis.create({
      data: {
        userId,
        requestHash,
        textPreview,
        ...(sourceType === 'SCREEN_CROP'
          ? { textResult: { sourceType: 'SCREEN_CROP' } }
          : {}),
        type: AnalysisType.TEXT,
        status: 'QUEUED',
        createdAt,
        updatedAt: createdAt,
        expiresAt: new Date(createdAt.getTime() + TEXT_RETENTION_MS),
      },
    });
  }

  /** History foundation: expired/other-user records are indistinguishable from missing. */
  findActiveTextForUser(id: string, userId: string, now = new Date()) {
    return this.prisma.analysis.findFirst({
      where: { id, userId, type: AnalysisType.TEXT, expiresAt: { gt: now } },
      select: {
        id: true,
        type: true,
        status: true,
        textPreview: true,
        textResult: true,
        createdAt: true,
        updatedAt: true,
        expiresAt: true,
      },
    });
  }
  create(
    userId: string,
    requestHash: string,
    expiresAt: Date,
    photoSelection?: PhotoSelectionMetadata,
  ) {
    return this.prisma.analysis.create({
      data: {
        userId,
        requestHash,
        ...(photoSelection
          ? {
              photoSelection:
                photoSelection as unknown as Prisma.InputJsonValue,
            }
          : {}),
        expiresAt,
        type: AnalysisType.IMAGE,
      },
    });
  }
  /** The unique insert is the execution claim; losers never reserve usage or call AI. */
  async claim(
    userId: string,
    requestHash: string,
    expiresAt: Date,
    idempotencyKey: string,
    text?: { textPreview: string; createdAt: Date; sourceType?: 'SCREEN_CROP' },
  ) {
    try {
      const analysis = await this.prisma.analysis.create({
        data: {
          userId,
          requestHash,
          expiresAt,
          idempotencyKey,
          type: text ? AnalysisType.TEXT : AnalysisType.IMAGE,
          ...(text
            ? {
                textPreview: text.textPreview,
                ...(text.sourceType === 'SCREEN_CROP'
                  ? { textResult: { sourceType: 'SCREEN_CROP' } }
                  : {}),
                createdAt: text.createdAt,
                updatedAt: text.createdAt,
              }
            : {}),
        },
      });
      return { analysis, claimed: true };
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== 'P2002'
      )
        throw error;
      const analysis = await this.prisma.analysis.findUnique({
        where: { userId_idempotencyKey: { userId, idempotencyKey } },
      });
      if (!analysis) throw error;
      return { analysis, claimed: false };
    }
  }
  async expireStaleTextClaim(id: string, cutoff: Date) {
    await this.prisma.analysis.updateMany({
      where: {
        id,
        type: AnalysisType.TEXT,
        status: { in: ['QUEUED', 'ANALYZING'] },
        updatedAt: { lte: cutoff },
      },
      data: {
        status: 'FAILED',
        errorCode: 'ANALYSIS503',
        completedAt: new Date(),
      },
    });
    return this.prisma.analysis.findUniqueOrThrow({ where: { id } });
  }

  completeText(id: string, result: StoredTextRiskResult, maskedText?: string) {
    return this.prisma.analysis.update({
      where: { id, type: AnalysisType.TEXT, status: 'ANALYZING' },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        errorCode: null,
        textResult: result as unknown as Prisma.InputJsonValue,
        ...(maskedText !== undefined && {
          textPreview: previewOf(maskedText),
          material: { create: { consentVersion, maskedText } },
        }),
      },
    });
  }

  analyzingText(id: string) {
    return this.prisma.analysis.update({
      where: { id, type: AnalysisType.TEXT, status: 'QUEUED' },
      data: { status: 'ANALYZING' },
    });
  }
  failText(id: string, errorCode: string) {
    return this.prisma.analysis.updateMany({
      where: {
        id,
        type: AnalysisType.TEXT,
        status: { in: ['QUEUED', 'ANALYZING'] },
      },
      data: { status: 'FAILED', errorCode, completedAt: new Date() },
    });
  }
  /** Terminal recovery only: never re-execute AI while a prior process might still run. */
  async terminateStale(id: string, cutoff: Date) {
    await this.prisma.analysis.updateMany({
      where: {
        id,
        status: { in: ['QUEUED', 'ANALYZING'] },
        createdAt: { lte: cutoff },
        errorCode: null,
      },
      data: {
        status: 'FAILED',
        errorCode: 'ANALYSIS503',
        completedAt: new Date(),
      },
    });
    return this.prisma.analysis.findUniqueOrThrow({ where: { id } });
  }
  analyzing(id: string) {
    return this.prisma.analysis.update({
      where: { id, status: 'QUEUED' },
      data: { status: 'ANALYZING' },
    });
  }
  complete(
    id: string,
    result: ImageAnalysisResult,
    material?: Awaited<ReturnType<typeof imageMaterial>>,
  ) {
    return this.prisma.analysis.update({
      where: { id, NOT: { status: 'FAILED' } },
      data: {
        status: 'COMPLETED',
        ...(material && { material: { create: material } }),
        aiGenerationScore: result.aiGenerationScore,
        aiRiskLevel: result.aiRiskLevel,
        modelVersion: result.modelVersion,
        reasons: result.reasons.map((r) => ({
          description: maskHistoryText(r.description),
        })) as Prisma.InputJsonValue,
        completedAt: new Date(),
      },
    });
  }
  /** AI wire 응답이 아닌 명시적으로 정규화한 BE projection만 받는다. */
  async saveModelResults(
    analysisId: string,
    result: ImageModelsPublicResultDto,
  ) {
    const writes = this.modelWrites(analysisId, result);
    await this.prisma.$transaction([
      ...writes,
      this.prisma.analysis.update({
        where: { id: analysisId },
        data: { imageResultStatus: result.status as ImageResultStatus },
      }),
    ]);
  }

  private modelWrites(
    analysisId: string,
    result: ImageModelsPublicResultDto,
    reviews?: Reviews,
  ) {
    const models: [ImageModelKind, ImageModelPublicResultDto | null][] = [
      ['GENERATION', result.generation],
      ['MANIPULATION', result.manipulation],
    ];
    return models.flatMap(([kind, value]) => {
      if (value === null) return []; // 미요청 모델의 기존 결과는 유지한다.
      if (
        !['SUCCEEDED', 'FAILED'].includes(value.status) ||
        (value.displayScore !== null &&
          (!Number.isInteger(value.displayScore) ||
            value.displayScore < 0 ||
            value.displayScore > 100)) ||
        !Array.isArray(value.reasons) ||
        value.reasons.some(
          (reason) => !reason || typeof reason.description !== 'string',
        ) ||
        !Array.isArray(value.limitations) ||
        value.limitations.some((text) => typeof text !== 'string') ||
        (value.status === 'FAILED' &&
          (!value.errorCode ||
            value.decision !== null ||
            value.displayScore !== null)) ||
        (value.status === 'SUCCEEDED' && value.decision === null) ||
        (value.status === 'SUCCEEDED' && value.errorCode !== null)
      ) {
        throw new Error('Invalid normalized model result');
      }
      // 화이트리스트: rawScore, 이미지/crop, localization, error 원문은 영구 저장하지 않는다.
      const data = {
        recheck:
          reviews?.[kind === 'GENERATION' ? 'generation' : 'manipulation'] ??
          Prisma.DbNull,
        status: value.status,
        displayScore: value.displayScore,
        decision: value.decision,
        reasons: value.reasons.map((reason) => ({
          description: maskHistoryText(reason.description),
        })) as Prisma.InputJsonValue,
        limitations: value.limitations.map(maskHistoryText),
        modelName: value.modelName,
        modelVersion: value.modelVersion,
        policyVersion: value.policyVersion,
        errorCode: value.errorCode,
        retryable: value.retryable,
      };
      return [
        this.prisma.analysisModelResult.upsert({
          where: { analysisId_kind: { analysisId, kind } },
          create: { analysisId, kind, ...data },
          update: data,
        }),
      ];
    });
  }

  async completeV1(
    id: string,
    result: ImageModelsPublicResultDto,
    completedAt: Date,
    reviews?: Reviews,
    material?: Awaited<ReturnType<typeof imageMaterial>>,
  ): Promise<Analysis> {
    const generation =
      result.generation?.status === 'SUCCEEDED'
        ? effectiveModel('generation', result.generation, reviews?.generation)
        : null;
    const writes = this.modelWrites(id, result, reviews);
    const saved = await this.prisma.$transaction([
      ...writes,
      this.prisma.analysis.update({
        where: { id, NOT: { status: 'FAILED' } },
        data: {
          status: result.status === 'FAILED' ? 'FAILED' : 'COMPLETED',
          imageResultStatus: result.status,
          ...(material && { material: { create: material } }),
          errorCode: result.status === 'FAILED' ? 'ANALYSIS503' : null,
          completedAt,
          // 미요청 generation은 기존 레거시 생성 결과도 덮어쓰지 않는다.
          ...(result.generation === null
            ? {}
            : {
                aiGenerationScore: generation?.displayScore ?? null,
                aiRiskLevel: null,
                reasons: generation
                  ? (generation.reasons.map((r) => ({
                      description: maskHistoryText(r.description),
                    })) as Prisma.InputJsonValue)
                  : Prisma.DbNull,
                modelVersion: generation?.modelVersion ?? null,
              }),
        },
      }),
    ]);
    return saved[saved.length - 1] as Analysis;
  }

  findWithModelResults(id: string) {
    return this.prisma.analysis.findUnique({
      where: { id },
      include: {
        modelResults: true,
        material: { select: { maskedText: true } },
      },
    });
  }

  /** API/큐 호출 없음. 요약 미생성은 summaryStatus=null, 작업 시작은 PENDING. */
  saveSummary(
    id: string,
    value:
      | { status: 'PENDING' | 'FAILED' }
      | {
          status: 'COMPLETED';
          summary: string;
          model: string;
          summarizedAt: Date;
        },
  ) {
    if (
      value.status === 'COMPLETED' &&
      (!value.summary.trim() ||
        !value.model.trim() ||
        !Number.isFinite(value.summarizedAt.getTime()))
    ) {
      throw new Error('Invalid completed summary');
    }
    return this.prisma.analysis.update({
      where: { id },
      data: {
        summaryStatus: value.status,
        summaryDetail: Prisma.DbNull,
        summary:
          value.status === 'COMPLETED' ? maskHistoryText(value.summary) : null,
        summaryModel: value.status === 'COMPLETED' ? value.model : null,
        summarizedAt: value.status === 'COMPLETED' ? value.summarizedAt : null,
      },
    });
  }
  fail(id: string, errorCode: string) {
    return this.prisma.analysis.updateMany({
      where: { id, status: { in: ['QUEUED', 'ANALYZING'] }, errorCode: null },
      data: { status: 'FAILED', errorCode, completedAt: new Date() },
    });
  }
}
