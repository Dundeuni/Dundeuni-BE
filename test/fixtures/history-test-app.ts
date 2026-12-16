import { HttpService } from '@nestjs/axios';
import { AnalysisExpiryCleanupService } from '../../src/domains/analysis/analysis-expiry-cleanup.service';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';

import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { IMAGE_ANALYSIS_PROVIDER } from '../../src/domains/analysis/image-analysis.service';

import { AuthRepository } from '../../src/domains/auth/auth.repository';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
export const historySecret = randomUUID();
const sessions = new Map<string, string>();
export const historySessions = {
  findSession: async (id: string) => {
    const userId = sessions.get(id);
    return userId
      ? {
          userId,
          user: { id: userId },
          expiresAt: new Date(Date.now() + 60000),
          revokedAt: null,
        }
      : null;
  },
};
export function historyToken(
  sub = '00000000-0000-4000-8000-000000000001',
  exp = Math.floor(Date.now() / 1000) + 3600,
) {
  const sid = randomUUID();
  sessions.set(sid, sub);
  return new JwtService().sign(
    { sid, sub, exp, tokenUse: 'access' },
    { secret: historySecret, issuer: 'dundeuni', audience: 'dundeuni-app' },
  );
}

export async function historyTestApp(
  prisma: unknown,
  provider: unknown,
  phoneHttp: unknown = {
    post: () => {
      throw Error('Unexpected APICK call');
    },
  },
): Promise<INestApplication> {
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(AuthRepository)
    .useValue(historySessions)
    .overrideProvider(ConfigService)
    .useValue(
      new ConfigService({
        // Legacy provider fixtures have no recheck envelope. The recheck suite covers enabled mode.
        DUNDEUNI_RECHECK: '0',
        NODE_ENV: 'development',
        JWT_ACCESS_SECRET: historySecret,
        ANALYSIS_MAX_FILE_BYTES: '100000',
        ANALYSIS_RETENTION_SECONDS: '86400',
      }),
    )
    .overrideProvider(AnalysisExpiryCleanupService)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(prisma)
    .overrideProvider(HttpService)
    .useValue(phoneHttp)
    .overrideProvider(IMAGE_ANALYSIS_PROVIDER)
    .useValue(provider)
    .compile();
  const app = module.createNestApplication();
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
  await app.init();
  return app;
}
