import { GeminiOcrClient } from '../src/domains/analysis/gemini-ocr.client';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { AnalysisRepository } from '../src/domains/analysis/analysis.repository';
import { AnalysisUsageService } from '../src/domains/analysis/analysis-usage.service';
import { IMAGE_ANALYSIS_PROVIDER } from '../src/domains/analysis/image-analysis.service';
import {
  signupTextTester,
  textTestSecret,
  textWire,
} from './fixtures/text-risk';

const dbDescribe = process.env.TEXT_AI_DB_URL ? describe : describe.skip;
dbDescribe(
  'TEXT backend→HTTP Mock→PostgreSQL (explicit isolated DB only)',
  () => {
    let tester: Awaited<ReturnType<typeof signupTextTester>>;
    let app: INestApplication,
      prisma: PrismaClient,
      transport: jest.SpyInstance;
    const ocr = jest.fn().mockResolvedValue('private original OCR');
    const image = { analyze: jest.fn() };
    const usage = { reserveAiUsage: jest.fn(), releaseAiUsage: jest.fn() };
    const config = new ConfigService({
      NODE_ENV: 'development',
      JWT_ACCESS_SECRET: textTestSecret,
      TEXT_AI_PROVIDER: 'http',
      AI_SERVICE_BASE_URL: 'http://127.0.0.1:9',
      AI_SERVICE_TOKEN: 'test-only-token',
      TEXT_AI_SERVICE_TOKEN: 'test-only-token',
      ANALYSIS_MAX_FILE_BYTES: '100000',
      ANALYSIS_RETENTION_SECONDS: '86400',
      AI_REQUEST_TIMEOUT_MS: '1000',
    });
    const post = (text = 'TEXT AI 검증용 합성 입력입니다.', key?: string) => {
      const r = request(app.getHttpServer())
        .post('/api/analysis')
        .set('Authorization', tester.authorization);
      if (key) r.set('Idempotency-Key', key);
      return r.send({ type: 'TEXT', text });
    };
    beforeAll(async () => {
      const url = new URL(process.env.TEXT_AI_DB_URL!);
      if (
        !['localhost', '127.0.0.1'].includes(url.hostname) ||
        !/^pb23_test_\d+$/.test(url.pathname.slice(1))
      )
        throw Error('Isolated test DB required');
      prisma = new PrismaClient({ datasourceUrl: url.toString() });
      const module = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(ConfigService)
        .useValue(config)
        .overrideProvider(GeminiOcrClient)
        .useValue({ extract: ocr })
        .overrideProvider(PrismaService)
        .useValue(prisma)
        .overrideProvider(IMAGE_ANALYSIS_PROVIDER)
        .useValue(image)
        .overrideProvider(AnalysisUsageService)
        .useValue(usage)
        .compile();
      app = module.createNestApplication();
      app.setGlobalPrefix('api');
      app.useGlobalPipes(
        new ValidationPipe({ transform: true, whitelist: true }),
      );
      await app.init();
      await app.listen(0, '127.0.0.1');
      tester = await signupTextTester(app);
    });
    beforeEach(() => {
      config.set('NODE_ENV', 'development');
      config.set('AI_REQUEST_TIMEOUT_MS', '1000');
      jest.clearAllMocks();
      transport = jest
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (_url, init) => {
          const body = JSON.parse(init!.body as string);
          return Response.json(textWire(body.analysisId, body.elementId));
        });
    });
    afterEach(() => jest.restoreAllMocks());
    afterAll(async () => {
      await app?.close();
      await prisma?.$disconnect();
    });
    it.each([true, false])(
      'retains only masked text on consent, capture=%s',
      async (capture) => {
        const text =
          '문의 010-1234-5678 인증번호 876543 ' +
          '가'.repeat(230) +
          ' example@example.com';
        if (capture) ocr.mockResolvedValueOnce(text);
        transport.mockImplementationOnce(async (_, init) => {
          const body = JSON.parse(init.body);
          expect(body.text).toBe(text);
          const data = textWire(body.analysisId, body.elementId);
          data.evidence = ['연락처 010-1234-5678'];
          data.limitations = ['인증번호 876543'];
          return Response.json(data);
        });
        const req = request(app.getHttpServer())
          .post('/api/analysis')
          .set('Authorization', tester.authorization)
          .set('X-History-Consent', 'history-v1');
        const result = (
          await (
            capture
              ? req
                  .field('type', 'TEXT')
                  .field('sourceType', 'SCREEN_CROP')
                  .attach(
                    'file',
                    await sharp({
                      create: {
                        width: 64,
                        height: 64,
                        channels: 3,
                        background: 'white',
                      },
                    })
                      .png()
                      .toBuffer(),
                    'capture.png',
                  )
              : req.send({ type: 'TEXT', text })
          ).expect(202)
        ).body.result;
        expect(result.extractedPhoneNumbers[0].phoneNumber).toBe('01012345678');
        const id = result.analysisId;
        const row = await prisma.analysis.findUniqueOrThrow({
          where: { id },
          include: { material: true },
        });
        expect(row.material).toMatchObject({
          image: null,
          thumbnail: null,
          consentVersion: 'history-v1',
        });
        expect(row.material?.maskedText).toContain('ex***@example.com');
        expect(row.textPreview).toHaveLength(200);
        expect(JSON.stringify(row)).not.toMatch(
          /010-1234-5678|876543|example@example/,
        );
        for (const prefix of ['analysis', 'history', 'analysis/history']) {
          const detail = await request(app.getHttpServer())
            .get('/api/' + prefix + '/' + id)
            .set('Authorization', tester.authorization)
            .expect(200);
          expect(detail.body.result.maskedText).toBe(row.material?.maskedText);
        }
        expect(transport).toHaveBeenCalledTimes(1);
        await request(app.getHttpServer())
          .delete('/api/history/' + id)
          .set('Authorization', tester.authorization)
          .expect(200);
        expect(
          await prisma.historyMaterial.findUnique({
            where: { analysisId: id },
          }),
        ).toBeNull();
      },
    );
    it('does not persist direct input without consent', async () => {
      const id = (await post('연락 010-1234-5678').expect(202)).body.result
        .analysisId;
      const row = await prisma.analysis.findUniqueOrThrow({
        where: { id },
        include: { material: true },
      });
      expect(row.textPreview).toBe('');
      expect(row.material).toBeNull();
    });
    it('persists explicit SCREEN_CROP via public POST with real PostgreSQL', async () => {
      config.set('NODE_ENV', 'production');
      const bytes = await sharp({
        create: { width: 64, height: 64, channels: 3, background: 'white' },
      })
        .png()
        .toBuffer();
      transport.mockImplementationOnce(async (_url, init) => {
        const input = JSON.parse(init!.body as string);
        expect(input.text).toBe('private original OCR');
        return Response.json(textWire(input.analysisId, input.elementId));
      });
      const response = await request(app.getHttpServer())
        .post('/api/analysis')
        .set('Authorization', tester.authorization)
        .field('type', 'TEXT')
        .field('sourceType', 'SCREEN_CROP')
        .attach('file', bytes, 'capture.png')
        .expect(202);
      const row = await prisma.analysis.findUniqueOrThrow({
        where: { id: response.body.result.analysisId },
        include: { modelResults: true },
      });
      expect(row).toMatchObject({
        type: 'TEXT',
        status: 'COMPLETED',
        textPreview: '',
        textResult: { sourceType: 'SCREEN_CROP', riskScore: 0.82 },
      });
      expect(row.userId).toBe(tester.userId);
      for (const route of ['history', 'analysis']) {
        const detail = await request(app.getHttpServer())
          .get('/api/' + route + '/' + row.id)
          .set('Authorization', tester.authorization)
          .expect(200);
        expect(detail.body.result.textResult).toEqual(row.textResult);
      }
      expect(JSON.stringify(row)).not.toContain('private original OCR');
      const repository = app.get(AnalysisRepository);
      const stored = await repository.findActiveTextForUser(
        row.id,
        tester.userId,
      );
      expect(stored!.textResult).toEqual(response.body.result.textResult);
      expect(
        await repository.findActiveTextForUser(row.id, 'other-user'),
      ).toBeNull();
      expect(
        await repository.findActiveTextForUser(
          row.id,
          tester.userId,
          row.expiresAt,
        ),
      ).toBeNull();
      expect(row.modelResults).toEqual([]);
      expect(JSON.stringify(row)).not.toContain('private original echo');
      expect(image.analyze).not.toHaveBeenCalled();
    });
    it('blocks OCR and owner history after logout and preserves the other session', async () => {
      const separate = await signupTextTester(app);
      const upload = async () =>
        request(app.getHttpServer())
          .post('/api/analysis')
          .set('Authorization', separate.authorization)
          .field('type', 'TEXT')
          .field('sourceType', 'SCREEN_CROP')
          .attach(
            'file',
            await sharp({
              create: {
                width: 64,
                height: 64,
                channels: 3,
                background: 'white',
              },
            })
              .png()
              .toBuffer(),
            'test.png',
          );
      const saved = await upload();
      expect(saved.status).toBe(202);
      const path = '/api/history/' + saved.body.result.analysisId;
      await request(app.getHttpServer())
        .get(path)
        .set('Authorization', tester.authorization)
        .expect(404);
      await request(app.getHttpServer())
        .post('/api/auth/logout')
        .set('Authorization', separate.authorization)
        .expect(200);
      await request(app.getHttpServer())
        .get(path)
        .set('Authorization', separate.authorization)
        .expect(401);
      expect((await upload()).status).toBe(401);
      expect(ocr).toHaveBeenCalledTimes(1);
      expect(transport).toHaveBeenCalledTimes(1);
      await request(app.getHttpServer())
        .get('/api/auth/me')
        .set('Authorization', tester.authorization)
        .expect(200);
    });
    it('preserves failed SCREEN_CROP source in real PostgreSQL', async () => {
      const bytes = await sharp({
        create: { width: 64, height: 64, channels: 3, background: 'white' },
      })
        .png()
        .toBuffer();
      const key = randomUUID();
      transport.mockResolvedValueOnce(new Response('', { status: 503 }));
      await request(app.getHttpServer())
        .post('/api/analysis')
        .set('Authorization', tester.authorization)
        .set('Idempotency-Key', key)
        .field('type', 'TEXT')
        .field('sourceType', 'SCREEN_CROP')
        .attach('file', bytes, 'capture.png')
        .expect(503);
      const row = await prisma.analysis.findUniqueOrThrow({
        where: {
          userId_idempotencyKey: {
            userId: tester.userId,
            idempotencyKey: key,
          },
        },
      });
      expect(row).toMatchObject({
        type: 'TEXT',
        status: 'FAILED',
        textResult: { sourceType: 'SCREEN_CROP' },
      });
    });
    it('persists native score/meaning/quality separately from IMAGE, without raw text or free-form fields', async () => {
      const response = await post(
        'a'.repeat(200) + 'never-persist-tail',
      ).expect(202);
      const row = await prisma.analysis.findUniqueOrThrow({
        where: { id: response.body.result.analysisId },
        include: { modelResults: true },
      });
      expect(row.status).toBe('COMPLETED');
      expect(row.type).toBe('TEXT');
      expect(row.textResult).toMatchObject({
        riskScore: 0.82,
        scoreScale: '0..1',
        scoreMeaning: 'UNCALIBRATED_CLASSIFIER_SCORE',
        decision: 'phishing',
      });
      expect(row.aiGenerationScore).toBeNull();
      expect(row.aiRiskLevel).toBeNull();
      expect(row.modelResults).toHaveLength(0);
      expect(row.reasons).toBeNull();
      expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(
        30 * 86400000,
      );
      expect(JSON.stringify(row)).not.toMatch(
        /never-persist-tail|private original echo/,
      );
      expect(JSON.stringify(response.body)).not.toMatch(
        /private original echo/,
      );
      expect(row.textResult).not.toHaveProperty('text');
      expect(row.textResult).toHaveProperty('evidence', [
        'private original evidence',
      ]);
      expect(row.textResult).toHaveProperty('limitations', [
        'private original limitation',
      ]);
      expect(row.textResult).not.toHaveProperty('phishingScore');
      expect(row.textResult).not.toHaveProperty('riskLevel');
      expect(usage.reserveAiUsage).not.toHaveBeenCalled();
      expect(image.analyze).not.toHaveBeenCalled();
    });
    it('preserves null/defer instead of normal/zero', async () => {
      transport.mockImplementationOnce(async (_url, init) => {
        const ctx = JSON.parse(init!.body as string);
        return Response.json({
          ...textWire(ctx.analysisId, ctx.elementId),
          decision: 'defer',
          riskScore: null,
        });
      });
      const response = await post().expect(202);
      expect(response.body.result.textResult).toMatchObject({
        decision: 'defer',
        riskScore: null,
      });
    });
    it('reuses completed responses without another AI call, rejects conflicting content and expired keys', async () => {
      const key = 'text-' + randomUUID();
      const text = '검증용 문자입니다. 010-1234-5678로 연락하세요.';
      const first = await post(text, key).expect(202);
      const second = await post(text, key).expect(202);
      expect(first.body.result.extractedPhoneNumbers).toEqual([
        {
          phoneNumber: '01012345678',
          displayNumber: '010-1234-5678',
          source: 'TEXT',
        },
      ]);
      expect(second.body).toEqual(first.body);
      expect(transport).toHaveBeenCalledTimes(1);
      await post('different TEXT content', key).expect(409);
      await prisma.analysis.update({
        where: { id: first.body.result.analysisId },
        data: { expiresAt: new Date(0) },
      });
      await post(text, key).expect(409);
      expect(transport).toHaveBeenCalledTimes(1);
    });
    it('allows distinct keys with identical text', async () => {
      const a = await post(undefined, randomUUID()).expect(202),
        b = await post(undefined, randomUUID()).expect(202);
      expect(a.body.result.analysisId).not.toBe(b.body.result.analysisId);
      expect(transport).toHaveBeenCalledTimes(2);
    });
    it('atomically claims concurrent same-key requests before calling AI', async () => {
      transport.mockImplementation(async (_url, init) => {
        const ctx = JSON.parse(init!.body as string);
        await new Promise((r) => setTimeout(r, 100));
        return Response.json(textWire(ctx.analysisId, ctx.elementId));
      });
      const key = 'concurrent-' + randomUUID();
      const responses = await Promise.all(
        Array.from({ length: 8 }, () => post(undefined, key)),
      );
      expect(responses.filter((r) => r.status === 202)).toHaveLength(1);
      expect(responses.filter((r) => r.status === 409)).toHaveLength(7);
      expect(transport).toHaveBeenCalledTimes(1);
      expect(
        await prisma.analysis.count({
          where: { userId: tester.userId, idempotencyKey: key },
        }),
      ).toBe(1);
    });
    it.each(['QUEUED', 'ANALYZING'] as const)(
      'returns 409 for a recent %s claim, then atomically fails it after the grace period',
      async (status) => {
        const key = randomUUID();
        const first = await post(undefined, key).expect(202);
        const id = first.body.result.analysisId;
        const where = { id };
        const completed = await prisma.analysis.findUniqueOrThrow({ where });
        const recent = new Date(Date.now() - 30000);
        await prisma.analysis.update({
          where,
          data: { status, updatedAt: recent, completedAt: null },
        });
        const inProgress = await post(undefined, key).expect(409);
        expect(inProgress.body.code).toBe('COMMON409');
        expect(
          await prisma.analysis.findUniqueOrThrow({ where }),
        ).toMatchObject({
          status,
          updatedAt: recent,
        });

        await prisma.analysis.update({
          where,
          data: { updatedAt: new Date(Date.now() - 62000) },
        });
        const recovered = await Promise.all(
          Array.from({ length: 4 }, () => post(undefined, key).expect(503)),
        );
        for (const response of recovered) {
          expect(response.body.code).toBe('ANALYSIS503');
        }
        const failed = await prisma.analysis.findUniqueOrThrow({ where });
        expect(failed).toMatchObject({
          status: 'FAILED',
          errorCode: 'ANALYSIS503',
        });
        expect(failed.completedAt).toBeInstanceOf(Date);

        const repository = app.get(AnalysisRepository);
        const storedResult = completed.textResult as unknown as Parameters<
          AnalysisRepository['completeText']
        >[1];
        await expect(repository.analyzingText(id)).rejects.toMatchObject({
          code: 'P2025',
        });
        await expect(
          repository.completeText(id, storedResult),
        ).rejects.toMatchObject({
          code: 'P2025',
        });
        const replay = await post(undefined, key).expect(503);
        expect(replay.body.code).toBe('ANALYSIS503');
        expect(await prisma.analysis.findUniqueOrThrow({ where })).toEqual(
          failed,
        );
        expect(transport).toHaveBeenCalledTimes(1);
      },
    );
    it('keeps an old COMPLETED claim unchanged on replay and during stale recovery', async () => {
      const key = randomUUID();
      const first = await post(undefined, key).expect(202);
      const id = first.body.result.analysisId;
      const where = { id };
      const saved = await prisma.analysis.update({
        where,
        data: { updatedAt: new Date(Date.now() - 120000) },
      });
      const repository = app.get(AnalysisRepository);
      expect(await repository.expireStaleTextClaim(id, new Date())).toEqual(
        saved,
      );
      expect(await repository.failText(id, 'ANALYSIS503')).toEqual({
        count: 0,
      });
      await post(undefined, key).expect(202);
      expect(await prisma.analysis.findUniqueOrThrow({ where })).toEqual(saved);
      expect(transport).toHaveBeenCalledTimes(1);
    });
    it('lets only one of concurrent completion and stale recovery change the TEXT row', async () => {
      const first = await post(undefined, randomUUID()).expect(202);
      const id = first.body.result.analysisId;
      const where = { id };
      const row = await prisma.analysis.update({
        where,
        data: { status: 'ANALYZING', updatedAt: new Date(Date.now() - 120000) },
      });
      const repository = app.get(AnalysisRepository);
      const storedResult = row.textResult as unknown as Parameters<
        AnalysisRepository['completeText']
      >[1];
      const [completion, recovery] = await Promise.allSettled([
        repository.completeText(id, storedResult),
        repository.expireStaleTextClaim(id, new Date()),
      ]);
      expect(recovery.status).toBe('fulfilled');
      const current = await prisma.analysis.findUniqueOrThrow({ where });
      if (completion.status === 'fulfilled') {
        expect(current).toEqual(completion.value);
        expect(current.status).toBe('COMPLETED');
      } else {
        expect(completion.reason).toMatchObject({ code: 'P2025' });
        expect(current).toMatchObject({
          status: 'FAILED',
          errorCode: 'ANALYSIS503',
        });
      }
      expect(current.textResult).toEqual(row.textResult);
    });
    it.each([401, 403, 422, 500, 503])(
      'persists HTTP %i failure and does not automatically retry',
      async (status) => {
        transport.mockResolvedValueOnce(
          new Response('private upstream trace', { status }),
        );
        const key = 'failed-' + randomUUID();
        await post(undefined, key).expect(503);
        await post(undefined, key).expect(503);
        const row = await prisma.analysis.findUniqueOrThrow({
          where: {
            userId_idempotencyKey: {
              userId: tester.userId,
              idempotencyKey: key,
            },
          },
        });
        expect(row.status).toBe('FAILED');
        expect(row.textResult).toBeNull();
        expect(row.errorCode).toBe('ANALYSIS503');
        expect(transport).toHaveBeenCalledTimes(1);
      },
    );
    it('rejects malformed AI contract before writing results', async () => {
      transport.mockResolvedValueOnce(Response.json({ riskScore: 82 }));
      const key = randomUUID();
      await post(undefined, key).expect(503);
      const row = await prisma.analysis.findUniqueOrThrow({
        where: {
          userId_idempotencyKey: {
            userId: tester.userId,
            idempotencyKey: key,
          },
        },
      });
      expect(row.status).toBe('FAILED');
      expect(row.textResult).toBeNull();
    });
    it('preserves initial provider failure even when FAILED persistence fails', async () => {
      transport.mockRejectedValueOnce(new TypeError('private network'));
      jest
        .spyOn(app.get(AnalysisRepository), 'failText')
        .mockRejectedValueOnce(new Error('private DB'));
      const response = await post().expect(503);
      expect(app.get(AnalysisRepository).failText).toHaveBeenCalledTimes(1);
      expect(response.body.code).toBe('ANALYSIS503');
      expect(JSON.stringify(response.body)).not.toContain('private');
    });
    it('marks FAILED when result storage fails', async () => {
      const key = randomUUID();
      jest
        .spyOn(app.get(AnalysisRepository), 'completeText')
        .mockRejectedValueOnce(new Error('private DB'));
      await post(undefined, key).expect(500);
      const row = await prisma.analysis.findUniqueOrThrow({
        where: {
          userId_idempotencyKey: {
            userId: tester.userId,
            idempotencyKey: key,
          },
        },
      });
      expect(row.status).toBe('FAILED');
      expect(row.textResult).toBeNull();
    });
    it('times out, aborts the request and ignores a late response', async () => {
      config.set('AI_REQUEST_TIMEOUT_MS', '10');
      let finish!: (value: Response) => void;
      let context: any;
      let signal: AbortSignal;
      transport.mockImplementationOnce(async (_url, init) => {
        context = JSON.parse(init!.body as string);
        signal = init!.signal as AbortSignal;
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      });
      const key = randomUUID();
      await post(undefined, key).expect(503);
      expect(signal!.aborted).toBe(true);
      finish(Response.json(textWire(context.analysisId, context.elementId)));
      await new Promise<void>((r) => setImmediate(r));
      const row = await prisma.analysis.findUniqueOrThrow({
        where: { id: context.analysisId },
      });
      expect(row.status).toBe('FAILED');
      expect(row.textResult).toBeNull();
    });
    it('keeps #13 input limits before AI and storage', async () => {
      const count = await prisma.analysis.count();
      await post('abcd').expect(400);
      await post('a'.repeat(3001)).expect(400);
      expect(await prisma.analysis.count()).toBe(count);
      expect(transport).not.toHaveBeenCalled();
    });
  },
);
