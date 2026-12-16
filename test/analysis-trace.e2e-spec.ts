import { validateRechecks } from '../src/domains/analysis/image-recheck';
import { stage, testPolicy, warnings, wire } from './fixtures/stride';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import {
  analysisTrace,
  bindAnalysis,
  traceFailure,
} from '../src/domains/analysis/analysis-trace';
import { HttpImageAnalysisProvider } from '../src/domains/analysis/http-image-analysis.provider';

describe('analysis trace privacy and correlation', () => {
  afterEach(() => jest.restoreAllMocks());
  it.each([
    [502, 'ERR_NGROK_8012'],
    [502, 'private-header'],
    [503, 'AI_BUSY'],
  ] as const)(
    'preserves upstream %i separately from public 503 (%s)',
    async (status, header) => {
      const logs = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => {});
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(
          status === 503
            ? JSON.stringify({ error: { code: 'AI_BUSY' } })
            : 'private-body',
          {
            status,
            headers: { 'ngrok-error-code': header },
          },
        ),
      );
      const transport = new HttpImageAnalysisProvider(
        new ConfigService({
          AI_SERVER_BASE_URL: 'http://localhost',
          AI_SERVICE_TOKEN: 'private-token',
        }),
      );
      const file = {
        buffer: Buffer.from('private-image'),
        mimetype: 'image/png',
      } as Express.Multer.File;
      const ids = {
        analysisId: randomUUID(),
        elementId: randomUUID(),
        requestId: randomUUID(),
      };
      const res = Object.assign(new EventEmitter(), {
        locals: {},
        headersSent: true,
        statusCode: 503,
        writableFinished: true,
      });
      let pending!: Promise<unknown>;
      analysisTrace(
        {
          method: 'POST',
          originalUrl: '/api/analysis?private-query',
        } as Request,
        res as unknown as Response,
        () => {
          bindAnalysis(ids.analysisId, ids.requestId, ids.elementId);
          pending = transport.analyze(file, {
            ...ids,
            file,
            models: 'ALL',
            sourceType: 'IMAGE',
            deadlineAt: new Date(Date.now() + 5000).toISOString(),
          });
        },
      );
      await expect(pending).rejects.toMatchObject({
        status: 503,
        response: { code: 'ANALYSIS503', result: null },
      });
      res.emit('finish');
      res.emit('close');
      const events = logs.mock.calls.map(([v]) => v);
      expect(events).toContainEqual(
        expect.objectContaining({
          ...ids,
          event: 'IMAGE_AI_HEADERS',
          upstreamStatus: status,
          ngrokErrorCode: header.startsWith('ERR_') ? header : null,
        }),
      );
      expect(events.slice(-2).map((e) => e.event)).toEqual([
        'HTTP_FINISH',
        'HTTP_CLOSE',
      ]);
      expect(new Set(events.map((e) => e.traceId)).size).toBe(1);
      expect(JSON.stringify(events)).not.toContain('private-');
    },
  );
  it('distinguishes an early close and limits database errors to Prisma codes', () => {
    const logs = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => {});
    const res = Object.assign(new EventEmitter(), {
      locals: {},
      headersSent: false,
      writableFinished: false,
    });
    const id = randomUUID();
    analysisTrace(
      {
        method: 'GET',
        originalUrl: '/api/analysis/' + id + '?private-query',
      } as Request,
      res as unknown as Response,
      () => {
        traceFailure('DETAIL_DB_FAILED', {
          code: 'P2022',
          message: 'private-db',
        });
      },
    );
    res.emit('close');
    const events = logs.mock.calls.map(([v]) => v);
    expect(events[1]).toMatchObject({ analysisId: id, prismaCode: 'P2022' });
    expect(events[2]).toMatchObject({
      event: 'HTTP_CLOSE',
      finished: false,
      analysisId: id,
    });
    expect(events).toHaveLength(3);
    expect(JSON.stringify(events)).not.toContain('private-');
  });
});

describe('image score diagnostics', () => {
  afterEach(() => jest.restoreAllMocks());
  function capture(data: Parameters<typeof validateRechecks>[0]) {
    const logs = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => {});
    analysisTrace(
      { method: 'POST', originalUrl: '/api/analysis' } as Request,
      Object.assign(new EventEmitter(), { locals: {} }) as unknown as Response,
      () => {
        bindAnalysis(data.analysisId, data.requestId, data.elementId);
        validateRechecks(data, testPolicy);
      },
    );
    const events = logs.mock.calls.map(([value]) => value);
    expect(JSON.stringify(events)).not.toContain(testPolicy);
    expect(JSON.stringify(events)).not.toContain(
      data.analysisImage.inputSha256,
    );
    expect(JSON.stringify(events)).not.toContain('private-');
    return events;
  }

  it.each([
    'TIMEOUT',
    'NO_BUDGET',
    'FAILED',
    'MEMORY_GUARD',
    'RUNTIME_UNAVAILABLE',
    'SCORE_ONLY',
  ])('identifies %s even after an earlier CLEAR', (status) => {
    const data = wire();
    const axis = data.recheck.axes.manipulation;
    axis.stages[1] = stage('F203', status);
    axis.finalDecision = 'INCONCLUSIVE';
    const events = capture(data);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'IMAGE_RECHECK_STAGE',
        stage: 'F203',
        stageStatus: status,
        elapsedMs: 10,
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'IMAGE_RECHECK',
        analysisId: data.analysisId,
        kind: 'manipulation',
        primaryDisplayScore: 100,
        finalDisplayScore: null,
        validation: 'VALID',
        policyHashMatched: true,
        nullReason: 'RECHECK_' + status,
      }),
    );
  });

  it('keeps zero and warning scores distinct from null', () => {
    const data = warnings(wire(), false, 'F203');
    data.recheck.axes.generation.stages[0].score = 0;
    const events = capture(data);
    for (const score of [0, 50])
      expect(events).toContainEqual(
        expect.objectContaining({
          event: 'IMAGE_RECHECK',
          finalDisplayScore: score,
          nullReason: null,
        }),
      );
  });

  it('distinguishes missing evidence, rejected policy and malformed data', () => {
    const data = wire();
    data.recheck.policyHash = 'private-policy';
    data.recheck.axes.manipulation.stages[0].status = 'private-status';
    const events = capture(data);
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'generation',
        policyHashMatched: false,
        nullReason: 'POLICY_HASH_MISMATCH',
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'manipulation',
        nullReason: 'RECHECK_INVALID',
      }),
    );
    expect(capture({ ...data, recheck: null })).toContainEqual(
      expect.objectContaining({
        validation: 'MISSING',
        nullReason: 'RECHECK_MISSING',
      }),
    );
  });
});
