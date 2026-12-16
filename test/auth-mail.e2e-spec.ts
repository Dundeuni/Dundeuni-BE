import { ConfigService } from '@nestjs/config';
import { createServer, Server } from 'node:net';
import { AuthMailService } from '../src/domains/auth/auth-mail.service';

// A real local SMTP conversation verifies MIME generation and recipient handling.
describe('Authentication SMTP delivery', () => {
  let server: Server;
  let port: number;
  let message: string;
  let rejectRecipient = false;
  beforeAll(async () => {
    server = createServer((socket) => {
      socket.write('220 localhost test SMTP\r\n');
      let buffer = '';
      let data = false;
      socket.on('data', (chunk) => {
        buffer += chunk.toString();
        let end: number;
        while ((end = buffer.indexOf('\r\n')) >= 0) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (data) {
            if (line === '.') {
              data = false;
              socket.write('250 accepted\r\n');
            } else message += line + '\n';
          } else if (/^EHLO/.test(line)) socket.write('250 localhost\r\n');
          else if (/^MAIL FROM/.test(line)) socket.write('250 ok\r\n');
          else if (/^RCPT TO/.test(line))
            socket.write(rejectRecipient ? '550 rejected\r\n' : '250 ok\r\n');
          else if (line === 'DATA') {
            data = true;
            socket.write('354 continue\r\n');
          } else if (line === 'QUIT') socket.end('221 bye\r\n');
          else socket.write('250 ok\r\n');
        }
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    port = (server.address() as { port: number }).port;
  });
  beforeEach(() => {
    message = '';
    rejectRecipient = false;
  });
  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  const mail = () =>
    new AuthMailService(
      new ConfigService({
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String(port),
        SMTP_FROM: 'no-reply@dundeuni.local',
        NODE_ENV: 'test',
      }),
    );
  it('sends the code to the SMTP recipient without returning it to the caller', async () => {
    expect(await mail().sendCode('test@example.com', '012345')).toBeUndefined();
    expect(message).toContain('To: test@example.com');
    expect(message).toContain('From: no-reply@dundeuni.local');
    // nodemailer encodes Korean text as base64 or quoted printable.
    const body = message.split('\n\n').slice(1).join('\n\n');
    const decoded = /Content-Transfer-Encoding: base64/i.test(message)
      ? Buffer.from(body, 'base64').toString('utf8')
      : body;
    expect(decoded).toContain('012345');
  });
  it('returns AUTH503 when SMTP rejects the recipient', async () => {
    rejectRecipient = true;
    await expect(
      mail().sendCode('test@example.com', '123456'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'AUTH503' }),
    });
  });
  it('fails closed without SMTP settings', async () => {
    await expect(
      new AuthMailService(
        new ConfigService({ SMTP_HOST: '', SMTP_FROM: '' }),
      ).sendCode('test@example.com', '123456'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'AUTH503' }),
    });
  });
});
