import { AuthMailService } from '../../src/domains/auth/auth-mail.service';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
export async function emailProof(
  app: INestApplication,
  email: string,
): Promise<string> {
  let code: string | undefined;
  const mail = jest
    .spyOn(app.get(AuthMailService), 'sendCode')
    .mockImplementation(async (to, value) => {
      expect(to).toBe(email);
      code = value;
    });
  const api = request(app.getHttpServer());
  try {
    await api.post('/api/auth/email/send-code').send({ email }).expect(200);
  } finally {
    mail.mockRestore();
  }
  const proof = await api
    .post('/api/auth/email/verify-code')
    .send({ email, code })
    .expect(200);
  return proof.body.result.emailVerificationToken;
}
