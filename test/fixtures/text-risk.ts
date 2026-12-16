import { emailProof } from './email-proof';
import { JwtService } from '@nestjs/jwt';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
export const textWire = (
  analysisId: string,
  elementId: string,
  sourceType: 'TEXT' | 'IMAGE' | 'SCREEN_CROP' = 'TEXT',
) => ({
  contractVersion: 'text-risk-1.0',
  requestId: randomUUID(),
  analysisId,
  elementId,
  sourceType,
  status: 'COMPLETED',
  decision: 'phishing',
  riskScore: 0.82,
  scoreScale: '0..1',
  scoreMeaning: 'UNCALIBRATED_CLASSIFIER_SCORE',
  modelName: 'ax',
  modelVersion: 'fixture-v1',
  policyVersion: 'fixture-policy',
  text: 'private original echo',
  quality: {
    needsReview: false,
    reasonCodes: [],
    ocrUsed: sourceType !== 'TEXT',
    poorOcrConfidence: false,
    layoutUncertain: false,
    contextDisagreement: false,
  },
  evidence: ['private original evidence'],
  limitations: ['private original limitation'],
  processingMs: 12,
});

export const textTestSecret = randomUUID();
export const textTestUser = randomUUID();
const sessionId = randomUUID();
export const textTestSession = {
  findUnique: async ({ where }: { where: { id: string } }) =>
    where.id === sessionId
      ? {
          id: sessionId,
          userId: textTestUser,
          user: { id: textTestUser },
          expiresAt: new Date(Date.now() + 60000),
          revokedAt: null,
        }
      : null,
};
export function textTestAuthorization() {
  return (
    'Bearer ' +
    new JwtService().sign(
      { sid: sessionId, tokenUse: 'access' },
      {
        secret: textTestSecret,
        issuer: 'dundeuni',
        audience: 'dundeuni-app',
        subject: textTestUser,
        expiresIn: 900,
      },
    )
  );
}
export async function signupTextTester(app: INestApplication) {
  const email = randomUUID() + '@example.com';
  const emailVerificationToken = await emailProof(app, email);
  const response = await request(app.getHttpServer())
    .post('/api/auth/signup')
    .send({
      email,
      emailVerificationToken,
      password: 'Qa1!' + randomUUID().slice(0, 12),
      nickname: '문자검증',
    })
    .expect(201);
  return {
    authorization: 'Bearer ' + response.body.result.accessToken,
    userId: response.body.result.user.id as string,
  };
}
