import sharp = require('sharp');
import { ApiHeader } from '@nestjs/swagger';
import type { Request } from 'express';

export const consentVersion = 'history-v1';
const header = 'X-History-Consent';
export const HistoryConsent = () =>
  ApiHeader({
    name: header,
    required: false,
    enum: [consentVersion],
    description:
      '이번 검사 자료 보관에 동의한 경우에만 전송. 생략하면 검사 결과만 저장합니다.',
  });
export function retainMaterial(request: Request) {
  return request.get(header) === consentVersion;
}

// Mask before truncating: a preview can split a phone number or a URL.
export function maskHistoryText(input: string): string {
  return input
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - 0xff10))
    .replace(
      /\b(?:https?:\/\/|www\.)[^\s<>"']+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#][^\s<>"']*)/gi,
      (value) =>
        value.split(/[?#]/, 1)[0].replace(/(https?:\/\/)[^/]*@/i, '$1'),
    )
    .replace(/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/gi, (address) => {
      const [name, domain] = address.split('@');
      return name.slice(0, Math.min(2, name.length - 1)) + '***@' + domain;
    })
    .replace(
      /((?:인증\s*(?:번호|코드)|일회용\s*비밀번호|OTP|verification\s*code|보안\s*코드)[^\d\n]{0,12})\d(?:[ -]?\d){3,7}(?!\d)/gi,
      '$1******',
    )
    .replace(
      /(?<!\d)\d{4,8}(?=\s*(?:번이|는|은|이|가)?\s*(?:인증\s*(?:번호|코드)|OTP))/gi,
      '******',
    )
    .replace(
      /((?:계좌(?:번호)?|입금계좌)\s*[:：]?\s*)(\d(?:[ -]?\d){7,18})(?!\d)/g,
      (_, label: string, value: string) =>
        label + '***-***-**' + value.replace(/\D/g, '').slice(-4),
    )
    .replace(/(?<!\d)(\d{6})[ -]?([1-8]\d{6})(?!\d)/g, '$1-*******')
    .replace(
      /(?<!\d)(?:\+82[ .-]?[ (]?0?\)?|0)(1[016789]|2|[3-6]\d|70)[ .)-]?\d{3,4}[ .-]?(\d{4})(?!\d)/g,
      '0$1-****-$2',
    )
    .replace(/(?<!\d)(?:\d{4}[ -]?){3}(\d{4})(?!\d)/g, '****-****-****-$1')
    .replace(/(?<!\d)\d(?:[ .()-]?\d){8,}(?!\d)/g, (value) => {
      const digits = value.replace(/\D/g, '');
      return '***-***-**' + digits.slice(-4);
    });
}

export const previewOf = (masked: string) =>
  Array.from(masked).slice(0, 200).join('');

export async function imageMaterial(buffer: Buffer) {
  // Sharp strips metadata by default. Only the exact input selected for analysis is available here.
  const resize = (size: number) =>
    sharp(buffer)
      .rotate()
      .resize(size, size, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer();
  const image = await resize(1600);
  const thumbnail = await resize(256);
  return {
    consentVersion,
    image: new Uint8Array(image),
    thumbnail: new Uint8Array(thumbnail),
  };
}

export function materialFields(row: {
  id: string;
  type: string;
  material?: { analysisId?: string; maskedText?: string | null } | null;
}) {
  if (!row.material) return {};
  if (row.type === 'IMAGE') {
    const imagePath = '/api/history/' + row.id + '/image';
    return { imagePath, thumbnailPath: imagePath + '?size=thumbnail' };
  }
  return row.type === 'TEXT' && row.material.maskedText != null
    ? { maskedText: row.material.maskedText }
    : {};
}
