import { ConfigService } from '@nestjs/config';
import { OAuth2Client } from 'google-auth-library';
import { CertificateFormat } from 'google-auth-library/build/src/auth/oauth2client';
import { generateKeyPairSync, sign } from 'node:crypto';
import { SocialProviderService } from '../src/domains/auth/social-provider.service';

const audience = '123456-test.apps.googleusercontent.com';
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicKey = keys.publicKey
  .export({ type: 'spki', format: 'pem' })
  .toString();
const token = (
  changes: Record<string, unknown> = {},
  wrongSignature = false,
) => {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(
    JSON.stringify({ alg: 'RS256', kid: 'test' }),
  ).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: 'https://accounts.google.com',
      aud: audience,
      sub: 'google-stable-123',
      iat: now,
      exp: now + 3600,
      email: ' PERSON@EXAMPLE.COM ',
      email_verified: true,
      name: '테스트 사용자',
      ...changes,
    }),
  ).toString('base64url');
  const signature = sign(
    'RSA-SHA256',
    Buffer.from(`${header}.${payload}`),
    keys.privateKey,
  ).toString('base64url');
  return `${header}.${payload}.${wrongSignature ? 'invalid' : signature}`;
};
const configuration = () =>
  new ConfigService({ GOOGLE_CLIENT_IDS: audience, KAKAO_APP_ID: '12345' });
const denied = { response: expect.objectContaining({ code: 'AUTH401' }) };
const unavailable = { response: expect.objectContaining({ code: 'AUTH503' }) };
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('social provider verification without external network', () => {
  afterEach(() => jest.restoreAllMocks());
  const googleCerts = () =>
    jest
      .spyOn(OAuth2Client.prototype, 'getFederatedSignonCertsAsync')
      .mockResolvedValue({
        certs: { test: publicKey },
        format: CertificateFormat.PEM,
      });
  it('uses the actual Google RSA verifier and normalizes verified profile fields', async () => {
    googleCerts();
    const profile = await new SocialProviderService(
      configuration(),
    ).googleIdToken(token());
    expect(profile).toEqual({
      provider: 'GOOGLE',
      subject: 'google-stable-123',
      email: 'person@example.com',
      nickname: '테스트 사용자',
    });
  });
  it.each([
    { aud: 'other-app.apps.googleusercontent.com' },
    { iss: 'https://attacker.invalid' },
    {
      iat: Math.floor(Date.now() / 1000) - 7200,
      exp: Math.floor(Date.now() / 1000) - 3600,
    },
    { sub: '' },
  ])('rejects wrong Google token claims %p', async (changes) => {
    googleCerts();
    await expect(
      new SocialProviderService(configuration()).googleIdToken(token(changes)),
    ).rejects.toMatchObject(denied);
  });
  it('rejects a forged signature and does not include the token in its error', async () => {
    googleCerts();
    const forged = token({}, true);
    try {
      await new SocialProviderService(configuration()).googleIdToken(forged);
      throw new Error('must reject');
    } catch (error) {
      expect(error).toMatchObject(denied);
      expect(JSON.stringify(error)).not.toContain(forged);
    }
  });
  it('does not trust an unverified Google email', async () => {
    googleCerts();
    expect(
      (
        await new SocialProviderService(configuration()).googleIdToken(
          token({ email_verified: false, name: '\n' }),
        )
      ).email,
    ).toBeNull();
  });
  it('reports Google certificate network errors as service failure', async () => {
    jest
      .spyOn(OAuth2Client.prototype, 'getFederatedSignonCertsAsync')
      .mockRejectedValue(
        Object.assign(new Error('private transport details'), {
          code: 'ENOTFOUND',
        }),
      );
    await expect(
      new SocialProviderService(configuration()).googleIdToken(token()),
    ).rejects.toMatchObject(unavailable);
  });
  it('requires configured app IDs and never contacts a provider when unset', async () => {
    const fetch = jest.spyOn(global, 'fetch');
    const client = new SocialProviderService(
      new ConfigService({ GOOGLE_CLIENT_IDS: '', KAKAO_APP_ID: '' }),
    );
    await expect(client.googleIdToken(token())).rejects.toMatchObject(
      unavailable,
    );
    await expect(client.kakao('fixture-token')).rejects.toMatchObject(
      unavailable,
    );
    expect(fetch).not.toHaveBeenCalled();
  });
  const kakaoInfo = (patch = {}) => ({
    id: 123456789,
    app_id: 12345,
    expires_in: 3600,
    ...patch,
  });
  it('validates Kakao token app ID, expiration and user subject before using profile data', async () => {
    const fetch = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(json(kakaoInfo()))
      .mockResolvedValueOnce(
        json({
          id: 123456789,
          kakao_account: {
            email: ' PERSON@EXAMPLE.COM ',
            is_email_valid: true,
            is_email_verified: true,
            profile: { nickname: '카카오 테스트' },
          },
        }),
      );
    expect(
      await new SocialProviderService(configuration()).kakao('kakao-token'),
    ).toEqual({
      provider: 'KAKAO',
      subject: '123456789',
      email: 'person@example.com',
      nickname: '카카오 테스트',
    });
    expect(fetch.mock.calls.map((call) => call[0])).toEqual([
      'https://kapi.kakao.com/v1/user/access_token_info',
      'https://kapi.kakao.com/v2/user/me',
    ]);
    expect(fetch.mock.calls[0][1]).toMatchObject({
      redirect: 'error',
      headers: { Authorization: 'Bearer kakao-token' },
    });
  });
  it.each([
    { app_id: 99999 },
    { expires_in: 0 },
    { id: Number.MAX_SAFE_INTEGER + 1 },
  ])(
    'rejects other-app, expired or unsafe Kakao identity %p',
    async (patch) => {
      const fetch = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(json(kakaoInfo(patch)));
      await expect(
        new SocialProviderService(configuration()).kakao('fixture-token'),
      ).rejects.toMatchObject(denied);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
  it('rejects a Kakao subject mismatch', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(json(kakaoInfo()))
      .mockResolvedValueOnce(json({ id: 987654321 }));
    await expect(
      new SocialProviderService(configuration()).kakao('fixture-token'),
    ).rejects.toMatchObject(denied);
  });
  it('accepts Kakao without email consent without fabricating an email', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(json(kakaoInfo()))
      .mockResolvedValueOnce(json({ id: 123456789 }));
    expect(
      await new SocialProviderService(configuration()).kakao('fixture-token'),
    ).toMatchObject({ email: null, nickname: '카카오 사용자' });
  });
  it.each([
    [401, 'AUTH401'],
    [429, 'AUTH503'],
    [500, 'AUTH503'],
  ])('maps Kakao status %s to %s', async (status, code) => {
    jest.spyOn(global, 'fetch').mockResolvedValue(json({}, Number(status)));
    await expect(
      new SocialProviderService(configuration()).kakao('fixture-token'),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code }) });
  });
  it('does not expose Kakao network error details', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(new Error('private provider token'));
    await expect(
      new SocialProviderService(configuration()).kakao('fixture-token'),
    ).rejects.toMatchObject(unavailable);
  });
});
