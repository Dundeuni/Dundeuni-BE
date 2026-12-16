import { Logger } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ImageAnalysisError } from './image-analysis.error';

type Trace = {
  traceId: string;
  started: number;
  method: string;
  analysisId?: string;
  requestId?: string;
  elementId?: string;
};
const context = new AsyncLocalStorage<Trace>();
const logger = new Logger('AnalysisTrace');
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function bindAnalysis(
  analysisId: string,
  requestId?: string,
  elementId?: string,
) {
  const trace = context.getStore();
  if (!trace) return;
  if (uuid.test(analysisId)) trace.analysisId = analysisId;
  if (requestId && uuid.test(requestId)) trace.requestId = requestId;
  if (elementId && uuid.test(elementId)) trace.elementId = elementId;
}

export function traceAnalysis(
  event: string,
  fields: {
    status?: number;
    upstreamStatus?: number;
    ngrokErrorCode?: string | null;
    finished?: boolean;
    generationReview?: string;
    manipulationReview?: string;
    state?: string;
    prismaCode?: string;
    failureKind?: string;
    deadlineAt?: string;
    remainingBudgetMs?: number;
    recheckRequested?: boolean;
    kind?: 'generation' | 'manipulation';
    primaryDisplayScore?: number | null;
    finalDisplayScore?: number | null;
    primaryDecision?: string | null;
    finalDecision?: string | null;
    validation?: string;
    applied?: boolean;
    policyHashMatched?: boolean | null;
    nullReason?: string | null;
    stage?: string;
    stageStatus?: string;
    elapsedMs?: number | null;
  } = {},
) {
  const trace = context.getStore();
  if (!trace) return;
  const { started, ...ids } = trace;
  logger.log({ event, ...ids, ...fields, durationMs: Date.now() - started });
}

export function traceFailure(event: string, error: unknown) {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? error.code
      : undefined;
  traceAnalysis(event, {
    prismaCode:
      typeof code === 'string' && /^P\d{4}$/.test(code) ? code : undefined,
    failureKind:
      error instanceof ImageAnalysisError ? error.failureKind : undefined,
  });
}

export function analysisTrace(req: Request, res: Response, next: NextFunction) {
  const started = Date.now();
  res.locals.analysisStartedAt = started;
  const trace: Trace = { traceId: randomUUID(), started, method: req.method };
  context.run(trace, () => {
    // Never log paths, query strings, headers, bodies or unvalidated route parameters.
    const match = /^\/api\/analysis\/([^/]+)(?:\/summary)?\/?$/.exec(
      req.originalUrl.split('?')[0],
    );
    if (req.method === 'GET' && match) bindAnalysis(match[1]);
    traceAnalysis('HTTP_START');
    for (const name of ['finish', 'close'] as const) {
      res.once(name, () =>
        context.run(trace, () =>
          traceAnalysis(name === 'finish' ? 'HTTP_FINISH' : 'HTTP_CLOSE', {
            status: res.headersSent ? res.statusCode : undefined,
            finished: res.writableFinished,
          }),
        ),
      );
    }
    next();
  });
}
