import { traceAnalysis } from './analysis-trace';
import type {
  AiImageAnalysisResponseV02,
  AiModelDecision,
  ImageModelPublicResultDto,
} from './image-analysis-v1.dto';
import {
  ModelKind,
  pilotDisplayScore,
  PROBE_PREFIX,
  STRIDE_VERSION,
} from './image-analysis-policy';

const versions = {
  C21: 'c21f06af8b3bc5e0',
  TruFor: 'TruFor-ph3-244f7a046f6ec569ca7f',
  F203: 'f203a8ba7fb3b64f',
} as const;
const axes = {
  generation: {
    primary: 'CuRe',
    stages: ['C21'],
    warning: 'AI_GENERATED_SUSPECTED',
    clear: 'NO_CLEAR_GENERATION_SIGNAL',
  },
  manipulation: {
    primary: 'STRIDE',
    stages: ['TruFor', 'F203'],
    warning: 'MANIPULATION_SUSPECTED',
    clear: 'NO_CLEAR_MANIPULATION_SIGNAL',
  },
} as const;
const interruptions = new Set([
  'NO_BUDGET',
  'TIMEOUT',
  'FAILED',
  'MEMORY_GUARD',
  'RUNTIME_UNAVAILABLE',
]);
type Stage = {
  model: keyof typeof versions;
  version: string;
  status: string;
  elapsedMs: number;
};
export type Recheck = {
  version: 'recheck-v1';
  sourceType: 'IMAGE' | 'SCREEN_CROP';
  requested: true;
  validation: 'VALID' | 'MISSING' | 'INVALID' | 'NOT_APPLICABLE';
  applied: boolean;
  finalDecision: AiModelDecision | null;
  // Only the rounded value for the decisive stage. Absent on older rows.
  finalDisplayScore?: number;
  warningModel: string | null;
  stages: Stage[];
};
export type Reviews = Partial<Record<ModelKind, Recheck>>;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function score(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 1;
}

// Primary context and the hash of the actual transmitted bytes have already been verified.
export function validateRechecks(
  response: AiImageAnalysisResponseV02,
  policyHash?: string,
): Reviews {
  const root = response.recheck;
  let complete = true;
  if (record(root)) {
    for (const key of [
      'analysisId',
      'requestId',
      'elementId',
      'sourceType',
      'inputSha256',
    ] as const) {
      const expected =
        key === 'inputSha256'
          ? response.analysisImage.inputSha256
          : response[key];
      if (!(key in root)) complete = false;
      else if (root[key] !== expected)
        throw new Error('Recheck context mismatch');
    }
  }
  const evidence =
    record(root) &&
    complete &&
    root.version === 'recheck-v1' &&
    record(root.axes)
      ? root.axes
      : null;
  const trusted =
    !!policyHash &&
    /^[a-f0-9]{64}$/.test(policyHash) &&
    record(root) &&
    root.policyHash === policyHash;
  const reviews: Reviews = {};
  const rejectedPolicy = new Set<ModelKind>();
  for (const kind of response.requestedModels) {
    const first = response[kind];
    if (!first) continue;
    const spec = axes[kind];
    const warned = first.decision === spec.warning;
    const base: Recheck = {
      version: 'recheck-v1',
      sourceType: response.sourceType,
      requested: true,
      validation: root == null ? 'MISSING' : 'INVALID',
      applied: false,
      finalDecision:
        first.status === 'FAILED'
          ? null
          : warned
            ? spec.warning
            : 'INCONCLUSIVE',
      warningModel: warned
        ? (first.modelName ?? (kind === 'generation' ? 'CuRe' : 'TruFor'))
        : null,
      stages: [],
    };
    reviews[kind] = base;
    if (first.status === 'FAILED') {
      base.validation = 'NOT_APPLICABLE';
      continue;
    }
    if (!evidence) continue;
    const axis = evidence[kind];
    if (axis == null) {
      base.validation = 'MISSING';
      continue;
    }
    if (
      first.modelName !== spec.primary ||
      (kind === 'generation'
        ? !first.modelVersion.startsWith(PROBE_PREFIX)
        : first.modelVersion !== STRIDE_VERSION) ||
      !record(axis) ||
      !Array.isArray(axis.stages) ||
      axis.stages.length !== spec.stages.length
    )
      continue;

    // Discard the entire affected axis on inconsistent order or claimed verdict.
    const stages: Stage[] = [];
    let active = first.decision === spec.clear;
    let warningModel = base.warningModel;
    let decisiveScore: number | undefined;
    for (const [index, model] of spec.stages.entries()) {
      const stage: unknown = axis.stages[index];
      if (
        !record(stage) ||
        stage.model !== model ||
        stage.version !== versions[model] ||
        typeof stage.status !== 'string' ||
        typeof stage.elapsedMs !== 'number' ||
        !Number.isSafeInteger(stage.elapsedMs) ||
        stage.elapsedMs < 0
      )
        break;
      const { status, score: value, threshold, elapsedMs } = stage;
      if (active === (status === 'SKIPPED')) break;
      active = false;
      if (status === 'CLEAR' || status === 'WARNING') {
        if (!trusted) {
          rejectedPolicy.add(kind);
          break;
        }
        if (
          !score(value) ||
          !score(threshold) ||
          value >= threshold !== (status === 'WARNING')
        )
          break;
        // A later CLEAR/WARNING supersedes an earlier CLEAR. SKIPPED
        // after a warning never replaces the warning model's score.
        decisiveScore = value;
        if (status === 'WARNING') warningModel = model;
        else active = true;
      } else {
        if (threshold !== null) break;
        if (
          status === 'SCORE_ONLY'
            ? !score(value)
            : value !== null ||
              (status !== 'SKIPPED' && !interruptions.has(status))
        )
          break;
      }
      // No wire identifiers, hashes, maps, thresholds or raw scores in the database.
      stages.push({ model, version: versions[model], status, elapsedMs });
    }
    const finalDecision = warningModel
      ? spec.warning
      : active
        ? spec.clear
        : 'INCONCLUSIVE';
    if (
      stages.length !== spec.stages.length ||
      axis.finalDecision !== finalDecision ||
      axis.warningModel !== warningModel
    )
      continue;
    const finalDisplayScore =
      decisiveScore === undefined
        ? null
        : pilotDisplayScore(decisiveScore, finalDecision);
    reviews[kind] = {
      ...base,
      ...(finalDisplayScore !== null && { finalDisplayScore }),
      validation: 'VALID',
      applied: first.decision === spec.clear,
      finalDecision,
      warningModel,
      stages,
    };
  }
  // Preserve diagnostic evidence even when validation discards an entire axis.
  // Never copy arbitrary upstream fields, identifiers, scores or hashes to logs.
  for (const kind of response.requestedModels) {
    const first = response[kind];
    const review = reviews[kind];
    if (!first || !review) continue;
    const axis = evidence?.[kind];
    const stages =
      record(axis) && Array.isArray(axis.stages) ? axis.stages : [];
    for (const [index, stage] of axes[kind].stages.entries()) {
      const raw: unknown = stages[index];
      if (!record(raw) || raw.model !== stage) continue;
      const { status, elapsedMs } = raw;
      traceAnalysis('IMAGE_RECHECK_STAGE', {
        kind,
        stage,
        stageStatus:
          typeof status === 'string' &&
          (interruptions.has(status) ||
            ['CLEAR', 'WARNING', 'SKIPPED', 'SCORE_ONLY'].includes(status))
            ? status
            : 'UNKNOWN',
        elapsedMs:
          typeof elapsedMs === 'number' &&
          Number.isSafeInteger(elapsedMs) &&
          elapsedMs >= 0
            ? elapsedMs
            : null,
      });
    }
    const final = effectiveModel(
      kind,
      { ...first, limitations: first.limitations ?? [] },
      review,
    );
    const finalDisplayScore =
      first.status === 'FAILED' ? null : final.displayScore;
    const policyHashMatched =
      policyHash &&
      /^[a-f0-9]{64}$/.test(policyHash) &&
      record(root) &&
      typeof root.policyHash === 'string'
        ? trusted
        : null;
    traceAnalysis('IMAGE_RECHECK', {
      kind,
      primaryDecision: first.decision,
      primaryDisplayScore: first.displayScore,
      finalDecision: final.decision,
      finalDisplayScore,
      validation: review.validation,
      applied: review.applied,
      policyHashMatched,
      nullReason:
        finalDisplayScore !== null
          ? null
          : rejectedPolicy.has(kind)
            ? policyHashMatched === false
              ? 'POLICY_HASH_MISMATCH'
              : 'POLICY_HASH_UNAVAILABLE'
            : missingScoreReason(review),
    });
  }
  return reviews;
}

// A SQL NULL denotes a legacy or disabled request. Never consult today's feature flag on reads.
export function effectiveModel<
  T extends Pick<
    ImageModelPublicResultDto,
    'status' | 'decision' | 'displayScore'
  > & { reasons: unknown; limitations: string[] },
>(kind: ModelKind, primary: T, review: unknown): T {
  if (review == null || primary.status === 'FAILED') return primary;
  const spec = axes[kind];
  if (primary.decision === spec.warning) return primary;
  let decision: AiModelDecision = 'INCONCLUSIVE';
  let displayScore: number | null = null;
  if (
    record(review) &&
    review.version === 'recheck-v1' &&
    review.requested === true &&
    review.validation === 'VALID' &&
    review.applied === true &&
    primary.decision === spec.clear &&
    (review.finalDecision === spec.clear ||
      review.finalDecision === spec.warning)
  ) {
    decision = review.finalDecision === spec.clear ? spec.clear : spec.warning;
    const saved = review.finalDisplayScore;
    if (
      typeof saved === 'number' &&
      Number.isInteger(saved) &&
      saved >= 0 &&
      saved <= 100
    )
      displayScore = saved;
  }
  if (decision === primary.decision)
    return displayScore === null ? primary : { ...primary, displayScore };
  return {
    ...primary,
    decision,
    displayScore,
    reasons: [],
    limitations: [],
  };
}

function missingScoreReason(review: Recheck) {
  switch (review.validation) {
    case 'NOT_APPLICABLE':
      return 'PRIMARY_FAILED';
    case 'MISSING':
      return 'RECHECK_MISSING';
    case 'INVALID':
      return 'RECHECK_INVALID';
    case 'VALID': {
      const stopped = review.stages.find(
        ({ status }) => interruptions.has(status) || status === 'SCORE_ONLY',
      );
      if (stopped) return 'RECHECK_' + stopped.status;
      return review.applied
        ? 'FINAL_SCORE_UNAVAILABLE'
        : 'PRIMARY_SCORE_UNAVAILABLE';
    }
  }
}
