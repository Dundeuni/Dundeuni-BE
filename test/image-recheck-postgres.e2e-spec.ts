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
  let app: INestApplication, db: PrismaClient, png: Buffer;
  const box = { left: 10, top: 10, width: 64, height: 64 };
  const settings = {
    NODE_ENV: 'development',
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
      return warnings(wire(ctx), true, 'F203');
    },
  );
  const http = () => request(app.getHttpServer());
  const post = (key = randomUUID(), file = png) =>
    http()
      .post('/api/analysis')
      .set('Idempotency-Key', key)
      .field('type', 'IMAGE')
      .attach('file', file, 'screen.png');
  const get = async (path: string) =>
    (
      await http()
        .get('/api/' + path)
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
  it('persists primary evidence separately and replays the same effective result', async () => {
    const key = randomUUID();
    const { body } = await post(key).expect(202);
    const id = body.result.analysisId;
    expect(body.result).toMatchObject({
      aiGenerationScore: null,
      aiRiskLevel: null,
      reasons: [],
    });
    expect((await post(key).expect(202)).body).toEqual(body);
    await post(key, await sharp(png).negate().png().toBuffer()).expect(409);
    expect(analyze).toHaveBeenCalledTimes(1);
    const ctx = analyze.mock.calls[0][1];
    expect(ctx.sourceType).toBe('IMAGE');
    expect(Date.parse(ctx.deadlineAt)).toBeLessThanOrEqual(Date.now() + 9000);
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
    expect(JSON.stringify(stored.map((r) => r.recheck))).not.toMatch(
      /requestId|analysisId|elementId|Sha256|policyHash|localization|score|threshold/i,
    );
    settings.DUNDEUNI_RECHECK = '0';
    const detail = await get('analysis/' + id),
      history = await get('history/' + id),
      summary = summaryInput(stored);
    expect(detail.overallResult.decisionLabel).toBe('위험');
    expect(summary.overallResult.decision).toBe(detail.overallResult.decision);
    for (const [kind, decision] of [
      ['generation', 'AI_GENERATED_SUSPECTED'],
      ['manipulation', 'MANIPULATION_SUSPECTED'],
    ] as const) {
      const expected = { decision, displayScore: null };
      expect(detail.models[kind]).toMatchObject(expected);
      expect(summary[kind]).toMatchObject(expected);
      expect(history.modelResults).toContainEqual(
        expect.objectContaining({ ...expected, kind: kind.toUpperCase() }),
      );
    }
    expect(JSON.stringify([body, detail, history, summary])).not.toMatch(
      /"recheck"|inputSha256|rawScore|policyHash|localization|1차 무경고/,
    );
    await db.analysis.update({ where: { id }, data: { userId: randomUUID() } });
    for (const path of ['analysis', 'history'])
      await http()
        .get('/api/' + path + '/' + id)
        .expect(404);
  });
  it.each([true, false])(
    'selects the correct bytes and element (crop=%s)',
    async (crop) => {
      settings.AI_REQUEST_TIMEOUT_MS = '3500';
      const path = '/api/analysis/image-uploads';
      const upload = (
        await http().post(path).attach('file', png, 'screen.png').expect(201)
      ).body.result;
      const { elementId } = crop ? upload.elements[0] : upload.original;
      const result = (
        await http()
          .post(path + '/' + upload.uploadId + '/analyses')
          .send({ elementId })
          .expect(202)
      ).body.result;
      expect(result.aiGenerationScore).toBeNull();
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
