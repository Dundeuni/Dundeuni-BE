import {
  maskHistoryText,
  previewOf,
  imageMaterial,
} from '../src/domains/analysis/history-material';
import sharp = require('sharp');

describe('private history materials', () => {
  it.each([
    ['연락 010-1234-5678', '연락 010-****-5678'],
    ['+82 10 1234 5678', '010-****-5678'],
    ['０１０１２３４５６７８', '010-****-5678'],
    ['주민번호 900101-1234567', '주민번호 900101-*******'],
    ['카드 1234-5678-9012-3456', '카드 ****-****-****-3456'],
    ['계좌 123-456-789012', '계좌 ***-***-**9012'],
    ['example@example.com', 'ex***@example.com'],
    ['인증번호는 123456입니다', '인증번호는 ******입니다'],
    ['OTP: 1234', 'OTP: ******'],
    [
      'https://example.com/login?id=private#secret',
      'https://example.com/login',
    ],
    ['국민은행 350,000원', '국민은행 350,000원'],
  ])('masks %s', (text, masked) => {
    expect(maskHistoryText(text)).toBe(masked);
  });
  it('masks before applying the Unicode preview limit', () => {
    expect(previewOf(maskHistoryText('😀'.repeat(193) + '010-1234-5678'))).toBe(
      '😀'.repeat(193) + '010-***',
    );
  });
  it('bounds both sizes and strips metadata', async () => {
    const input = await sharp({
      create: { width: 2000, height: 1000, channels: 3, background: 'red' },
    })
      .withMetadata()
      .jpeg()
      .toBuffer();
    const result = await imageMaterial(input);
    for (const [bytes, width] of [
      [result.image, 1600],
      [result.thumbnail, 256],
    ] as const) {
      const info = await sharp(bytes).metadata();
      expect(info).toMatchObject({ width, height: width / 2, format: 'webp' });
      expect(info.exif).toBeUndefined();
    }
  });
});
