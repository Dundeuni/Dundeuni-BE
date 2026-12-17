import { AnalysisRepository } from '../src/domains/analysis/analysis.repository';
import { AnalysisExpiryCleanupService } from '../src/domains/analysis/analysis-expiry-cleanup.service';
import { PhotoSelectionService } from '../src/domains/analysis/photo-selection.service';
import { BoundedPhotoUploadInterceptor } from '../src/domains/analysis/photo-upload.interceptor';
import { AnalysisUsageService } from '../src/domains/analysis/analysis-usage.service';
import { signupTextTester, textTestSecret } from './fixtures/text-risk';
import { randomUUID } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import sharp = require('sharp');
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { PhotoRegionDetector } from '../src/domains/analysis/photo-region.detector';
import {
  IMAGE_ANALYSIS_PROVIDER,
  AiImageAnalysisRequestV1,
} from '../src/domains/analysis/image-analysis.service';
import { summaryInput } from '../src/domains/analysis/image-summary-content';
import { wire, warnings, testPolicy } from './fixtures/stride';

const dbDescribe =
  process.env.V1_DB_TEST === '1' && process.env.PB23_DB_URL
    ? describe
    : describe.skip;
dbDescribe('STRIDE and recheck PostgreSQL round trip', () => {
  let tester: Awaited<ReturnType<typeof signupTextTester>>;
  let app: INestApplication, db: PrismaClient, png: Buffer;
  const box = { left: 10, top: 10, width: 64, height: 64 };
  const settings = {
    NODE_ENV: 'development',
    JWT_ACCESS_SECRET: textTestSecret,
    ANALYSIS_MAX_FILE_BYTES: '10485760',
    ANALYSIS_RETENTION_SECONDS: '86400',
    AI_REQUEST_TIMEOUT_MS: '30000',
    DUNDEUNI_RECHECK: '1',
    DUNDEUNI_RECHECK_POLICY_SHA256: testPolicy,
  };
  const analyze = jest.fn(
    async (
      file: Express.Multer.File,
      ctx: AiImageAnalysisRequestV1,
    ): Promise<unknown> => {
      expect(file.buffer).toEqual(ctx.file.buffer);
      const data = warnings(wire(ctx), true, 'F203');
      data.recheck.axes.generation.stages[0].score = 0.823;
      data.recheck.axes.manipulation.stages[1].score = 0.739;
      return data;
    },
  );
  const http = () => request(app.getHttpServer());
  const post = (key = randomUUID(), file = png) =>
    http()
      .post('/api/analysis')
      .set('Authorization', tester.authorization)
      .set('Idempotency-Key', key)
      .field('type', 'IMAGE')
      .attach('file', file, 'screen.png');
  const get = async (path: string) =>
    (
      await http()
        .get('/api/' + path)
        .set('Authorization', tester.authorization)
        .expect(200)
    ).body.result;
  const rows = (analysisId: string) =>
    db.analysisModelResult.findMany({ where: { analysisId } });
  beforeAll(async () => {
    const url = new URL(process.env.PB23_DB_URL!);
    if (
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      !/^\/pb23_test_\d+$/.test(url.pathname)
    )
      throw Error('Isolated database required');
    db = new PrismaClient({ datasourceUrl: url.toString() });
    png = await sharp({
      create: { width: 96, height: 96, channels: 3, background: 'blue' },
    })
      .png()
      .toBuffer();
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ConfigService)
      .useValue(new ConfigService(settings))
      .overrideProvider(PrismaService)
      .useValue(db)
      .overrideProvider(PhotoRegionDetector)
      .useValue({ detect: async () => [box] })
      .overrideProvider(IMAGE_ANALYSIS_PROVIDER)
      .useValue({ analyze })
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    await app.init();
    await app.listen(0, '127.0.0.1');
    tester = await signupTextTester(app);
  });
  beforeEach(() => {
    analyze.mockClear();
    settings.DUNDEUNI_RECHECK = '1';
    settings.AI_REQUEST_TIMEOUT_MS = '30000';
  });
  afterAll(async () => {
    await app?.close();
    await db?.$disconnect();
  });
  it.each(['development', 'production'])(
    'rejects anonymous analysis before side effects in %s',
    async (mode) => {
      const previous = process.env.NODE_ENV;
      const photo = jest.spyOn(app.get(PhotoSelectionService), 'extract');
      const upload = jest.spyOn(
        app.get(BoundedPhotoUploadInterceptor),
        'intercept',
      );
      const reserve = jest.spyOn(
        app.get(AnalysisUsageService),
        'reserveAiUsage',
      );
      const before = await db.analysis.count();
      const id = randomUUID();
      const path = '/api/analysis/image-uploads';
      try {
        settings.NODE_ENV = process.env.NODE_ENV = mode;
        const routes = [
          http()
            .post('/api/analysis')
            .field('type', 'IMAGE')
            .attach('file', png, 'input.png'),
          http()
            .post('/api/analysis')
            .field('type', 'TEXT')
            .field('sourceType', 'SCREEN_CROP')
            .attach('file', png, 'input.png'),
          http()
            .post('/api/analysis')
            .send({ type: 'TEXT', text: 'hello world' }),
          http().get('/api/analysis/' + id),
          http().get('/api/analysis/' + id + '/summary'),
          http().post(path).attach('file', png, 'input.png'),
          http().get(path + '/' + id),
          http()
            .post(path + '/' + id + '/analyses')
            .send({ elementId: randomUUID() }),
          http().delete(path + '/' + id),
          ...['/api/history', '/api/analysis/history'].flatMap((p) => [
            http().get(p),
            http().get(p + '/' + id),
            http().delete(p + '/' + id),
            http().delete(p),
          ]),
        ];
        for (const route of routes) {
          const response = await route
            .set('X-User-Id', tester.userId)
            .expect(401);
          expect(response.body).toMatchObject({
            code: 'AUTH401',
            result: null,
          });
        }
        expect(analyze).not.toHaveBeenCalled();
        expect(photo).not.toHaveBeenCalled();
        expect(upload).not.toHaveBeenCalled();
        expect(reserve).not.toHaveBeenCalled();
        expect(await db.analysis.count()).toBe(before);
        expect(
          await db.analysis.count({ where: { userId: 'development-user' } }),
        ).toBe(0);
      } finally {
        if (previous === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previous;
        settings.NODE_ENV = 'development';
        photo.mockRestore();
        upload.mockRestore();
        reserve.mockRestore();
      }
    },
  );
  it('isolates uploads, summaries and idempotency keys between registered owners', async () => {
    const other = await signupTextTester(app);
    const path = '/api/analysis/image-uploads';
    const upload = (
      await http()
        .post(path)
        .set('Authorization', tester.authorization)
        .attach('file', png, 'screen.png')
        .expect(201)
    ).body.result;
    const item = path + '/' + upload.uploadId;
    for (const action of [
      http().get(item),
      http()
        .post(item + '/analyses')
        .send({ elementId: upload.original.elementId }),
      http().delete(item),
    ]) {
      await action.set('Authorization', other.authorization).expect(404);
    }
    expect(analyze).not.toHaveBeenCalled();
    await http()
      .delete(item)
      .set('Authorization', tester.authorization)
      .expect(200);
    const key = randomUUID();
    const a = (await post(key).expect(202)).body.result.analysisId;
    const b = (
      await http()
        .post('/api/analysis')
        .set('Authorization', other.authorization)
        .set('Idempotency-Key', key)
        .field('type', 'IMAGE')
        .attach('file', png, 'screen.png')
        .expect(202)
    ).body.result.analysisId;
    expect(a).not.toEqual(b);
    expect((await post(key).expect(202)).body.result.analysisId).toBe(a);
    expect(analyze).toHaveBeenCalledTimes(2);
    for (const [id, user, foreign] of [
      [a, tester, other],
      [b, other, tester],
    ] as const) {
      expect(
        (await db.analysis.findUniqueOrThrow({ where: { id } })).userId,
      ).toBe(user.userId);
      for (const suffix of ['', '/summary']) {
        await http()
          .get('/api/analysis/' + id + suffix)
          .set('Authorization', foreign.authorization)
          .expect(404);
        await http()
          .get('/api/analysis/' + id + suffix)
          .set('Authorization', user.authorization)
          .expect(200);
      }
    }
  });
  it('persists primary evidence separately and replays the same effective result', async () => {
    settings.AI_REQUEST_TIMEOUT_MS = '180000';
    const key = randomUUID();
    const beforePost = Date.now();
    const { body } = await post(key).expect(202);
    const id = body.result.analysisId;
    expect(body.result).toMatchObject({
      aiGenerationScore: 82,
      aiRiskLevel: null,
      reasons: [],
    });
    expect((await post(key).expect(202)).body).toEqual(body);
    await post(key, await sharp(png).negate().png().toBuffer()).expect(409);
    expect(analyze).toHaveBeenCalledTimes(1);
    const ctx = analyze.mock.calls[0][1];
    expect(ctx.sourceType).toBe('IMAGE');
    expect(Date.parse(ctx.deadlineAt)).toBeGreaterThanOrEqual(
      beforePost + 105000,
    );
    expect(Date.parse(ctx.deadlineAt)).toBeLessThanOrEqual(Date.now() + 105000);
    const stored = await rows(id);
    expect(stored).toHaveLength(2);
    expect(stored).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          modelName: 'CuRe',
          displayScore: 50,
          decision: 'NO_CLEAR_GENERATION_SIGNAL',
          recheck: expect.objectContaining({
            validation: 'VALID',
            applied: true,
            warningModel: 'C21',
          }),
        }),
        expect.objectContaining({
          modelName: 'STRIDE',
          displayScore: 100,
          decision: 'NO_CLEAR_MANIPULATION_SIGNAL',
          recheck: expect.objectContaining({ warningModel: 'F203' }),
        }),
      ]),
    );
    for (const row of stored) {
      const { finalDisplayScore, ...evidence } = row.recheck as Record<
        string,
        unknown
      >;
      expect(finalDisplayScore).toBe(row.kind === 'GENERATION' ? 82 : 74);
      expect(JSON.stringify(evidence)).not.toMatch(
        /requestId|analysisId|elementId|Sha256|policyHash|localization|score|threshold/i,
      );
    }
    settings.DUNDEUNI_RECHECK = '0';
    const detail = await get('analysis/' + id),
      history = await get('history/' + id),
      summary = summaryInput(stored);
    const paginated = await get('analysis/history/' + id);
    expect(paginated.aiGenerationScore).toBe(82);
    expect(history.aiGenerationScore).toBe(82);
    expect(detail.overallResult.decisionLabel).toBe('위험');
    expect(summary.overallResult.decision).toBe(detail.overallResult.decision);
    for (const [kind, decision] of [
      ['generation', 'AI_GENERATED_SUSPECTED'],
      ['manipulation', 'MANIPULATION_SUSPECTED'],
    ] as const) {
      const expected = {
        decision,
        displayScore: kind === 'generation' ? 82 : 74,
      };
      expect(paginated.detail.modelResults).toContainEqual(
        expect.objectContaining({ ...expected, kind: kind.toUpperCase() }),
      );
      expect(detail.models[kind]).toMatchObject(expected);
      expect(summary[kind]).toMatchObject(expected);
      expect(history.modelResults).toContainEqual(
        expect.objectContaining({ ...expected, kind: kind.toUpperCase() }),
      );
    }
    expect(JSON.stringify([body, detail, history, summary])).not.toMatch(
      /"recheck"|finalDisplayScore|inputSha256|rawScore|policyHash|localization|1차 무경고/,
    );
    await db.analysis.update({ where: { id }, data: { userId: randomUUID() } });
    for (const path of ['analysis', 'history'])
      await http()
        .get('/api/' + path + '/' + id)
        .set('Authorization', tester.authorization)
        .expect(404);
  });
  it.each([true, false])(
    'selects the correct bytes and element (crop=%s)',
    async (crop) => {
      settings.AI_REQUEST_TIMEOUT_MS = '3500';
      const path = '/api/analysis/image-uploads';
      const upload = (
        await http()
          .post(path)
          .set('Authorization', tester.authorization)
          .attach('file', png, 'screen.png')
          .expect(201)
      ).body.result;
      const { elementId } = crop ? upload.elements[0] : upload.original;
      const result = (
        await http()
          .post(path + '/' + upload.uploadId + '/analyses')
          .set('Authorization', tester.authorization)
          .set('X-History-Consent', 'history-v1')
          .send({ elementId })
          .expect(202)
      ).body.result;
      expect(result.aiGenerationScore).toBe(82);
      const ctx = analyze.mock.calls[0][1];
      expect(ctx).toMatchObject({
        elementId,
        sourceType: crop ? 'SCREEN_CROP' : 'IMAGE',
        analysisId: result.analysisId,
      });
      expect(Date.parse(ctx.deadlineAt)).toBeLessThanOrEqual(Date.now() + 3500);
      const expected = crop
        ? await sharp(png).extract(box).png().toBuffer()
        : png;
      const material = await db.historyMaterial.findUniqueOrThrow({
        where: { analysisId: result.analysisId },
      });
      expect(await sharp(material.image!).metadata()).toMatchObject({
        format: 'webp',
        width: crop ? 64 : 96,
        height: crop ? 64 : 96,
      });
      expect(material.maskedText).toBeNull();
      const response = await analyze.mock.results[0].value;
      expect(response.analysisImage.inputSha256).toBe(
        wire({ ...ctx, file: { ...ctx.file, buffer: expected } }).analysisImage
          .inputSha256,
      );
      expect(
        (await get('analysis/' + result.analysisId)).overallResult
          .decisionLabel,
      ).toBe('위험');
    },
  );
  it('guards WebP reads and cascades deletion, expiry and bulk removal', async () => {
    const other = await signupTextTester(app);
    const create = async (key = randomUUID()) =>
      (await post(key).set('X-History-Consent', 'history-v1').expect(202)).body
        .result.analysisId as string;
    const material = (analysisId: string) =>
      db.historyMaterial.findUnique({ where: { analysisId } });
    const noConsent = (await post().expect(202)).body.result.analysisId;
    expect(await material(noConsent)).toBeNull();
    const key = randomUUID();
    const id = await create(key);
    expect(await create(key)).toBe(id);
    await app
      .get(AnalysisRepository)
      .saveSummary(id, {
        status: 'COMPLETED',
        summary: '문의 010-1234-5678',
        model: 'fixture',
        summarizedAt: new Date(),
      });
    expect((await get('analysis/history/' + id)).detail.summary).toBe(
      '문의 010-****-5678',
    );
    const path = '/api/history/' + id + '/image';
    for (const route of ['history', 'analysis/history']) {
      const list = await get(route);
      expect(list.items).toContainEqual(
        expect.objectContaining({
          imagePath: path,
          thumbnailPath: path + '?size=thumbnail',
        }),
      );
      expect(await get(route + '/' + id)).toMatchObject({ imagePath: path });
    }
    for (const url of [path, path + '?size=thumbnail']) {
      await http().get(url).expect(401);
      await http()
        .get(url)
        .set('Authorization', other.authorization)
        .expect(404);
      const image = await http()
        .get(url)
        .set('Authorization', tester.authorization)
        .expect('Content-Type', /image\/webp/)
        .expect('Cache-Control', /no-store/)
        .expect(200);
      expect(await sharp(image.body).metadata()).toMatchObject({
        format: 'webp',
        width: 96,
      });
    }
    expect(analyze).toHaveBeenCalledTimes(2);
    await http()
      .delete('/api/analysis/history/' + id)
      .set('Authorization', tester.authorization)
      .expect(200);
    expect(await material(id)).toBeNull();
    const expired = await create();
    await db.analysis.update({
      where: { id: expired },
      data: { expiresAt: new Date(0) },
    });
    await http()
      .get('/api/history/' + expired + '/image')
      .set('Authorization', tester.authorization)
      .expect(404);
    await app.get(AnalysisExpiryCleanupService).runOnce();
    expect(await material(expired)).toBeNull();
    const bulk = await create();
    await http()
      .delete('/api/history')
      .set('Authorization', other.authorization)
      .expect(200);
    expect(await material(bulk)).not.toBeNull();
    await http()
      .delete('/api/history')
      .set('Authorization', tester.authorization)
      .expect(200);
    expect(await material(bulk)).toBeNull();
  });
  it('retains zero and the last CLEAR score through storage and replay', async () => {
    analyze.mockImplementationOnce(async (_, ctx) => {
      const data = wire(ctx);
      data.recheck.axes.generation.stages[0].score = 0;
      data.recheck.axes.manipulation.stages[1].score = 0.316;
      return data;
    });
    const key = randomUUID();
    const first = (await post(key).expect(202)).body;
    expect(first.result.aiGenerationScore).toBe(0);
    expect((await post(key).expect(202)).body).toEqual(first);
    const detail = await get('analysis/' + first.result.analysisId);
    expect(detail.models.generation.displayScore).toBe(0);
    expect(detail.models.manipulation.displayScore).toBe(32);
    expect(analyze).toHaveBeenCalledTimes(1);
  });
  it('ignores unsolicited evidence and reads legacy NULL unchanged after activation', async () => {
    settings.DUNDEUNI_RECHECK = '0';
    const { analysisId, aiGenerationScore } = (await post().expect(202)).body
      .result;
    expect(aiGenerationScore).toBe(50);
    expect((await rows(analysisId)).map((r) => r.recheck)).toEqual([
      null,
      null,
    ]);
    settings.DUNDEUNI_RECHECK = '1';
    expect(
      (await get('analysis/' + analysisId)).models.generation.displayScore,
    ).toBe(50);
    expect((await get('history/' + analysisId)).aiGenerationScore).toBe(50);
  });
  it('does not publish a clear result when evidence is missing', async () => {
    analyze.mockImplementationOnce(async (_, ctx) => ({
      ...wire(ctx),
      recheck: undefined,
    }));
    const { analysisId, aiGenerationScore } = (await post().expect(202)).body
      .result;
    expect(aiGenerationScore).toBeNull();
    expect((await get('analysis/' + analysisId)).overallResult.decision).toBe(
      'INCONCLUSIVE',
    );
    expect(
      (await get('history/' + analysisId)).modelResults.map(
        (r: { decision: string }) => r.decision,
      ),
    ).toEqual(['INCONCLUSIVE', 'INCONCLUSIVE']);
  });
});
