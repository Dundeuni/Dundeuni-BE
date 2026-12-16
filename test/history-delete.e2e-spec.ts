import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AnalysisHistoryController } from '../src/domains/analysis/analysis-history.controller';
import { AnalysisHistoryService } from '../src/domains/analysis/analysis-history.service';
import { AnalysisHistoryRepository } from '../src/domains/analysis/analysis-history.repository';
import { ImageHistorySummaryService } from '../src/domains/analysis/image-history-summary.service';
import { PhoneHistoryService } from '../src/domains/analysis/phone-history.service';
import { HistoryDeleteController } from '../src/domains/analysis/history.controller';
import { AuthSessionGuard } from '../src/domains/auth/auth-session.guard';
import { PrismaService } from '../src/prisma/prisma.service';

describe('history deletion', () => {
  let app: INestApplication;
  const deleteMany = jest.fn();
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [HistoryDeleteController, AnalysisHistoryController],
      providers: [
        AnalysisHistoryService,
        AnalysisHistoryRepository,
        ImageHistorySummaryService,
        PhoneHistoryService,
        { provide: PrismaService, useValue: { analysis: { deleteMany } } },
      ],
    })
      .overrideGuard(AuthSessionGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest();
          if (req.headers.authorization !== 'Bearer test') return false;
          req.user = { id: 'owner' };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  });
  afterAll(async () => app.close());
  beforeEach(() => jest.resetAllMocks());

  it.each(['/api/history', '/api/analysis/history'])(
    'deletes only owned records via %s',
    async (path) => {
      const id = randomUUID();
      deleteMany.mockResolvedValue({ count: 1 });
      const response = await request(app.getHttpServer())
        .delete(`${path}/${id}`)
        .set('Authorization', 'Bearer test')
        .expect(200);
      expect(response.body.result).toEqual({ deletedCount: 1 });
      expect(deleteMany).toHaveBeenCalledWith({
        where: { id, userId: 'owner' },
      });
    },
  );

  it('returns 404 for missing or other-user records', async () => {
    deleteMany.mockResolvedValue({ count: 0 });
    await request(app.getHttpServer())
      .delete(`/api/history/${randomUUID()}`)
      .set('Authorization', 'Bearer test')
      .expect(404);
  });

  it('deletes all owned records, including expired records', async () => {
    deleteMany.mockResolvedValue({ count: 0 });
    const response = await request(app.getHttpServer())
      .delete('/api/analysis/history')
      .set('Authorization', 'Bearer test')
      .expect(200);
    expect(response.body.result).toEqual({ deletedCount: 0 });
    expect(deleteMany).toHaveBeenCalledWith({ where: { userId: 'owner' } });
  });

  it('rejects unauthenticated deletion', async () => {
    await request(app.getHttpServer()).delete('/api/history').expect(403);
    expect(deleteMany).not.toHaveBeenCalled();
  });
});
