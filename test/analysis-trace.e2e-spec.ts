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
