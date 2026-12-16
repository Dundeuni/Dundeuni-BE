import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { context, stage, testPolicy, warnings, wire } from './fixtures/stride';
import {
  validateRechecks,
  effectiveModel,
} from '../src/domains/analysis/image-recheck';
import {
  pilotDecision,
  calculateOverallResult,
  STRIDE_VERSION,
} from '../src/domains/analysis/image-analysis-policy';
import { validateAiImageResponseV02 } from '../src/domains/analysis/image-analysis-v1.validator';
import { ImageAnalysisService } from '../src/domains/analysis/image-analysis.service';

describe('STRIDE primary and recheck-v1', () => {
  it.each([
    [0.9994966983795165, false],
    [0.9994966983795166, true],
    [1, true],
    [0, false],
  ] as const)('uses raw STRIDE score %s', (score, warning) => {
    const data = wire();
    data.manipulation.rawScore.score = score;
    data.manipulation.displayScore = Math.round(score * 100);
    data.manipulation.decision = warning
      ? 'MANIPULATION_SUSPECTED'
      : 'NO_CLEAR_MANIPULATION_SIGNAL';
    data.overallResult = calculateOverallResult(
      data.generation,
      data.manipulation,
    );
    expect(validateAiImageResponseV02(data)).toBe(data);
    data.manipulation.decision = warning
      ? 'NO_CLEAR_MANIPULATION_SIGNAL'
      : 'MANIPULATION_SUSPECTED';
    expect(() => validateAiImageResponseV02(data)).toThrow('Invalid pilot');
  });
  it('distinguishes the probe boundary even when both scores round to 50', () => {
    const version = wire().generation.modelVersion;
    expect(pilotDecision('generation', 0.49999, 'CuRe', version)).toBe(
      'NO_CLEAR_GENERATION_SIGNAL',
    );
    expect(pilotDecision('generation', 0.5, 'CuRe', version)).toBe(
      'AI_GENERATED_SUSPECTED',
    );
    expect(pilotDecision('generation', 0.49999, 'CuRe', 'legacy')).toBe(
      'AI_GENERATED_SUSPECTED',
    );
    expect(() =>
      pilotDecision('manipulation', 0.4, 'STRIDE', STRIDE_VERSION + 'x'),
    ).toThrow();
  });
  it.each([
    { modelName: 'other' },
    { modelVersion: STRIDE_VERSION + '-v2' },
    { modelName: 'TruFor' },
    { rawScore: { score: 1.01 } },
    { rawScore: { score: -0.1 } },
  ])('rejects unsupported primary %j', (patch) => {
    const data = wire();
    Object.assign(data.manipulation, patch);
    expect(() => validateAiImageResponseV02(data)).toThrow();
  });
  it.each([
    [false, undefined],
    [true, undefined],
    [false, 'TruFor'],
    [false, 'F203'],
    [true, 'F203'],
  ] as const)('derives both axes from the ordered stages %s %s', (gen, man) => {
    const data = warnings(wire(), gen, man);
    const { generation, manipulation } = validateRechecks(data, testPolicy);
    expect(generation).toMatchObject({
      validation: 'VALID',
      warningModel: gen ? 'C21' : null,
      finalDecision: gen
        ? 'AI_GENERATED_SUSPECTED'
        : 'NO_CLEAR_GENERATION_SIGNAL',
    });
    expect(manipulation).toMatchObject({
      validation: 'VALID',
      warningModel: man ?? null,
      finalDecision: man
        ? 'MANIPULATION_SUSPECTED'
        : 'NO_CLEAR_MANIPULATION_SIGNAL',
    });
    expect(
      effectiveModel('manipulation', data.manipulation, manipulation)
        .displayScore,
    ).toBe(man ? 50 : 20);
  });
  it.each([
    'TIMEOUT',
    'FAILED',
    'MEMORY_GUARD',
    'RUNTIME_UNAVAILABLE',
    'NO_BUDGET',
    'SCORE_ONLY',
  ])('does not turn %s into clear', (status) => {
    const data = warnings(wire(), true);
    data.recheck.axes.manipulation = {
      stages: [stage('TruFor', status), stage('F203', 'SKIPPED')],
      finalDecision: 'INCONCLUSIVE',
      warningModel: null,
    };
    const reviews = validateRechecks(data, testPolicy);
    expect(reviews.manipulation).toMatchObject({
      validation: 'VALID',
      finalDecision: 'INCONCLUSIVE',
    });
    expect(reviews.generation?.finalDecision).toBe('AI_GENERATED_SUSPECTED');
  });
  it('keeps the TruFor warning score when F203 is skipped', () => {
    const data = warnings(wire(), false, 'TruFor');
    data.recheck.axes.manipulation.stages[0].score = 0.875;
    const review = validateRechecks(data, testPolicy).manipulation;
    expect(
      effectiveModel('manipulation', data.manipulation, review),
    ).toMatchObject({ decision: 'MANIPULATION_SUSPECTED', displayScore: 88 });
  });
  it('never carries an intermediate CLEAR into an interrupted or untrusted verdict', () => {
    const data = wire();
    data.recheck.axes.manipulation.stages[1] = stage('F203', 'TIMEOUT');
    data.recheck.axes.manipulation.finalDecision = 'INCONCLUSIVE';
    for (const review of [
      validateRechecks(data, testPolicy).manipulation,
      validateRechecks(data, 'wrong').manipulation,
      validateRechecks({ ...data, recheck: null }, testPolicy).manipulation,
    ]) {
      expect(review).not.toHaveProperty('finalDisplayScore');
      expect(
        effectiveModel('manipulation', data.manipulation, review),
      ).toMatchObject({ decision: 'INCONCLUSIVE', displayScore: null });
    }
  });
  it('preserves pre-change records and rejects malformed stored display scores', () => {
    const data = warnings(wire(), true);
    const reviews = validateRechecks(data, testPolicy);
    for (const finalDisplayScore of [undefined, null, -1, 101, 0.4, '41']) {
      expect(
        effectiveModel('generation', data.generation, {
          ...reviews.generation,
          finalDisplayScore,
        }).displayScore,
      ).toBeNull();
      expect(
        effectiveModel('manipulation', data.manipulation, {
          ...reviews.manipulation,
          finalDisplayScore,
        }).displayScore,
      ).toBe(100);
    }
  });
  it('preserves primary warnings and accepts skipped follow-ups', () => {
    const data = wire();
    data.generation.decision = 'AI_GENERATED_SUSPECTED';
    data.generation.rawScore.score = 0.5;
    data.overallResult = calculateOverallResult(
      data.generation,
      data.manipulation,
    );
    data.recheck.axes.generation = {
      stages: [stage('C21', 'SKIPPED')],
      warningModel: 'CuRe',
      finalDecision: 'AI_GENERATED_SUSPECTED',
    };
    const reviews = validateRechecks(
      validateAiImageResponseV02(data),
      testPolicy,
    );
    expect(reviews.generation).toMatchObject({
      validation: 'VALID',
      warningModel: 'CuRe',
      applied: false,
    });
    expect(
      effectiveModel('generation', data.generation, reviews.generation),
    ).toBe(data.generation);
    expect(
      validateRechecks({ ...data, recheck: null }).generation?.finalDecision,
    ).toBe('AI_GENERATED_SUSPECTED');
  });
  it('keeps a validated warning when the other primary failed', () => {
    const data = warnings(wire(), false, 'F203');
    Object.assign(data.generation, {
      status: 'FAILED',
      decision: null,
      decisionLabel: null,
      rawScore: null,
      displayScore: null,
      reasons: [],
      limitations: [],
      errorCode: 'FAIL',
      error: { code: 'FAIL', message: 'failed', retryable: false },
    });
    const valid = validateAiImageResponseV02({
      ...data,
      status: 'PARTIAL_FAILED',
      overallResult: calculateOverallResult(data.generation, data.manipulation),
    });
    const reviews = validateRechecks(valid, testPolicy);
    expect(reviews.generation?.finalDecision).toBeNull();
    expect(
      calculateOverallResult(
        data.generation,
        effectiveModel('manipulation', data.manipulation, reviews.manipulation),
      ),
    ).toMatchObject({
      suspectedKinds: ['manipulation'],
      uncertainKinds: ['generation'],
    });
  });
  it.each([
    'order',
    'version',
    'direction',
    'elapsed',
    'skipped',
    'extra',
    'verdict',
    'model',
    'threshold',
    'score',
    'missing',
    'warningModel',
  ])('isolates invalid %s to its own axis', (fault) => {
    const data = warnings(wire(), true, 'F203');
    const axis = data.recheck.axes.manipulation;
    const first = axis.stages[0];
    switch (fault) {
      case 'order':
        axis.stages.reverse();
        break;
      case 'version':
        first.version = 'fake';
        break;
      case 'direction':
        first.score = 0.5;
        break;
      case 'elapsed':
        first.elapsedMs = -1;
        break;
      case 'skipped':
        axis.stages[0] = stage('TruFor', 'SKIPPED');
        break;
      case 'extra':
        axis.stages.push(first);
        break;
      case 'verdict':
        axis.finalDecision = 'NO_CLEAR_MANIPULATION_SIGNAL';
        break;
      case 'model':
        axis.stages[0] = stage('C21', 'CLEAR');
        break;
      case 'threshold':
        first.threshold = 1.01;
        break;
      case 'score':
        first.score = NaN;
        break;
      case 'missing':
        axis.stages.pop();
        break;
      case 'warningModel':
        axis.warningModel = 'TruFor';
        break;
    }
    const result = validateRechecks(data, testPolicy);
    expect(result.manipulation).toMatchObject({
      validation: 'INVALID',
      finalDecision: 'INCONCLUSIVE',
      stages: [],
    });
    expect(result.generation?.finalDecision).toBe('AI_GENERATED_SUSPECTED');
  });
  it.each([undefined, '', 'wrong', 'f'.repeat(64)])(
    'rejects untrusted policy %s',
    (hash) => {
      const result = validateRechecks(warnings(wire(), true), hash);
      expect(result.generation?.finalDecision).toBe('INCONCLUSIVE');
      expect(result.manipulation?.finalDecision).toBe('INCONCLUSIVE');
    },
  );
  it.each([
    'requestId',
    'analysisId',
    'elementId',
    'sourceType',
    'inputSha256',
  ])('rejects mismatching outer and nested %s', async (key) => {
    const ctx = context();
    for (const nested of [true, false]) {
      const data = wire(ctx);
      Object.assign(
        nested
          ? data.recheck
          : key === 'inputSha256'
            ? data.analysisImage
            : data,
        {
          [key]:
            key === 'sourceType'
              ? 'SCREEN_CROP'
              : key === 'inputSha256'
                ? 'f'.repeat(64)
                : randomUUID(),
        },
      );
      const service = new ImageAnalysisService(
        { analyze: async () => data },
        new ConfigService(),
      );
      await expect(service.analyze(ctx.file, ctx)).rejects.toMatchObject({
        status: 503,
      });
    }
  });
});
