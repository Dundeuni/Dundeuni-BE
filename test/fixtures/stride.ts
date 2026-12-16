import { createHash, randomUUID } from 'node:crypto';
import type { AiImageAnalysisRequestV1 } from '../../src/domains/analysis/image-analysis.service';
import { calculateOverallResult } from '../../src/domains/analysis/image-analysis-policy';
import type { AiModelDecision } from '../../src/domains/analysis/image-analysis-v1.dto';

export const testPolicy = 'd'.repeat(64);
export function context(
  buffer = Buffer.from('synthetic image'),
): AiImageAnalysisRequestV1 {
  return {
    file: { buffer } as Express.Multer.File,
    requestId: randomUUID(),
    analysisId: randomUUID(),
    elementId: randomUUID(),
    sourceType: 'IMAGE',
    recheck: true,
    models: 'ALL',
    deadlineAt: new Date(Date.now() + 9000).toISOString(),
  };
}
const versions = {
  C21: 'c21f06af8b3bc5e0',
  TruFor: 'TruFor-ph3-244f7a046f6ec569ca7f',
  F203: 'f203a8ba7fb3b64f',
};
export function stage(model: keyof typeof versions, status: string) {
  return {
    model,
    version: versions[model],
    status,
    elapsedMs: 10,
    score:
      status === 'WARNING'
        ? 0.5
        : status === 'CLEAR' || status === 'SCORE_ONLY'
          ? 0.2
          : null,
    threshold: ['CLEAR', 'WARNING'].includes(status) ? 0.5 : null,
  };
}
export function wire(ctx = context()) {
  const { requestId, analysisId, elementId, sourceType } = ctx;
  const ids = { requestId, analysisId, elementId, sourceType };
  const inputSha256 = createHash('sha256')
    .update(ctx.file.buffer)
    .digest('hex');
  const primary = (
    modelName: string,
    modelVersion: string,
    score: number,
    decision: AiModelDecision,
  ) => ({
    modelName,
    modelVersion,
    policyVersion: 'test',
    status: 'SUCCEEDED' as const,
    rawScore: { score },
    displayScore: Math.round(score * 100),
    decision,
    decisionLabel: '무경고',
    reasons: ['1차 무경고'],
    limitations: ['1차 모델 한계'],
    errorCode: null,
    error: null,
    localization: null,
  });
  const generation = primary(
    'CuRe',
    'CuRe-probe-pe-core-l14-336-test',
    0.4999,
    'NO_CLEAR_GENERATION_SIGNAL',
  );
  const manipulation = primary(
    'STRIDE',
    'STRIDE-weighted-a3f991f22cf6-fb320ab4dc50-v1',
    0.9989,
    'NO_CLEAR_MANIPULATION_SIGNAL',
  );
  return {
    contractVersion: '1.0' as const,
    ...ids,
    requestedModels: ['generation', 'manipulation'] as (
      'generation' | 'manipulation'
    )[],
    status: 'COMPLETED' as const,
    analysisImage: {
      inputSha256,
      width: 96,
      height: 96,
      normalizationVersion: 'test',
    },
    completedAt: new Date().toISOString(),
    generation,
    manipulation,
    overallResult: calculateOverallResult(generation, manipulation),
    recheck: {
      ...ids,
      version: 'recheck-v1',
      inputSha256,
      policyHash: testPolicy,
      axes: {
        generation: {
          stages: [stage('C21', 'CLEAR')],
          finalDecision: 'NO_CLEAR_GENERATION_SIGNAL',
          warningModel: null as string | null,
        },
        manipulation: {
          stages: [stage('TruFor', 'CLEAR'), stage('F203', 'CLEAR')],
          finalDecision: 'NO_CLEAR_MANIPULATION_SIGNAL',
          warningModel: null as string | null,
        },
      },
    },
  };
}
export function warnings(
  data: ReturnType<typeof wire>,
  generation: boolean,
  manipulation?: 'TruFor' | 'F203',
) {
  const axes = data.recheck.axes;
  if (generation)
    axes.generation = {
      stages: [stage('C21', 'WARNING')],
      finalDecision: 'AI_GENERATED_SUSPECTED',
      warningModel: 'C21',
    };
  if (manipulation)
    axes.manipulation = {
      stages:
        manipulation === 'TruFor'
          ? [stage('TruFor', 'WARNING'), stage('F203', 'SKIPPED')]
          : [stage('TruFor', 'CLEAR'), stage('F203', 'WARNING')],
      finalDecision: 'MANIPULATION_SUSPECTED',
      warningModel: manipulation,
    };
  return data;
}
