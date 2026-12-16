import { Injectable } from '@nestjs/common';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const N = 32768;
const R = 8;
const P = 1;
const SIZE = 64;
function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      SIZE,
      { N, r: R, p: P, maxmem: 64 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)),
    );
  });
}

@Injectable()
export class PasswordService {
  async hash(password: string): Promise<string> {
    const salt = randomBytes(16);
    const key = await derive(password, salt);
    return `scrypt$${N}$${R}$${P}$${salt.toString('hex')}$${key.toString('hex')}`;
  }

  async verify(password: string, encoded: string | null): Promise<boolean> {
    const parts = encoded?.split('$');
    const valid =
      !!parts &&
      parts.length === 6 &&
      parts[0] === 'scrypt' &&
      parts[1] === String(N) &&
      parts[2] === String(R) &&
      parts[3] === String(P) &&
      /^[a-f0-9]{32}$/.test(parts[4]) &&
      /^[a-f0-9]{128}$/.test(parts[5]);
    // Unknown accounts still perform the same expensive KDF; do not leak passwords or hashes.
    const salt = valid ? Buffer.from(parts![4], 'hex') : Buffer.alloc(16);
    const expected = valid ? Buffer.from(parts![5], 'hex') : Buffer.alloc(SIZE);
    const actual = await derive(password, salt);
    return timingSafeEqual(expected, actual) && valid;
  }
}
